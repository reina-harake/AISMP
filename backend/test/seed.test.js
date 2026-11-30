/**
 * Demo seeding (scripts/seed.js) run for real against FRESH throwaway databases.
 *
 * DISPOSABLE DATABASE SERVER ONLY. Each test creates its own database (aismp_seedtest_<pid>), loads
 * database/schema.sql, runs the seed script and drops the database afterwards. Skipped unless
 * RACE_TEST_DB=disposable, with a MySQL account allowed to create databases:
 *   RACE_TEST_DB=disposable RACE_DB_HOST=... RACE_DB_PORT=3306 RACE_DB_USER=root RACE_DB_PASSWORD=... \
 *   node --test test/seed.test.js
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const ENABLED = process.env.RACE_TEST_DB === 'disposable';
const SKIP = ENABLED ? false : 'set RACE_TEST_DB=disposable (and RACE_DB_*) to run against a throwaway database server';
const DB_NAME = `aismp_seedtest_${process.pid}`;
const BACKEND = path.join(__dirname, '..');

// the five departments that had no demo staff before
const NEW_STAFF = {
  street_lighting: 'lighting@aismp.lb',
  parking: 'parking@aismp.lb',
  stray_animals: 'animals@aismp.lb',
  public_spaces: 'parks@aismp.lb',
  illegal_construction: 'permits@aismp.lb',
};

let server;   // connection without a default database
let db;       // connection to the test database

const rows = async (sql, params) => (await db.query(sql, params))[0];
const count = async (table) => Number((await rows(`SELECT COUNT(*) AS n FROM ${table}`))[0].n);

async function freshDatabase() {
  if (db) await db.end();
  await server.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``);
  await server.query(`CREATE DATABASE \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  const mysql = require('mysql2/promise');
  db = await mysql.createConnection({ ...connection(), database: DB_NAME, multipleStatements: true });
  await db.query(fs.readFileSync(path.join(BACKEND, '../database/schema.sql'), 'utf8'));
}

const connection = () => ({
  host: process.env.RACE_DB_HOST || 'localhost',
  port: Number(process.env.RACE_DB_PORT || 3306),
  user: process.env.RACE_DB_USER || 'root',
  password: process.env.RACE_DB_PASSWORD,
});

/** Runs scripts/seed.js against the test database. Every setting is passed explicitly (a local .env can't interfere). */
function runSeed({ nodeEnv = 'development', seedDemo }) {
  const c = connection();
  const env = {
    PATH: process.env.PATH,
    NODE_ENV: nodeEnv,
    SEED_DEMO: seedDemo,
    DB_HOST: c.host, DB_PORT: String(c.port), DB_USER: c.user, DB_PASSWORD: c.password, DB_NAME,
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    ADMIN_EMAIL: '', ADMIN_PASSWORD: '',
  };
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ['scripts/seed.js'], { cwd: BACKEND, env, timeout: 120000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`seed failed: ${err.message}\n${stdout}\n${stderr}`));
      else resolve(stdout + stderr);
    });
  });
}

before(async () => {
  if (!ENABLED) return;
  const mysql = require('mysql2/promise');
  server = await mysql.createConnection(connection());
});

after(async () => {
  if (db) await db.end();
  if (server) {
    await server.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``);
    await server.end();
  }
});

test('SEED_DEMO=true: every department, including the five new ones, has an active demo employee', { skip: SKIP }, async () => {
  await freshDatabase();
  await runSeed({ seedDemo: 'true' });

  const perDept = await rows(
    `SELECT d.category, COUNT(u.user_id) AS staff FROM departments d
       LEFT JOIN employees e ON e.department_id = d.department_id
       LEFT JOIN users u ON u.user_id = e.user_id AND u.is_active = 1 AND u.role = 'employee'
      GROUP BY d.department_id, d.category`
  );
  assert.equal(perDept.length, 11);
  for (const d of perDept) assert.ok(Number(d.staff) >= 1, `department "${d.category}" has no demo employee`);

  for (const [category, email] of Object.entries(NEW_STAFF)) {
    const [u] = await rows(
      `SELECT u.role, u.is_active, u.password_hash, d.category FROM users u
         JOIN employees e ON e.user_id = u.user_id JOIN departments d ON d.department_id = e.department_id
        WHERE u.email = ?`, [email]
    );
    assert.ok(u, `${email} exists`);
    assert.deepEqual([u.role, u.is_active, u.category], ['employee', 1, category], email);
    assert.match(u.password_hash, /^\$2[ab]\$12\$/, `${email}: bcrypt hash, like the other demo accounts`);
  }
});

