const { randomUUID } = require('node:crypto');

const ENTRY_STATUSES = Object.freeze(['waiting', 'served', 'canceled']);
const TERMINAL_STATUSES = Object.freeze(['served', 'canceled']);
const HISTORY_DEFAULT_LIMIT = 20;
const HISTORY_MAX_LIMIT = 100;

const ETA_HISTORY_DAYS = 30;
const ETA_HISTORY_LIMIT = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

const toEntry = row => row && {
  id: row.id,
  queueId: row.queue_id,
  userId: row.user_id,
  position: row.position,
  priorityLevel: row.priority_level,
  joinedAt: row.joined_at,
  status: row.status,
  finishedAt: row.finished_at,
};

const clampLimit = limit => {
  const value = Number.isInteger(limit) ? limit : HISTORY_DEFAULT_LIMIT;
  return Math.min(Math.max(value, 1), HISTORY_MAX_LIMIT);
};

function createQueueEntryRepository(db, { now = () => new Date() } = {}) {
  const timestamp = () => now().toISOString();

  function findById(entryId, conn = db) {
    return toEntry(conn.prepare('SELECT * FROM queue_entry WHERE id = ?').get(entryId)) ?? null;
  }

  function findWaiting(queueId, userId, conn = db) {
    return toEntry(conn.prepare(`
      SELECT * FROM queue_entry
      WHERE queue_id = ? AND user_id = ? AND status = 'waiting'
    `).get(queueId, userId)) ?? null;
  }

  function listWaiting(queueId, conn = db) {
    return conn.prepare(`
      SELECT * FROM queue_entry
      WHERE queue_id = ? AND status = 'waiting'
      ORDER BY position, id
    `).all(queueId).map(toEntry);
  }

  function recalculatePositions(queueId, conn = db) {
    const ids = conn.prepare(`
      SELECT id FROM queue_entry
      WHERE queue_id = ? AND status = 'waiting'
      ORDER BY priority_level DESC, joined_at ASC, id ASC
    `).all(queueId).map(row => row.id);
    const update = conn.prepare('UPDATE queue_entry SET position = ? WHERE id = ? AND position <> ?');
    ids.forEach((id, index) => update.run(index + 1, id, index + 1));
    return listWaiting(queueId, conn);
  }

  function insertWaiting({ queueId, userId, priorityLevel }, conn = db) {
    const id = randomUUID();
    const { next } = conn.prepare(`
      SELECT COALESCE(MAX(position), 0) + 1 AS next
      FROM queue_entry WHERE queue_id = ? AND status = 'waiting'
    `).get(queueId);
    conn.prepare(`
      INSERT INTO queue_entry (id, queue_id, user_id, priority_level, position, joined_at, status)
      VALUES (?, ?, ?, ?, ?, ?, 'waiting')
    `).run(id, queueId, userId, priorityLevel, next, timestamp());
    recalculatePositions(queueId, conn);
    return findById(id, conn);
  }

  function finishEntry(entryId, status, conn = db) {
    if (!TERMINAL_STATUSES.includes(status)) throw new TypeError(`Invalid terminal status: ${status}`);
    const entry = findById(entryId, conn);
    if (!entry || entry.status !== 'waiting') return null;
    conn.prepare(`
      UPDATE queue_entry SET status = ?, position = 0, finished_at = ?
      WHERE id = ? AND status = 'waiting'
    `).run(status, timestamp(), entryId);
    recalculatePositions(entry.queueId, conn);
    return findById(entryId, conn);
  }

  function updatePriority(entryId, priorityLevel, conn = db) {
    const entry = findById(entryId, conn);
    if (!entry || entry.status !== 'waiting') return null;
    conn.prepare('UPDATE queue_entry SET priority_level = ? WHERE id = ?').run(priorityLevel, entryId);
    recalculatePositions(entry.queueId, conn);
    return findById(entryId, conn);
  }

  function countByStatus(conn = db) {
    return { ...conn.prepare(`SELECT
      COALESCE(SUM(status = 'waiting'), 0) AS waitingCount,
      COALESCE(SUM(status = 'served'), 0) AS servedCount,
      COALESCE(SUM(status = 'canceled'), 0) AS canceledCount
      FROM queue_entry`).get() };
  }

  function listHistory(userId, { limit, offset = 0 } = {}, conn = db) {
    return conn.prepare(`
      SELECT * FROM queue_entry
      WHERE user_id = ? AND status IN ('served', 'canceled')
      ORDER BY finished_at DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(userId, clampLimit(limit), Math.max(0, Number.isInteger(offset) ? offset : 0)).map(toEntry);
  }

  function listRecentServed(queueId, conn = db) {
    const since = new Date(now().getTime() - ETA_HISTORY_DAYS * DAY_MS).toISOString();
    return conn.prepare(`
      SELECT * FROM queue_entry
      WHERE queue_id = ? AND status = 'served' AND finished_at >= ?
      ORDER BY finished_at DESC, id DESC
      LIMIT ?
    `).all(queueId, since, ETA_HISTORY_LIMIT).map(toEntry).reverse();
  }

  function pageHistory({ userId, status, limit, page = 1 } = {}, conn = db) {
    const size = clampLimit(limit);
    const number = Number.isInteger(page) && page > 0 ? page : 1;
    const clauses = ["e.status IN ('served', 'canceled')"];
    const values = [];
    if (userId) {
      clauses.push('e.user_id = ?');
      values.push(userId);
    }
    if (TERMINAL_STATUSES.includes(status)) {
      clauses.push('e.status = ?');
      values.push(status);
    }
    const where = `WHERE ${clauses.join(' AND ')}`;
    const { total } = conn.prepare(`SELECT count(*) AS total FROM queue_entry e ${where}`).get(...values);
    const items = conn.prepare(`
      SELECT e.*, s.id AS service_id, s.name AS service_name
      FROM queue_entry e JOIN queue q ON q.id = e.queue_id JOIN service s ON s.id = q.service_id
      ${where}
      ORDER BY e.finished_at DESC, e.id DESC
      LIMIT ? OFFSET ?
    `).all(...values, size, (number - 1) * size)
      .map(row => ({ ...toEntry(row), serviceId: row.service_id, serviceName: row.service_name }));
    return { items, page: number, pageSize: size, total, totalPages: Math.ceil(total / size) };
  }

  return {
    findById, findWaiting, listWaiting, recalculatePositions, insertWaiting, finishEntry, updatePriority,
        countByStatus, listHistory, pageHistory, listRecentServed,
  };
}

module.exports = {
  ETA_HISTORY_DAYS, ETA_HISTORY_LIMIT, ENTRY_STATUSES, TERMINAL_STATUSES, HISTORY_DEFAULT_LIMIT, HISTORY_MAX_LIMIT,
  createQueueEntryRepository,
};