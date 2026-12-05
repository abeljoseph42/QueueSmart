const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { createApp } = require('../src/app');
const { createStore } = require('../src/shared/store');
const c = require('../src/shared/contracts');
const { openDatabase } = require('../src/database/connection');
const { runMigrations } = require('../src/database/migrate');
const { createQueueEntryRepository } = require('../src/modules/bryan/queueEntryRepository');
const { createQueueEntryService } = require('../src/modules/bryan/queueEntryService');

const MINUTE = 60 * 1000;
const person = (name, role = 'user') => ({ id: randomUUID(), name, email: `${name.toLowerCase()}@example.com`, role });
const users = { admin: person('Admin', 'admin'), riley: person('Riley') };

let dir;
let db;
let store;
let app;

function addUser(user) {
  db.prepare(`INSERT INTO user_credentials (id, email, password_hash, role) VALUES (?, ?, 'test-hash', ?)`)
    .run(user.id, user.email, user.role === 'admin' ? 'Administrator' : 'User');
  return user;
}

function boot() {
  store = createStore();
  app = createApp({ store, db, resolveUser: async req => users[req.get('x-test-user')] ?? null });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queuesmart-bryan-eta-api-'));
  db = openDatabase({ filename: path.join(dir, 'test.sqlite') });
  runMigrations(db);
  Object.values(users).forEach(addUser);
  boot();
});

