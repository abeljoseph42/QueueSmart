const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { openDatabase } = require('../src/database/connection');
const { runMigrations } = require('../src/database/migrate');
const {
  ETA_HISTORY_DAYS, ETA_HISTORY_LIMIT, createQueueEntryRepository,
} = require('../src/modules/bryan/queueEntryRepository');

const {
  MIN_HISTORICAL_GAPS, ESTIMATE_SOURCES, qualifyingGaps, median, perPersonEstimate, estimateWait,
  createWaitEstimator,
} = require('../src/modules/bryan/waitEstimator');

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


const served = (...pairs) => pairs.map(([joined, finished]) => ({
  joinedAt: iso(T0 + joined * MINUTE), finishedAt: iso(T0 + finished * MINUTE) }));

describe('qualifying gaps', () => {
  test('measures minutes between consecutive serves while people were waiting', () => {
    expect(qualifyingGaps(served([0, 4], [0, 8], [1, 12], [2, 16]))).toEqual([4, 4, 4]);
  });

  test('skips idle gaps where the next person joined after the previous serve', () => {
    expect(qualifyingGaps(served([0, 4], [5, 30], [6, 34]))).toEqual([4]);
  });

  test('keeps a gap when the next person joined exactly at the previous serve', () => {
    expect(qualifyingGaps(served([0, 4], [4, 9]))).toEqual([5]);
  });

  test('skips zero-length gaps from serves at the same moment', () => {
    expect(qualifyingGaps(served([0, 4], [0, 4], [0, 7]))).toEqual([3]);
  });

  test('fewer than two serves give no gaps', () => {
    expect(qualifyingGaps([])).toEqual([]);
    expect(qualifyingGaps(served([0, 4]))).toEqual([]);
  });

  test('keeps fractional minutes', () => {
    expect(qualifyingGaps(served([0, 4], [0, 6.5]))).toEqual([2.5]);
  });
});

describe('median', () => {
  test('takes the middle value of an odd count, in any input order', () => {
    expect(median([9, 3, 4])).toBe(4);
  });

  test('averages the two middle values of an even count', () => {
    expect(median([2, 8, 4, 6])).toBe(5);
  });

  test('does not change the input array', () => {
    const values = [3, 1, 2];
    median(values);
    expect(values).toEqual([3, 1, 2]);
  });
});

describe('per-person estimate', () => {
  test('needs at least three qualifying gaps to use history', () => {
    expect(MIN_HISTORICAL_GAPS).toBe(3);
    expect(ESTIMATE_SOURCES).toEqual(['historical', 'configured']);
  });

  test('uses the median of the gaps once there are three or more', () => {
    expect(perPersonEstimate(served([0, 4], [0, 7], [0, 12], [0, 16]), 10)).toEqual({ minutes: 4, source: 'historical' });
  });

  test('falls back to the configured duration with sparse history', () => {
    expect(perPersonEstimate(served([0, 4], [0, 8], [0, 12]), 10)).toEqual({ minutes: 10, source: 'configured' });
    expect(perPersonEstimate([], 15)).toEqual({ minutes: 15, source: 'configured' });
  });

  test('falls back when most gaps are idle time', () => {
    const idle = served([0, 4], [5, 30], [31, 60], [61, 90], [62, 94]);
    expect(perPersonEstimate(idle, 10)).toEqual({ minutes: 10, source: 'configured' });
  });

  test('a single long idle gap does not distort a historical median', () => {
    const steady = served([0, 4], [0, 8], [0, 12], [0, 16], [200, 300], [200, 304]);
    expect(perPersonEstimate(steady, 10)).toEqual({ minutes: 4, source: 'historical' });
  });
});