test('running the seed again creates no duplicates and changes nothing', { skip: SKIP }, async () => {
  // continues on the database seeded by the previous test
  const snapshot = async () => ({
    users: await count('users'),
    employees: await count('employees'),
    complaints: await count('complaints'),
    hashes: (await rows('SELECT email, password_hash FROM users ORDER BY email')).map((r) => `${r.email}:${r.password_hash}`).join('|'),
  });
  const first = await snapshot();
  await runSeed({ seedDemo: 'true' });
  await runSeed({ seedDemo: 'true' });
  assert.deepEqual(await snapshot(), first);
});

test('SEED_DEMO=false creates no demo accounts at all', { skip: SKIP }, async () => {
  await freshDatabase();
  await runSeed({ seedDemo: 'false' });
  assert.deepEqual([await count('users'), await count('employees'), await count('complaints')], [0, 0, 0]);
});

test('production ignores SEED_DEMO=true', { skip: SKIP }, async () => {
  await freshDatabase();
  const out = await runSeed({ nodeEnv: 'production', seedDemo: 'true' });
  assert.match(out, /SEED_DEMO is ignored in production/);
  assert.deepEqual([await count('users'), await count('employees'), await count('complaints')], [0, 0, 0]);
});

test('existing accounts that use a demo email are never changed or turned into demo staff', { skip: SKIP }, async () => {
  await freshDatabase();
  // a real citizen who happens to use one demo email, and a real employee using another one (in Water)
  await db.query("INSERT INTO users (name, email, password_hash, role, language) VALUES ('Real Citizen', 'parking@aismp.lb', 'existing-hash-1', 'citizen', 'ar')");
  await db.query("INSERT INTO users (name, email, password_hash, role, language) VALUES ('Real Employee', 'lighting@aismp.lb', 'existing-hash-2', 'employee', 'fr')");
  await db.query(`INSERT INTO employees (user_id, department_id, job_title)
    SELECT u.user_id, d.department_id, 'Real job' FROM users u, departments d WHERE u.email = 'lighting@aismp.lb' AND d.category = 'water'`);
  const before = await rows("SELECT * FROM users WHERE email IN ('parking@aismp.lb', 'lighting@aismp.lb') ORDER BY email");

  const out = await runSeed({ seedDemo: 'true' });
  assert.match(out, /parking@aismp\.lb already exists as a citizen account; it was NOT made a demo employee/);

  assert.deepEqual(await rows("SELECT * FROM users WHERE email IN ('parking@aismp.lb', 'lighting@aismp.lb') ORDER BY email"), before);
  assert.equal((await rows("SELECT COUNT(*) AS n FROM employees e JOIN users u ON u.user_id = e.user_id WHERE u.email = 'parking@aismp.lb'"))[0].n, 0);
  const [lighting] = await rows(
    `SELECT d.category, e.job_title FROM employees e JOIN users u ON u.user_id = e.user_id
       JOIN departments d ON d.department_id = e.department_id WHERE u.email = 'lighting@aismp.lb'`
  );
  assert.deepEqual([lighting.category, lighting.job_title], ['water', 'Real job'], 'existing employee keeps department and job');
  // the other new demo employees are still created
  for (const email of ['animals@aismp.lb', 'parks@aismp.lb', 'permits@aismp.lb']) {
    assert.equal((await rows("SELECT COUNT(*) AS n FROM employees e JOIN users u ON u.user_id = e.user_id WHERE u.email = ? AND u.role = 'employee'", [email]))[0].n, 1, email);
  }
});