afterEach(() => {
  app.locals.stopSubscribers();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const as = (who, method, url) => request(app)[method](url).set('x-test-user', who);
const queueIdOf = serviceId => db.prepare('SELECT id FROM queue WHERE service_id = ?').get(serviceId).id;

async function openService(name, expectedDurationMinutes) {
  const service = (await as('admin', 'post', '/api/services').send({ name, description: 'Demo service',
    expectedDurationMinutes, priority: 'low' })).body.data;
  await as('admin', 'patch', `/api/admin/services/${service.id}/queue`).send({ isOpen: true });
  return service;
}

function seed(serviceId, { served = 0, gapMinutes = 4, waiting = 0 }) {
  const now = Date.now();
  let clock = now;
  const repo = createQueueEntryRepository(db, { now: () => new Date(clock) });
  const queueId = queueIdOf(serviceId);
  const start = now - 90 * MINUTE;
  const ids = Array.from({ length: served }, (_, i) => {
    clock = start + i * 1000;
    return repo.insertWaiting({ queueId, userId: addUser(person(`Served${i}${randomUUID().slice(0, 4)}`)).id, priorityLevel: 0 }).id;
  });
  ids.forEach((id, i) => {
    clock = start + (10 + i * gapMinutes) * MINUTE;
    repo.finishEntry(id, 'served');
  });
  for (let i = 0; i < waiting; i += 1) {
    clock = now - (6 - i) * MINUTE;
    repo.insertWaiting({ queueId, userId: addUser(person(`Waiting${i}${randomUUID().slice(0, 4)}`)).id, priorityLevel: 0 });
  }
  boot();
}

const pick = ({ position, estimatedWaitMinutes, estimateSource }) => ({ position, estimatedWaitMinutes, estimateSource });

describe('queue status responses carry the historical estimate', () => {
  test('join and my status use the recent pace, and the estimate updates after serve-next', async () => {
    const service = await openService('Academic Advising', 10);
    seed(service.id, { served: 7, gapMinutes: 4, waiting: 3 });

    const joined = await as('riley', 'post', `/api/services/${service.id}/queue/join`).send({});
    expect(joined.status).toBe(201);
    expect(c.queueStatus.parse(joined.body.data)).toEqual(joined.body.data);
    expect(Object.keys(joined.body.data).sort()).toEqual(['entry', 'estimateSource', 'estimatedWaitMinutes', 'position']);
    expect(pick(joined.body.data)).toEqual({ position: 4, estimatedWaitMinutes: 12, estimateSource: 'historical' });

    expect((await as('admin', 'post', `/api/admin/services/${service.id}/queue/serve-next`)).status).toBe(200);
    const afterServe = await as('riley', 'get', `/api/services/${service.id}/queue/me`);
    expect(afterServe.status).toBe(200);
    expect(pick(afterServe.body.data)).toEqual({ position: 3, estimatedWaitMinutes: 8, estimateSource: 'historical' });

    await as('admin', 'post', `/api/admin/services/${service.id}/queue/serve-next`);
    await as('admin', 'post', `/api/admin/services/${service.id}/queue/serve-next`);
    const next = await as('riley', 'get', `/api/services/${service.id}/queue/me`);
    expect(pick(next.body.data)).toEqual({ position: 1, estimatedWaitMinutes: 0, estimateSource: 'historical' });
  });

  test('a service with little history falls back to its configured duration', async () => {
    const service = await openService('Financial Aid Help', 15);
    seed(service.id, { served: 1, waiting: 1 });
    const joined = await as('riley', 'post', `/api/services/${service.id}/queue/join`).send({});
    expect(pick(joined.body.data)).toEqual({ position: 2, estimatedWaitMinutes: 15, estimateSource: 'configured' });
  });

  test('the first person in an empty queue is told they are next', async () => {
    const service = await openService('Technical Support', 10);
    const joined = await as('riley', 'post', `/api/services/${service.id}/queue/join`).send({});
    expect(pick(joined.body.data)).toEqual({ position: 1, estimatedWaitMinutes: 0, estimateSource: 'configured' });
  });

  test('the admin queue view uses the same estimate for every waiting person', async () => {
    const service = await openService('Academic Advising', 10);
    seed(service.id, { served: 7, gapMinutes: 4, waiting: 3 });
    const queue = (await as('admin', 'get', `/api/admin/services/${service.id}/queue`)).body.data;
    expect(queue.map(pick)).toEqual([
      { position: 1, estimatedWaitMinutes: 0, estimateSource: 'historical' },
      { position: 2, estimatedWaitMinutes: 4, estimateSource: 'historical' },
      { position: 3, estimatedWaitMinutes: 8, estimateSource: 'historical' },
    ]);
  });

  test('the user dashboard shows the same status as the queue status endpoint', async () => {
    const advising = await openService('Academic Advising', 10);
    const aid = await openService('Financial Aid Help', 15);
    seed(advising.id, { served: 7, gapMinutes: 4, waiting: 3 });
    seed(aid.id, { served: 1, waiting: 1 });
    await as('riley', 'post', `/api/services/${advising.id}/queue/join`).send({});
    await as('riley', 'post', `/api/services/${aid.id}/queue/join`).send({});

    const dashboard = (await as('riley', 'get', '/api/me/dashboard')).body.data;
    expect(c.userDashboard.parse(dashboard)).toEqual(dashboard);
    const byService = Object.fromEntries(dashboard.queues.map(q => [q.entry.serviceId, q]));
    expect(byService[advising.id]).toEqual((await as('riley', 'get', `/api/services/${advising.id}/queue/me`)).body.data);
    expect(byService[aid.id]).toEqual((await as('riley', 'get', `/api/services/${aid.id}/queue/me`)).body.data);
    expect(pick(byService[advising.id])).toEqual({ position: 4, estimatedWaitMinutes: 12, estimateSource: 'historical' });
    expect(pick(byService[aid.id])).toEqual({ position: 2, estimatedWaitMinutes: 15, estimateSource: 'configured' });
  });

  test('there is no status for someone who is no longer waiting', async () => {
    const service = await openService('Academic Advising', 10);
    const { entry } = (await as('riley', 'post', `/api/services/${service.id}/queue/join`).send({})).body.data;
    const svc = createQueueEntryService({ db, store, events: app.locals.events });
    expect(pick(svc.statusForEntry(entry))).toEqual({ position: 1, estimatedWaitMinutes: 0, estimateSource: 'configured' });
    await as('admin', 'post', `/api/admin/services/${service.id}/queue/serve-next`);
    expect(svc.statusForEntry(entry)).toBeUndefined();
    expect(svc.statusForEntry({ ...entry, id: randomUUID() })).toBeUndefined();
    expect((await as('riley', 'get', '/api/me/dashboard')).body.data.queues).toEqual([]);
  });

  test('the estimate survives a restart because it is read from the database', async () => {
    const service = await openService('Academic Advising', 10);
    seed(service.id, { served: 7, gapMinutes: 4, waiting: 3 });
    await as('riley', 'post', `/api/services/${service.id}/queue/join`).send({});
    app.locals.stopSubscribers();
    boot();
    const status = await as('riley', 'get', `/api/services/${service.id}/queue/me`);
    expect(pick(status.body.data)).toEqual({ position: 4, estimatedWaitMinutes: 12, estimateSource: 'historical' });
  });
});

describe('without a database (A3 in-memory mode)', () => {
  test('responses are labeled as configured estimates', async () => {
    const memoryApp = createApp({ resolveUser: async req => users[req.get('x-test-user')] ?? null });
    const service = (await request(memoryApp).post('/api/services').set('x-test-user', 'admin').send({
      name: 'Advising', description: 'Demo', expectedDurationMinutes: 10, priority: 'low' })).body.data;
    const joined = await request(memoryApp).post(`/api/services/${service.id}/queue/join`)
      .set('x-test-user', 'riley').send({});
    expect(pick(joined.body.data)).toEqual({ position: 1, estimatedWaitMinutes: 0, estimateSource: 'configured' });
    const dashboard = (await request(memoryApp).get('/api/me/dashboard').set('x-test-user', 'riley')).body.data;
    expect(dashboard.queues.map(pick)).toEqual([{ position: 1, estimatedWaitMinutes: 0, estimateSource: 'configured' }]);
    memoryApp.locals.stopSubscribers();
  });
});