const { withWriteTransaction } = require('../../database/connection');
const { createStore } = require('../../shared/store');
const { createAuthService } = require('../nik/auth.service');
const { createServiceManager } = require('../abel/serviceManager');
const { createQueueEntryRepository } = require('../bryan/queueEntryRepository');
const { createAppointmentRepository } = require('./appointmentRepository');
const { createNotificationService } = require('./notificationService');

// Fictional, local-only demo data for the final presentation. Every account shares one password.
const DEMO_PASSWORD = 'QueueSmartDemo1';
const MINUTE = 60 * 1000;

const person = (key, name) => ({ key, name, email: `demo.${key}@example.com` });

const DEMO_ADMIN = person('admin', 'Demo Administrator');
const DEMO_CUSTOMER = person('customer', 'Riley Customer');
const WAITING = [
  person('waiting1', 'Morgan Patel'),
  person('waiting2', 'Casey Nguyen'),
  person('waiting3', 'Jamie Rivera'),
];
const HISTORY = [
  person('history1', 'Alex Kim'),
  person('history2', 'Taylor Brooks'),
  person('history3', 'Sam Ortiz'),
  person('history4', 'Jordan Lee'),
  person('history5', 'Drew Carter'),
  person('history6', 'Quinn Foster'),
  person('history7', 'Reese Morgan'),
];

// Historical case: 7 served visits 4 minutes apart give 6 qualifying 4-minute gaps (median 4).
// The demo customer joins behind 3 people, so position 4 shows about 3 x 4 = 12 minutes.
const HISTORICAL_SERVICE = {
  name: 'Academic Advising',
  description: 'Demo service with recent history: the estimate uses the observed pace.',
  expectedDurationMinutes: 10,
  priority: 'low',
};
// Fallback case: one served visit has no gaps, so the estimate uses the 15 configured minutes.
const FALLBACK_SERVICE = {
  name: 'Financial Aid Help',
  description: 'Demo service with little history: the estimate uses the expected duration.',
  expectedDurationMinutes: 15,
  priority: 'low',
};

function tomorrowAtTenCentral(now) {
  const day = new Date(now.getTime() + 24 * 60 * MINUTE);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', year: 'numeric', month: 'numeric', day: 'numeric', timeZoneName: 'shortOffset',
  }).formatToParts(day).map(part => [part.type, part.value]));
  // shortOffset is "GMT-6" in winter and "GMT-5" in summer.
  const offsetHours = Number(parts.timeZoneName.replace('GMT', ''));
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), 10 - offsetHours));
}

function assertEmpty(db) {
  const { users } = db.prepare('SELECT count(*) AS users FROM user_credentials').get();
  const { services } = db.prepare('SELECT count(*) AS services FROM service').get();
  if (users || services) {
    throw new Error('The database already has data. Run npm run demo:reset to wipe it and seed the demo again.');
  }
}

// Builds the timeline relative to `now`, so the history always falls inside the estimator's
// 30-day window. Events run in time order through Bryan's repository with a fake clock.
function timeline(now, ids) {
  const at = minutesAgo => new Date(now.getTime() - minutesAgo * MINUTE);
  const base = 90;
  const events = [];
  HISTORY.forEach((p, i) => {
    // Everyone joins before the first serve, so each gap is measured while people are waiting.
    events.push({ at: at(base - i), type: 'join', queue: 'historical', user: p.key });
    events.push({ at: at(base - 10 - 4 * i), type: 'serve', queue: 'historical', user: p.key });
  });
  events.push({ at: at(base - 40), type: 'join', queue: 'fallback', user: HISTORY[0].key });
  events.push({ at: at(base - 55), type: 'serve', queue: 'fallback', user: HISTORY[0].key });
  // Current waiters join after the last historical serve, so the live serve-next does not
  // add an idle gap and the median stays at 4.
  WAITING.forEach((p, i) => {
    events.push({ at: at(6 - 2 * i), type: 'join', queue: 'historical', user: p.key });
  });
  events.push({ at: at(5), type: 'join', queue: 'fallback', user: WAITING[0].key });
  return events.map(event => ({ ...event, queueId: ids.queues[event.queue], userId: ids.users[event.user] }))
    .sort((a, b) => a.at - b.at);
}

function seedQueueActivity(db, now, ids) {
  let clock = now;
  const entries = createQueueEntryRepository(db, { now: () => clock });
  const open = new Map();
  withWriteTransaction(db, tx => {
    timeline(now, ids).forEach(event => {
      clock = event.at;
      const key = `${event.queueId}:${event.userId}`;
      if (event.type === 'join') {
        open.set(key, entries.insertWaiting({ queueId: event.queueId, userId: event.userId, priorityLevel: 0 }, tx).id);
      } else {
        entries.finishEntry(open.get(key), 'served', tx);
        open.delete(key);
      }
    });
  });
}

// Creates the demo accounts, services, queue history, and one appointment in an empty database.
async function seedDemo(db, { now = new Date(), password = DEMO_PASSWORD } = {}) {
  assertEmpty(db);
  const store = createStore();
  const notifications = createNotificationService(db);
  const auth = createAuthService({ store, db, notificationService: notifications });

  const users = {};
  users.admin = (await auth.registerAdmin({ name: DEMO_ADMIN.name, email: DEMO_ADMIN.email, password })).id;
  for (const p of [DEMO_CUSTOMER, ...WAITING, ...HISTORY]) {
    users[p.key] = (await auth.register({ name: p.name, email: p.email, password })).id;
  }

  const manager = createServiceManager({ store, db });
  const services = {};
  const queues = {};
  for (const [key, input] of [['historical', HISTORICAL_SERVICE], ['fallback', FALLBACK_SERVICE]]) {
    const service = manager.createService(input);
    manager.setQueueOpen(service.id, true);
    services[key] = service.id;
    queues[key] = db.prepare('SELECT id FROM queue WHERE service_id = ?').get(service.id).id;
  }

  seedQueueActivity(db, now, { users, queues });

  // A booked appointment tomorrow at 10:00 AM Central, for the appointments, calendar link,
  // and notification smoke test.
  const startsAt = tomorrowAtTenCentral(now);
  const appointment = createAppointmentRepository(db, { now: () => now, notifications })
    .create({ userId: users.customer, serviceId: services.fallback, startsAt: startsAt.toISOString() });

  await notifications.settled();

  return {
    password,
    admin: DEMO_ADMIN.email,
    customer: DEMO_CUSTOMER.email,
    services: {
      historical: { id: services.historical, name: HISTORICAL_SERVICE.name, waiting: WAITING.length },
      fallback: { id: services.fallback, name: FALLBACK_SERVICE.name, waiting: 1 },
    },
    appointmentId: appointment.id,
  };
}

module.exports = {
  DEMO_PASSWORD, DEMO_ADMIN, DEMO_CUSTOMER, WAITING, HISTORY,
  HISTORICAL_SERVICE, FALLBACK_SERVICE, seedDemo,
};
