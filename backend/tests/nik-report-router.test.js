const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { createApp } = require('../src/app');
const { openDatabase } = require('../src/database/connection');
const { runMigrations } = require('../src/database/migrate');

const JSON_URL = '/api/admin/reports/queue-activity';
const CSV_URL = `${JSON_URL}.csv`;

const admin = { id: randomUUID(), name: 'Admin', email: 'admin@example.com', role: 'admin' };
const ana = { id: randomUUID(), name: 'Ana', email: 'ana@example.com', role: 'user' };

let dir;
let db;
let app;
let serviceId;
let queueId;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queuesmart-report-router-'));
  db = openDatabase({ filename: path.join(dir, 'test.sqlite') });
  runMigrations(db);

  const insertUser = db.prepare(`
    INSERT INTO user_credentials (id, email, password_hash, role)
    VALUES (?, ?, 'test-hash', ?)
  `);
  insertUser.run(admin.id, admin.email, 'Administrator');
  insertUser.run(ana.id, ana.email, 'User');
  db.prepare("INSERT INTO user_profile (email, full_name) VALUES (?, 'Ana Lopez')")
    .run(ana.email);

  serviceId = randomUUID();
  queueId = randomUUID();
  db.prepare(`
    INSERT INTO service (id, name, expected_duration_minutes)
    VALUES (?, 'Advising', 15)
  `).run(serviceId);
  db.prepare(`
    INSERT INTO queue (id, service_id, status, created_at)
    VALUES (?, ?, 'open', '2026-03-07T00:00:00.000Z')
  `).run(queueId, serviceId);

  const users = { admin, ana };
  app = createApp({
    db,
    resolveUser: async req => users[req.get('x-test-user')] ?? null,
  });
});

afterEach(() => {
  app?.locals.stopSubscribers();
  if (db?.isOpen) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function addServedVisit(joinedAt, finishedAt = joinedAt) {
  const id = randomUUID();
  db.prepare(`
    INSERT INTO queue_entry
      (id, queue_id, user_id, priority_level, position, joined_at, status, finished_at)
    VALUES (?, ?, ?, 0, 0, ?, 'served', ?)
  `).run(id, queueId, ana.id, joinedAt, finishedAt);
  return id;
}

test.each([JSON_URL, CSV_URL])('requires administrator access for %s', async url => {
  await request(app).get(url).expect(401);
  await request(app).get(url).set('x-test-user', 'ana').expect(403);
});

test('returns matching JSON and CSV for a filtered Chicago date', async () => {
  // March 8, 2026 is a 23-hour day in Chicago.
  addServedVisit('2026-03-08T05:59:59.999Z');
  const firstId = addServedVisit(
    '2026-03-08T06:00:00.000Z',
    '2026-03-08T06:15:00.000Z',
  );
  const lastId = addServedVisit('2026-03-09T04:59:59.999Z');
  addServedVisit('2026-03-09T05:00:00.000Z');

  const filters = { serviceId, from: '2026-03-08', to: '2026-03-08' };
  const json = await request(app).get(JSON_URL)
    .set('x-test-user', 'admin').query(filters).expect(200);

  expect(json.body.data.summary).toEqual({
    entryCount: 2,
    servedCount: 2,
    waitingCount: 0,
    canceledCount: 0,
    averageWaitMinutes: 7.5,
  });
  expect(json.body.data.entries.map(entry => entry.entryId)).toEqual([lastId, firstId]);
  expect(json.body.data.entries[1]).toMatchObject({
    customerName: 'Ana Lopez',
    customerEmail: ana.email,
    waitMinutes: 15,
  });

  const csv = await request(app).get(CSV_URL)
    .set('x-test-user', 'admin').query(filters)
    .expect('Content-Type', /text\/csv/)
    .expect('Content-Disposition', 'attachment; filename="queue-activity.csv"')
    .expect(200);

  const [header, ...rows] = csv.text.trimEnd().split('\r\n');
  const columns = header.split(',');
  const entryRows = rows.filter(row => row.startsWith('entry,')).map(row => row.split(','));
  const overallRow = rows.find(row => row.startsWith('overall,')).split(',');

  expect(entryRows.map(row => row[columns.indexOf('entryId')])).toEqual([lastId, firstId]);
  expect(overallRow[columns.indexOf('servedCount')]).toBe('2');
  expect(overallRow[columns.indexOf('averageWaitMinutes')]).toBe('7.5');
});

test.each([JSON_URL, CSV_URL])('rejects invalid filters and unknown services for %s', async url => {
  const getAsAdmin = () => request(app).get(url).set('x-test-user', 'admin');

  await getAsAdmin().query({ from: '2026-02-30' }).expect(400);
  await getAsAdmin().query({ from: '2026-03-09', to: '2026-03-08' }).expect(400);
  await getAsAdmin().query({ serviceId: randomUUID() }).expect(404);
});