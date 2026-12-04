// Seeds fictional demo data for the final presentation.
//   npm run demo:seed   fills an empty database
//   npm run demo:reset  deletes the database file, migrates, and seeds again
// Stop the backend first: reset deletes the SQLite file the server has open.
const { rmSync } = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../src/database/connection');
const { runMigrations } = require('../src/database/migrate');
const { seedDemo } = require('../src/modules/heera/demoSeed');

const BACKEND_ROOT = path.resolve(__dirname, '..');
const filename = process.env.QUEUESMART_DB_PATH || 'data/queuesmart.sqlite';
const resolved = path.resolve(BACKEND_ROOT, filename);
const shown = path.relative(BACKEND_ROOT, resolved).startsWith('..') ? resolved : path.relative(BACKEND_ROOT, resolved);

async function main() {
  if (process.argv.includes('--reset')) {
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${resolved}${suffix}`, { force: true });
    console.log(`Deleted ${shown}.`);
  }

  const db = openDatabase({ filename });
  try {
    runMigrations(db);
    const summary = await seedDemo(db);
    console.log(`Seeded demo data in ${shown}.`);
    console.log(`  Password for every demo account: ${summary.password}`);
    console.log(`  Admin:    ${summary.admin}`);
    console.log(`  Customer: ${summary.customer}`);
    console.log(`  ${summary.services.historical.name}: historical estimate, ${summary.services.historical.waiting} waiting`);
    console.log(`  ${summary.services.fallback.name}: configured fallback, ${summary.services.fallback.waiting} waiting`);
  } finally {
    db.close();
  }
}

main().catch(error => {
  console.error(`Demo seed failed: ${error.message}`);
  process.exitCode = 1;
});
