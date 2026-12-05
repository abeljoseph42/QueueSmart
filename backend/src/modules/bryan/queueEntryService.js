const { ApiError } = require('../../shared/errors');
const { EVENTS } = require('../../shared/events');
const { withWriteTransaction } = require('../../database/connection');
const { createServiceRepository } = require('../abel/serviceRepository');
const { createQueueRepository, assertJoinable } = require('../abel/queueRepository');
const { LEVEL_TO_PRIORITY, PRIORITY_TO_LEVEL } = require('../abel/serviceManager');
const { checkNearEvents, setQueueOrder } = require('./queueService');
const { createQueueEntryRepository } = require('./queueEntryRepository');
const { createWaitEstimator, estimateWait } = require('./waitEstimator');
const PRIORITY_LEVELS = Object.freeze([0, 1, 2]);
const NEAR_POSITIONS = 2;

const serviceNotFound = () => new ApiError(404, 'NOT_FOUND', 'Service not found.');
const entryNotFound = () => new ApiError(404, 'NOT_FOUND', 'Queue entry not found.');
const notInQueue = () => new ApiError(404, 'NOT_IN_QUEUE', 'You are not waiting in this queue.');

function requireAdmin(actor) {
  if (actor?.role !== 'admin') throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions.');
}

function createQueueEntryService({ db, store, events, notifications, now }) {
  const entries = createQueueEntryRepository(db, { now });
  const services = createServiceRepository(db);
  const queues = createQueueRepository(db);
  const estimator = createWaitEstimator({ entries });

  function toA3Entry(entry, serviceId, canceledAs = 'left') {
    return {
      id: entry.id,
      serviceId,
      userId: entry.userId,
      priority: LEVEL_TO_PRIORITY[entry.priorityLevel],
      joinedAt: entry.joinedAt,
      status: entry.status === 'canceled' ? canceledAs : entry.status,
    };
  }

  function toA3Status(entry, service, perPerson = estimator.perPersonFor(entry.queueId, service.expectedDurationMinutes)) {
    return {
      entry: toA3Entry(entry, service.id),
      position: entry.position,
      ...estimateWait(entry.position, perPerson),
    };
  }

  function statusForEntry(a3Entry) {
    const entry = entries.findById(a3Entry.id);
    if (entry?.status !== 'waiting') return undefined;
    return toA3Status(entry, services.findById(a3Entry.serviceId));
  }

  function mirror(a3Entry) {
    store.queueEntries.set(a3Entry.id, a3Entry);
  }

  function syncQueue(queueId, serviceId) {
    const waiting = entries.listWaiting(queueId);
    waiting.forEach(entry => mirror(toA3Entry(entry, serviceId)));
    setQueueOrder(store, serviceId, waiting.map(entry => entry.id));
  }

  function hydrate() {
    const queuesWithEntries = db.prepare(`
      SELECT DISTINCT q.id, q.service_id FROM queue q
      JOIN queue_entry e ON e.queue_id = q.id AND e.status = 'waiting'
    `).all();
    queuesWithEntries.forEach(row => syncQueue(row.id, row.service_id));
    return db.prepare("SELECT count(*) AS n FROM queue_entry WHERE status = 'waiting'").get().n;
  }

  function enqueue(tx, entry, type, subject, message) {
    if (!notifications) return [];
    const eventKey = `${type}:${entry.id}`;
    const { notification, created } = notifications.enqueueNotification(tx,
      { userId: entry.userId, eventKey, type, subject, message });
    return created ? [notification.id] : [];
  }

  function enqueueNear(tx, queueId) {
    if (!notifications) return [];
    const { name } = services.findById(queues.getQueue(queueId, tx).serviceId, tx);
    return entries.listWaiting(queueId, tx).slice(0, NEAR_POSITIONS).flatMap(entry =>
      enqueue(tx, entry, 'queue.near', `Almost ready at ${name}`, `You're almost up in the ${name} queue.`));
  }

  function deliver(notificationIds) {
    notificationIds.forEach(id => notifications.deliverAfterCommit(id));
  }

  const settled = () => (notifications ? notifications.settled() : Promise.resolve());

  function queueForService(serviceId, conn = db) {
    const service = services.findById(serviceId, conn);
    if (!service) throw serviceNotFound();
    return { service, queue: queues.findByServiceId(serviceId, conn) };
  }

  function joinInTransaction(tx, actor, queueId) {
    if (!tx.prepare('SELECT 1 FROM user_credentials WHERE id = ?').get(actor.id)) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required.');
    }
    const { service } = assertJoinable(tx, queueId);
    if (entries.findWaiting(queueId, actor.id, tx)) {
      throw new ApiError(409, 'ALREADY_IN_QUEUE', 'You are already waiting in this queue.');
    }
    const entry = entries.insertWaiting({ queueId, userId: actor.id, priorityLevel: service.priorityLevel }, tx);
    const notificationIds = [
      ...enqueue(tx, entry, 'queue.joined', `Joined ${service.name}`, `You joined the ${service.name} queue.`),
      ...enqueueNear(tx, queueId),
    ];
    return { entry, serviceId: service.id, notificationIds };
  }

  function joinQueue(actor, queueId) {
    const { entry, serviceId, notificationIds } = withWriteTransaction(db, tx => joinInTransaction(tx, actor, queueId));
    syncQueue(queueId, serviceId);
    events.publish(EVENTS.JOINED, { entry: toA3Entry(entry, serviceId) });
    checkNearEvents(store, events, serviceId);
    deliver(notificationIds);
    return entry;
  }

  function cancelInTransaction(tx, actor, entryId) {
    const entry = entries.findById(entryId, tx);
    if (!entry || (actor.role !== 'admin' && entry.userId !== actor.id)) throw entryNotFound();
    if (entry.status === 'canceled') return { entry, changed: false, notificationIds: [] };
    if (entry.status === 'served') {
      throw new ApiError(409, 'ENTRY_FINALIZED', 'This queue entry has already been served.');
    }
    const canceled = entries.finishEntry(entryId, 'canceled', tx);
    return { entry: canceled, changed: true, notificationIds: enqueueNear(tx, entry.queueId) };
  }

  function cancelEntry(actor, entryId) {
    const { entry, changed, notificationIds } = withWriteTransaction(db, tx => cancelInTransaction(tx, actor, entryId));
    const serviceId = queues.getQueue(entry.queueId).serviceId;
    const canceledAs = entry.userId === actor.id ? 'left' : 'removed';
    if (changed) {
      const a3 = toA3Entry(entry, serviceId, canceledAs);
      mirror(a3);
      syncQueue(entry.queueId, serviceId);
      events.publish(canceledAs === 'left' ? EVENTS.LEFT : EVENTS.REMOVED, { entry: a3 });
      checkNearEvents(store, events, serviceId);
      deliver(notificationIds);
    }
    return { entry, changed, serviceId, canceledAs };
  }

  function serveInTransaction(tx, admin, queueId) {
    requireAdmin(admin);
    const queue = queues.getQueue(queueId, tx);
    const [first] = entries.listWaiting(queueId, tx);
    if (!first) throw new ApiError(409, 'QUEUE_EMPTY', 'Queue is empty.');
    const entry = entries.finishEntry(first.id, 'served', tx);
    const service = services.findById(queue.serviceId, tx);
    const notificationIds = [
      ...enqueue(tx, entry, 'queue.served', `Served at ${service.name}`, `You have been served at ${service.name}.`),
      ...enqueueNear(tx, queueId),
    ];
    return { entry, serviceId: queue.serviceId, notificationIds };
  }

  function serveNext(admin, queueId) {
    const { entry, serviceId, notificationIds } = withWriteTransaction(db, tx => serveInTransaction(tx, admin, queueId));
    const a3 = toA3Entry(entry, serviceId);
    mirror(a3);
    syncQueue(queueId, serviceId);
    events.publish(EVENTS.SERVED, { entry: a3 });
    checkNearEvents(store, events, serviceId);
    deliver(notificationIds);
    return entry;
  }

  function setPriorityInTransaction(tx, admin, entryId, priorityLevel) {
    requireAdmin(admin);
    if (!PRIORITY_LEVELS.includes(priorityLevel)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Request validation failed.',
        [{ path: 'priorityLevel', message: 'Priority level must be 0, 1, or 2.' }]);
    }
    const entry = entries.findById(entryId, tx);
    if (!entry) throw entryNotFound();
    if (entry.status !== 'waiting') {
      throw new ApiError(409, 'ENTRY_FINALIZED', 'This queue entry is no longer waiting.');
    }
    if (entry.priorityLevel === priorityLevel) return { entry, changed: false, notificationIds: [] };
    const updated = entries.updatePriority(entryId, priorityLevel, tx);
    return { entry: updated, changed: true, notificationIds: enqueueNear(tx, entry.queueId) };
  }

  function setEntryPriority(admin, entryId, priorityLevel) {
    const { entry, changed, notificationIds } = withWriteTransaction(db,
      tx => setPriorityInTransaction(tx, admin, entryId, priorityLevel));
    if (changed) {
      const serviceId = queues.getQueue(entry.queueId).serviceId;
      syncQueue(entry.queueId, serviceId);
      checkNearEvents(store, events, serviceId);
      deliver(notificationIds);
    }
    return entry;
  }

  const getEntryStats = () => entries.countByStatus();

  function toHistoryItem(entry) {
    return {
      id: entry.id,
      entryId: entry.id,
      userId: entry.userId,
      serviceId: entry.serviceId,
      serviceName: entry.serviceName,
      priority: LEVEL_TO_PRIORITY[entry.priorityLevel],
      joinedAt: entry.joinedAt,
      endedAt: entry.finishedAt,
      outcome: entry.status,
    };
  }

  function historyPage({ userId, outcome, page, pageSize }) {
    const result = entries.pageHistory({ userId, status: outcome, page, limit: pageSize });
    return { ...result, items: result.items.map(toHistoryItem) };
  }

  function listMyQueueHistory(actor, options = {}) {
    if (!actor?.id) throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required.');
    return historyPage({ ...options, userId: actor.id });
  }

  function listQueueHistory(admin, options = {}) {
    requireAdmin(admin);
    return historyPage(options);
  }

  function joinByService(actor, serviceId) {
    const { service, queue } = queueForService(serviceId);
    return toA3Status(joinQueue(actor, queue.id), service);
  }

  function leaveByService(actor, serviceId) {
    const { queue } = queueForService(serviceId);
    const waiting = entries.findWaiting(queue.id, actor.id);
    if (!waiting) throw notInQueue();
    const { entry, canceledAs } = cancelEntry(actor, waiting.id);
    return { entry: toA3Entry(entry, serviceId, canceledAs) };
  }

  function statusByService(actor, serviceId) {
    const { service, queue } = queueForService(serviceId);
    const entry = entries.findWaiting(queue.id, actor.id);
    if (!entry) throw notInQueue();
    return toA3Status(entry, service);
  }

  function nameOf(userId) {
    return db.prepare(`SELECT p.full_name AS name FROM user_credentials c
      JOIN user_profile p ON p.email = c.email WHERE c.id = ?`).get(userId)?.name ?? null;
  }

  function adminQueueByService(serviceId) {
    const { service, queue } = queueForService(serviceId);
    const perPerson = estimator.perPersonFor(queue.id, service.expectedDurationMinutes);
    return entries.listWaiting(queue.id)
      .map(entry => ({ ...toA3Status(entry, service, perPerson), userName: nameOf(entry.userId) }));
  }

  function serveNextByService(admin, serviceId) {
    const { queue } = queueForService(serviceId);
    return { entry: toA3Entry(serveNext(admin, queue.id), serviceId) };
  }

  function waitingEntryInService(serviceId, entryId) {
    const { queue } = queueForService(serviceId);
    const entry = entries.findById(entryId);
    if (entry?.queueId !== queue.id || entry.status !== 'waiting') throw entryNotFound();
    return entry;
  }

  function setPriorityByService(admin, serviceId, entryId, priority) {
    waitingEntryInService(serviceId, entryId);
    setEntryPriority(admin, entryId, PRIORITY_TO_LEVEL[priority]);
    return adminQueueByService(serviceId);
  }

  function removeByService(admin, serviceId, entryId) {
    waitingEntryInService(serviceId, entryId);
    const { entry, canceledAs } = cancelEntry(admin, entryId);
    return { entry: toA3Entry(entry, serviceId, canceledAs) };
  }

  return {
    joinQueue, joinInTransaction, cancelEntry, cancelInTransaction, serveNext, serveInTransaction,
    setEntryPriority, setPriorityInTransaction, getEntryStats, listMyQueueHistory, listQueueHistory,
    joinByService, leaveByService, statusByService,
    adminQueueByService, serveNextByService, setPriorityByService, removeByService,
    hydrate, settled, toA3Entry, statusForEntry,
  };
}

module.exports = { PRIORITY_LEVELS, NEAR_POSITIONS, createQueueEntryService };