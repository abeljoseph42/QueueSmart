const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { openDatabase } = require('../src/database/connection');
const { runMigrations } = require('../src/database/migrate');
const { createReportRepository } = require('../src/modules/nik/reportRepository');
const { createReportService } = require('../src/modules/nik/reportService');

const FROM = '2026-12-04T06:00:00.000Z';
const BEFORE = '2026-12-05T06:00:00.000Z';
const EMAIL = 'jordan@example.com';

let dir;
let db;
let repo;
let customerId;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queuesmart-reports-'));
  db = openDatabase({ filename: path.join(dir, 'test.sqlite') });
  runMigrations(db);
  repo = createReportRepository(db);
  customerId = randomUUID();

  db.prepare("INSERT INTO user_credentials (id, email, password_hash) VALUES (?, ?, 'hash')")
    .run(customerId, EMAIL);
});

afterEach(() => {
  if (db?.isOpen) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function addQueue() {
  const serviceId = randomUUID();
  const queueId = randomUUID();

  db.prepare("INSERT INTO service (id, name, expected_duration_minutes) VALUES (?, 'Advising', 15)")
    .run(serviceId);
  db.prepare('INSERT INTO queue (id, service_id, created_at) VALUES (?, ?, ?)')
    .run(queueId, serviceId, FROM);

  return { serviceId, queueId };
}

function addVisit(queueId, joinedAt, status = 'waiting', finishedAt = null) {
  const id = randomUUID();
  const position = status === 'waiting' ? 1 : 0;

  db.prepare(`
    INSERT INTO queue_entry
      (id, queue_id, user_id, priority_level, position, joined_at, status, finished_at)
    VALUES (?, ?, ?, 0, ?, ?, ?, ?)
  `).run(id, queueId, customerId, position, joinedAt, status, finishedAt);

  return id;
}

test('returns one row per visit with the customer and service fields', () => {
  const { queueId, serviceId } = addQueue();
  db.prepare('INSERT INTO user_profile (email, full_name) VALUES (?, ?)')
    .run(EMAIL, 'Jordan Lee');

  const finishedAt = '2026-12-04T06:10:00.000Z';
  const served = addVisit(queueId, FROM, 'served', finishedAt);
  const joinedAt = '2026-12-04T06:20:00.000Z';
  const waiting = addVisit(queueId, joinedAt);

  const rows = repo.listQueueParticipation();

  expect(rows.map(row => row.entryId)).toEqual([waiting, served]);
  expect(rows[0]).toEqual({
    entryId: waiting,
    customerId,
    customerName: 'Jordan Lee',
    customerEmail: EMAIL,
    serviceId,
    status: 'waiting',
    joinedAt,
    finishedAt: null,
  });
  expect(rows[1]).toMatchObject({ status: 'served', finishedAt });
});

test('filters by service and includes the start but excludes the end', () => {
  const { queueId, serviceId } = addQueue();
  const other = addQueue();

  addVisit(queueId, '2026-12-04T05:59:59.999Z', 'served', FROM);
  const included = addVisit(queueId, FROM, 'canceled', FROM);
  addVisit(queueId, BEFORE);
  addVisit(other.queueId, FROM);

  const rows = repo.listQueueParticipation({
    serviceId,
    joinedFrom: FROM,
    joinedBefore: BEFORE,
  });

  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    entryId: included,
    customerName: EMAIL,
    status: 'canceled',
  });
});

test('calculates overall and per-service totals from queue visits', () => {
  const first = addQueue();
  const second = addQueue();
  const reportService = createReportService(repo);

  addVisit(first.queueId, FROM, 'served', '2026-12-04T06:05:00.000Z');
  addVisit(first.queueId, FROM, 'served', '2026-12-04T06:10:00.000Z');
  const waitingId = addVisit(first.queueId, '2026-12-04T06:20:00.000Z');

  const servedId = addVisit(
    second.queueId, FROM, 'served', '2026-12-04T06:30:00.000Z',
  );
  const canceledId = addVisit(
    second.queueId,
    '2026-12-04T06:35:00.000Z',
    'canceled',
    '2026-12-04T06:40:00.000Z',
  );

  const report = reportService.getQueueActivity();

  expect(report.summary).toEqual({
    entryCount: 5,
    servedCount: 3,
    waitingCount: 1,
    canceledCount: 1,
    averageWaitMinutes: 15,
  });

  expect(report.services).toHaveLength(2);
  expect(report.services).toEqual(expect.arrayContaining([
    expect.objectContaining({
      serviceId: first.serviceId,
      serviceName: 'Advising',
      expectedDurationMinutes: 15,
      queueStatus: 'closed',
      entryCount: 3,
      servedCount: 2,
      waitingCount: 1,
      canceledCount: 0,
      averageWaitMinutes: 7.5,
    }),
    expect.objectContaining({
      serviceId: second.serviceId,
      entryCount: 2,
      servedCount: 1,
      waitingCount: 0,
      canceledCount: 1,
      averageWaitMinutes: 30,
    }),
  ]));

  expect(report.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ entryId: servedId, waitMinutes: 30 }),
    expect.objectContaining({ entryId: waitingId, waitMinutes: null }),
    expect.objectContaining({ entryId: canceledId, waitMinutes: null }),
  ]));
});

test('includes the selected service with zero totals when no visits match', () => {
  const selected = addQueue();
  const other = addQueue();
  const reportService = createReportService(repo);

  addVisit(other.queueId, FROM, 'served', '2026-12-04T06:05:00.000Z');

  const report = reportService.getQueueActivity({ serviceId: selected.serviceId });
  const emptySummary = {
    entryCount: 0,
    servedCount: 0,
    waitingCount: 0,
    canceledCount: 0,
    averageWaitMinutes: null,
  };

  expect(report.summary).toEqual(emptySummary);
  expect(report.entries).toEqual([]);
  expect(report.services).toEqual([{
    serviceId: selected.serviceId,
    serviceName: 'Advising',
    expectedDurationMinutes: 15,
    queueStatus: 'closed',
    ...emptySummary,
  }]);
});