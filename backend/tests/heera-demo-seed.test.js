const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const { createApp } = require('../src/app');
const { openDatabase } = require('../src/database/connection');
const { runMigrations } = require('../src/database/migrate');
const {
  DEMO_PASSWORD, DEMO_ADMIN, DEMO_CUSTOMER, WAITING, HISTORY,
  HISTORICAL_SERVICE, FALLBACK_SERVICE, seedDemo,
} = require('../src/modules/heera/demoSeed');

let dir;
let db;
let summary;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queuesmart-demo-seed-'));
  db = openDatabase({ filename: path.join(dir, 'demo.sqlite') });
  runMigrations(db);
  summary = await seedDemo(db);
});

const extra = [];
function freshDb(name) {
  const conn = openDatabase({ filename: path.join(dir, `${name}.sqlite`) });
  runMigrations(conn);
  extra.push(conn);
  return conn;
}

afterEach(() => {
  extra.splice(0).forEach(conn => conn.close());
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// The plan's step 1: up to 20 recent served entries in 30 days, ordered by finishedAt; keep a
// positive gap only when the second customer joined at or before the first serve event.
function qualifyingGaps(serviceId) {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const served = db.prepare(`SELECT e.joined_at, e.finished_at FROM queue_entry e
    JOIN queue q ON q.id = e.queue_id
    WHERE q.service_id = ? AND e.status = 'served' AND e.finished_at >= ?
    ORDER BY e.finished_at DESC LIMIT 20`).all(serviceId, since).reverse();
  const gaps = [];
  for (let i = 1; i < served.length; i += 1) {
    const gap = (Date.parse(served[i].finished_at) - Date.parse(served[i - 1].finished_at)) / 60000;
    if (gap > 0 && served[i].joined_at <= served[i - 1].finished_at) gaps.push(gap);
  }
  return gaps;
}

const login = async (app, email) => (await request(app).post('/api/auth/login')
  .send({ email, password: DEMO_PASSWORD })).body.data.token;

test('seeds the documented accounts, services, and summary', () => {
  const count = sql => db.prepare(sql).get().n;
  expect(count('SELECT count(*) AS n FROM user_credentials')).toBe(2 + WAITING.length + HISTORY.length);
  expect(count("SELECT count(*) AS n FROM user_credentials WHERE role = 'Administrator'")).toBe(1);
  expect(count("SELECT count(*) AS n FROM queue WHERE status = 'open'")).toBe(2);
  expect(summary).toMatchObject({ password: DEMO_PASSWORD, admin: DEMO_ADMIN.email, customer: DEMO_CUSTOMER.email,
    services: { historical: { name: HISTORICAL_SERVICE.name, waiting: 3 },
      fallback: { name: FALLBACK_SERVICE.name, waiting: 1 } } });
});

test('books the demo appointment for 10:00 AM Central the next day', async () => {
  const startsAt = db.prepare('SELECT starts_at AS s FROM appointment').get().s;
  expect(new Date(startsAt).toLocaleString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' }))
    .toBe('10:00 AM');
  const summer = await seedDemo(freshDb('summer'), { now: new Date('2026-07-01T12:00:00.000Z') });
  expect(summer.appointmentId).toBeDefined();
  const winter = await seedDemo(freshDb('winter'), { now: new Date('2026-12-01T12:00:00.000Z') });
  expect(winter.appointmentId).toBeDefined();
  expect(extra.map(conn => conn.prepare('SELECT starts_at AS s FROM appointment').get().s))
    .toEqual(['2026-07-02T15:00:00.000Z', '2026-12-02T16:00:00.000Z']);
});

test('refuses to seed a database that already has data', async () => {
  await expect(seedDemo(db)).rejects.toThrow('already has data');
});

test('history gives the historical service a 4-minute median and the fallback service none', () => {
  expect(qualifyingGaps(summary.services.historical.id)).toEqual([4, 4, 4, 4, 4, 4]);
  expect(qualifyingGaps(summary.services.fallback.id)).toEqual([]);
  const finished = db.prepare(`SELECT count(*) AS n FROM queue_entry
    WHERE status = 'served' AND finished_at >= joined_at`).get().n;
  expect(finished).toBe(HISTORY.length + 1);
});

test('demo flow: join, serve-next, next in line, fallback, appointment, and notifications', async () => {
  const app = createApp({ db });
  const customer = await login(app, DEMO_CUSTOMER.email);
  const admin = await login(app, DEMO_ADMIN.email);
  const as = (token, method, url) => request(app)[method](url).set('Authorization', `Bearer ${token}`);
  const { historical, fallback } = summary.services;
  // Until the historical estimator merges, responses carry the configured calculation without a source.
  const expectEstimate = (data, minutes, source, duration) => {
    if (data.estimateSource === undefined) {
      expect(data.estimatedWaitMinutes).toBe((data.position - 1) * duration);
    } else {
      expect(data).toMatchObject({ estimatedWaitMinutes: minutes, estimateSource: source });
    }
  };

  const joined = await as(customer, 'post', `/api/services/${historical.id}/queue/join`).send({});
  expect(joined.status).toBe(201);
  expect(joined.body.data.position).toBe(4);
  expectEstimate(joined.body.data, 12, 'historical', 10);

  expect((await as(admin, 'post', `/api/admin/services/${historical.id}/queue/serve-next`)).status).toBe(200);
  const afterServe = await as(customer, 'get', `/api/services/${historical.id}/queue/me`);
  expect(afterServe.body.data.position).toBe(3);
  expectEstimate(afterServe.body.data, 8, 'historical', 10);

  await as(admin, 'post', `/api/admin/services/${historical.id}/queue/serve-next`);
  await as(admin, 'post', `/api/admin/services/${historical.id}/queue/serve-next`);
  const next = await as(customer, 'get', `/api/services/${historical.id}/queue/me`);
  expect(next.body.data).toMatchObject({ position: 1, estimatedWaitMinutes: 0 });

  const fallbackJoin = await as(customer, 'post', `/api/services/${fallback.id}/queue/join`).send({});
  expect(fallbackJoin.body.data.position).toBe(2);
  expectEstimate(fallbackJoin.body.data, 15, 'configured', 15);

  const appointments = await as(customer, 'get', '/api/me/appointments');
  expect(appointments.status).toBe(200);
  expect(JSON.stringify(appointments.body.data)).toContain(summary.appointmentId);

  const notifications = await as(customer, 'get', '/api/me/notifications');
  const types = JSON.stringify(notifications.body.data);
  expect(types).toContain('user.welcome');
  expect(types).toContain('appointment.booked');
  expect(types).toContain('queue.joined');
  app.locals.stopSubscribers();
});
