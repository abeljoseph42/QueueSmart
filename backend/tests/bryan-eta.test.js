const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { openDatabase } = require('../src/database/connection');
const { runMigrations } = require('../src/database/migrate');
const {
  ETA_HISTORY_DAYS, ETA_HISTORY_LIMIT, createQueueEntryRepository,
} = require('../src/modules/bryan/queueEntryRepository');

const UTC_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const T0 = Date.parse('2026-12-01T15:00:00.000Z');
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

let dir;
let file;
let db;
let current;
let repo;

const at = ms => { current = ms; };
const iso = ms => new Date(ms).toISOString();

function open() {
  db = openDatabase({ filename: file });
  runMigrations(db);
  repo = createQueueEntryRepository(db, { now: () => new Date(current) });
}

function addUser() {
  const id = randomUUID();
  db.prepare("INSERT INTO user_credentials (id, email, password_hash) VALUES (?, ?, 'hash')").run(id, `${id}@example.com`);
  return id;
}

function addQueue() {
  const serviceId = randomUUID();
  const queueId = randomUUID();
  db.prepare("INSERT INTO service (id, name, expected_duration_minutes) VALUES (?, 'Advising', 10)").run(serviceId);
  db.prepare("INSERT INTO queue (id, service_id, status, created_at) VALUES (?, ?, 'open', ?)").run(queueId, serviceId, iso(T0));
  return queueId;
}

function visit(queueId, joinedMs, finishedMs, status = 'served') {
  at(joinedMs);
  const entry = repo.insertWaiting({ queueId, userId: addUser(), priorityLevel: 1 });
  at(finishedMs);
  return repo.finishEntry(entry.id, status);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queuesmart-bryan-eta-'));
  file = path.join(dir, 'test.sqlite');
  current = T0;
  open();
});

afterEach(() => {
  if (db.isOpen) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('recent served entries for the estimate', () => {
  test('uses the last 30 days and at most 20 entries', () => {
    expect(ETA_HISTORY_DAYS).toBe(30);
    expect(ETA_HISTORY_LIMIT).toBe(20);
  });

  test('join and finish times are stored exactly as recorded and survive reopening the database', () => {
    const queueId = addQueue();
    const served = visit(queueId, T0, T0 + 4 * MINUTE);
    const [row] = repo.listRecentServed(queueId);
    expect(row).toEqual(served);
    expect(row).toMatchObject({ status: 'served', position: 0,
      joinedAt: iso(T0), finishedAt: iso(T0 + 4 * MINUTE) });
    expect(row.joinedAt).toMatch(UTC_MS);
    expect(row.finishedAt).toMatch(UTC_MS);
    db.close();
    open();
    expect(repo.listRecentServed(queueId)).toEqual([served]);
  });

  test('returns entries oldest-finished first, breaking ties by entry id', () => {
    const queueId = addQueue();
    const later = visit(queueId, T0, T0 + 9 * MINUTE);
    const first = visit(queueId, T0 + 1 * MINUTE, T0 + 2 * MINUTE);
    const tieA = visit(queueId, T0 + 3 * MINUTE, T0 + 5 * MINUTE);
    const tieB = visit(queueId, T0 + 4 * MINUTE, T0 + 5 * MINUTE);
    const tied = [tieA, tieB].sort((a, b) => a.id.localeCompare(b.id)).map(e => e.id);
    expect(repo.listRecentServed(queueId).map(e => e.id)).toEqual([first.id, ...tied, later.id]);
  });

  test('includes only served entries from the same queue', () => {
    const queueId = addQueue();
    const other = addQueue();
    const served = visit(queueId, T0, T0 + MINUTE);
    visit(queueId, T0, T0 + 2 * MINUTE, 'canceled');
    visit(other, T0, T0 + 3 * MINUTE);
    at(T0 + 4 * MINUTE);
    repo.insertWaiting({ queueId, userId: addUser(), priorityLevel: 1 });
    expect(repo.listRecentServed(queueId).map(e => e.id)).toEqual([served.id]);
  });

  test('includes an entry finished exactly 30 days ago and excludes anything older', () => {
    const queueId = addQueue();
    const edge = visit(queueId, T0 - MINUTE, T0);
    visit(queueId, T0 - 2 * MINUTE, T0 - 1);
    at(T0 + 30 * DAY);
    expect(repo.listRecentServed(queueId).map(e => e.id)).toEqual([edge.id]);
    at(T0 + 30 * DAY + 1);
    expect(repo.listRecentServed(queueId)).toEqual([]);
  });

  test('keeps only the 20 most recent, still oldest first', () => {
    const queueId = addQueue();
    const all = Array.from({ length: 25 }, (_, i) => visit(queueId, T0 + i * MINUTE, T0 + (i + 1) * MINUTE));
    const recent = repo.listRecentServed(queueId);
    expect(recent).toHaveLength(20);
    expect(recent.map(e => e.id)).toEqual(all.slice(5).map(e => e.id));
  });

  test('a queue with no served history returns an empty list', () => {
    expect(repo.listRecentServed(addQueue())).toEqual([]);
  });
});