describe('wait for a position', () => {
  test('position 1 waits zero minutes whatever the pace', () => {
    expect(estimateWait(1, { minutes: 4, source: 'historical' })).toEqual({ estimatedWaitMinutes: 0, estimateSource: 'historical' });
    expect(estimateWait(1, { minutes: 15, source: 'configured' })).toEqual({ estimatedWaitMinutes: 0, estimateSource: 'configured' });
  });

  test('multiplies the per-person estimate by the people ahead', () => {
    expect(estimateWait(4, { minutes: 4, source: 'historical' }).estimatedWaitMinutes).toBe(12);
    expect(estimateWait(3, { minutes: 4, source: 'historical' }).estimatedWaitMinutes).toBe(8);
    expect(estimateWait(2, { minutes: 15, source: 'configured' }).estimatedWaitMinutes).toBe(15);
  });

  test('rounds to the nearest whole minute', () => {
    expect(estimateWait(4, { minutes: 4.4, source: 'historical' }).estimatedWaitMinutes).toBe(13);
    expect(estimateWait(4, { minutes: 4.5, source: 'historical' }).estimatedWaitMinutes).toBe(14);
    expect(estimateWait(2, { minutes: 2.49, source: 'historical' }).estimatedWaitMinutes).toBe(2);
  });

  test('is a nonnegative whole number', () => {
    const { estimatedWaitMinutes } = estimateWait(5, { minutes: 3.7, source: 'historical' });
    expect(Number.isInteger(estimatedWaitMinutes)).toBe(true);
    expect(estimatedWaitMinutes).toBeGreaterThanOrEqual(0);
  });
});

describe('estimates from stored history', () => {
  const estimator = () => createWaitEstimator({ entries: repo });

  function steadyHistory(queueId, count, gapMinutes, start = T0) {
    return Array.from({ length: count }, (_, i) =>
      visit(queueId, start + i * 1000, start + (10 + i * gapMinutes) * MINUTE));
  }

  test('the demo scenario: 4-minute pace shows about 12 minutes at position 4 and 8 at position 3', () => {
    const queueId = addQueue();
    steadyHistory(queueId, 7, 4);
    at(T0 + 60 * MINUTE);
    expect(estimator().estimateFor(queueId, 10, 4)).toEqual({ estimatedWaitMinutes: 12, estimateSource: 'historical' });
    expect(estimator().estimateFor(queueId, 10, 3)).toEqual({ estimatedWaitMinutes: 8, estimateSource: 'historical' });
    expect(estimator().estimateFor(queueId, 10, 1)).toEqual({ estimatedWaitMinutes: 0, estimateSource: 'historical' });
  });

  test('each service uses only its own history', () => {
    const fast = addQueue();
    const slow = addQueue();
    steadyHistory(fast, 5, 3);
    steadyHistory(slow, 5, 9);
    at(T0 + 120 * MINUTE);
    expect(estimator().perPersonFor(fast, 10)).toEqual({ minutes: 3, source: 'historical' });
    expect(estimator().perPersonFor(slow, 10)).toEqual({ minutes: 9, source: 'historical' });
  });

  test('a service with little history uses its configured duration', () => {
    const queueId = addQueue();
    steadyHistory(queueId, 3, 4);
    at(T0 + 60 * MINUTE);
    expect(estimator().estimateFor(queueId, 15, 2)).toEqual({ estimatedWaitMinutes: 15, estimateSource: 'configured' });
  });

  test('history older than 30 days no longer counts', () => {
    const queueId = addQueue();
    steadyHistory(queueId, 5, 4);
    at(T0 + 60 * MINUTE);
    expect(estimator().perPersonFor(queueId, 10).source).toBe('historical');
    at(T0 + 31 * DAY);
    expect(estimator().perPersonFor(queueId, 10)).toEqual({ minutes: 10, source: 'configured' });
  });

  test('canceled visits and idle periods are ignored', () => {
    const queueId = addQueue();
    steadyHistory(queueId, 4, 5);
    visit(queueId, T0 + 5 * MINUTE, T0 + 26 * MINUTE, 'canceled');
    visit(queueId, T0 + 300 * MINUTE, T0 + 310 * MINUTE);
    at(T0 + 400 * MINUTE);
    expect(estimator().perPersonFor(queueId, 10)).toEqual({ minutes: 5, source: 'historical' });
  });

  test('only the 20 most recent serves are used', () => {
    const queueId = addQueue();
    const gaps = [...Array(15).fill(20), ...Array(14).fill(2)];
    let finished = 10;
    visit(queueId, T0, T0 + finished * MINUTE);
    gaps.forEach((gap, i) => {
      finished += gap;
      visit(queueId, T0 + (i + 1) * 1000, T0 + finished * MINUTE);
    });
    at(T0 + 600 * MINUTE);
    expect(median(qualifyingGaps(repo.listRecentServed(queueId)))).toBe(2);
    expect(median(gaps)).toBe(20);
    expect(estimator().perPersonFor(queueId, 10)).toEqual({ minutes: 2, source: 'historical' });
  });
});