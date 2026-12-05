const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { openDatabase } = require('../src/database/connection');
const { runMigrations } = require('../src/database/migrate');
const { seedDemo } = require('../src/modules/heera/demoSeed');
const { qualifyingGaps, median } = require('../src/modules/bryan/waitEstimator');
const { createQueueEntryRepository } = require('../src/modules/bryan/queueEntryRepository');

const backend = path.join(__dirname, '..');
let dir;
let file;
let port;
let child;
let summary;

const freePort = () => new Promise(resolve => {
  const probe = net.createServer().listen(0, () => {
    const { port: free } = probe.address();
    probe.close(() => resolve(free));
  });
});

function startServer() {
  const { DEMO_ADMIN_EMAIL, DEMO_ADMIN_PASSWORD, ...env } = process.env;
  child = spawn(process.execPath, ['src/server.js'], {
    cwd: backend,
    env: { ...env, PORT: String(port), QUEUESMART_DB_PATH: file, NODE_NO_WARNINGS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => { if (String(chunk).includes('listening')) resolve(); });
    child.once('exit', code => reject(new Error(`server exited early with code ${code}`)));
  });
}

function stopServer() {
  return new Promise(resolve => {
    child.removeAllListeners('exit');
    child.once('exit', resolve);
    child.kill('SIGTERM');
  });
}

async function call(method, url, token, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api${url}`, { method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const login = async email => (await call('POST', '/auth/login', null, { email, password: summary.password }))
  .body.data.token;
const estimate = ({ position, estimatedWaitMinutes, estimateSource }) => ({ position, estimatedWaitMinutes, estimateSource });

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queuesmart-bryan-eta-scenario-'));
  file = path.join(dir, 'demo.sqlite');
  const db = openDatabase({ filename: file });
  runMigrations(db);
  summary = await seedDemo(db);
  db.close();
  port = await freePort();
});

afterAll(async () => {
  if (child && child.exitCode === null && child.signalCode === null) await stopServer();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the seeded history gives the historical service a 4-minute median and the fallback service no gaps', () => {
  const db = openDatabase({ filename: file });
  try {
    const repo = createQueueEntryRepository(db);
    const queueOf = serviceId => db.prepare('SELECT id FROM queue WHERE service_id = ?').get(serviceId).id;
    const historical = qualifyingGaps(repo.listRecentServed(queueOf(summary.services.historical.id)));
    expect(historical).toHaveLength(6);
    expect(median(historical)).toBe(4);
    expect(qualifyingGaps(repo.listRecentServed(queueOf(summary.services.fallback.id)))).toEqual([]);
  } finally {
    db.close();
  }
});

test('full demo on the real server: join, serve-next, restart, next in line, and the configured fallback', async () => {
  const { historical, fallback } = summary.services;
  await startServer();
  let customer = await login(summary.customer);
  let admin = await login(summary.admin);

  const joined = await call('POST', `/services/${historical.id}/queue/join`, customer, {});
  expect(joined.status).toBe(201);
  expect(estimate(joined.body.data)).toEqual({ position: 4, estimatedWaitMinutes: 12, estimateSource: 'historical' });

  const adminView = await call('GET', `/admin/services/${historical.id}/queue`, admin);
  expect(adminView.body.data.map(estimate).at(-1)).toEqual(estimate(joined.body.data));

  expect((await call('POST', `/admin/services/${historical.id}/queue/serve-next`, admin)).status).toBe(200);
  const afterServe = await call('GET', `/services/${historical.id}/queue/me`, customer);
  expect(estimate(afterServe.body.data)).toEqual({ position: 3, estimatedWaitMinutes: 8, estimateSource: 'historical' });

  const dashboard = await call('GET', '/me/dashboard', customer);
  expect(dashboard.body.data.queues.map(estimate)).toEqual([estimate(afterServe.body.data)]);

  await stopServer();
  await startServer();
  expect((await call('GET', `/services/${historical.id}/queue/me`, customer)).status).toBe(401);
  customer = await login(summary.customer);
  admin = await login(summary.admin);
  const afterRestart = await call('GET', `/services/${historical.id}/queue/me`, customer);
  expect(estimate(afterRestart.body.data)).toEqual({ position: 3, estimatedWaitMinutes: 8, estimateSource: 'historical' });

  await call('POST', `/admin/services/${historical.id}/queue/serve-next`, admin);
  await call('POST', `/admin/services/${historical.id}/queue/serve-next`, admin);
  const next = await call('GET', `/services/${historical.id}/queue/me`, customer);
  expect(estimate(next.body.data)).toEqual({ position: 1, estimatedWaitMinutes: 0, estimateSource: 'historical' });

  const fallbackJoin = await call('POST', `/services/${fallback.id}/queue/join`, customer, {});
  expect(estimate(fallbackJoin.body.data)).toEqual({ position: 2, estimatedWaitMinutes: 15, estimateSource: 'configured' });
}, 30000);