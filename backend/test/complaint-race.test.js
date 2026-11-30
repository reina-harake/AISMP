/**
 * Complaint status changes and department moves under concurrency: a complaint is resolved (or rejected
 * as invalid) once, a move never leaves it "assigned" to nobody, and points, history and notifications stay
 * consistent, also when the transaction fails.
 *
 * DISPOSABLE DATABASE ONLY. These tests change data directly and create a temporary trigger, so they
 * are skipped unless RACE_TEST_DB=disposable. Needs a stack with the demo data (SEED_DEMO=true) and a
 * database account allowed to create triggers:
 *   RACE_TEST_DB=disposable API_URL=http://localhost:3000 \
 *   RACE_DB_HOST=... RACE_DB_PORT=3306 RACE_DB_USER=root RACE_DB_PASSWORD=... RACE_DB_NAME=aismp \
 *   node --test test/complaint-race.test.js
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const ENABLED = process.env.RACE_TEST_DB === 'disposable';
const SKIP = ENABLED ? false : 'set RACE_TEST_DB=disposable (and RACE_DB_*) to run against a throwaway database';
const API = `${process.env.API_URL || 'http://localhost:3000'}/api`;
const PARALLEL = 10;

let db;
const tok = {};
const triggers = [];
let savedPoints = [];   // the demo citizens' points, restored afterwards (the tests set and change them directly)

async function call(method, path, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}
const one = async (sql, params) => (await db.query(sql, params))[0][0];

/** A new complaint by `citizen`, assigned and moved to in_progress by the admin. */
async function inProgressComplaint(citizen = 'nour') {
  const created = await call('POST', '/complaints', {
    token: tok[citizen],
    body: { title: 'Race test water leak', description: 'A water pipe burst and the street is flooded since this morning.', area: 'Mazraa' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const c = created.body.complaint;
  const emps = await call('GET', `/departments/${c.department_id}/employees`, { token: tok.admin });
  assert.ok(emps.body.items?.length, 'the department has an employee');
  assert.equal((await call('PATCH', `/complaints/${c.complaint_id}/assign`, { token: tok.admin, body: { employee_id: emps.body.items[0].employee_id } })).status, 200);
  assert.equal((await call('PATCH', `/complaints/${c.complaint_id}/status`, { token: tok.admin, body: { status: 'in_progress' } })).status, 200);
  return c;
}

/** Everything a status change touches, to compare before / after. */
async function snapshot(c) {
  const row = await one('SELECT status, resolved_at FROM complaints WHERE complaint_id = ?', [c.complaint_id]);
  const { points } = await one('SELECT points FROM users WHERE user_id = ?', [c.citizen_id]);
  const { resolved } = await one("SELECT COUNT(*) AS resolved FROM complaint_status_history WHERE complaint_id = ? AND status = 'resolved'", [c.complaint_id]);
  const { rejected } = await one("SELECT COUNT(*) AS rejected FROM complaint_status_history WHERE complaint_id = ? AND status = 'rejected'", [c.complaint_id]);
  const { notes } = await one('SELECT COUNT(*) AS notes FROM notifications WHERE user_id = ? AND link = ?', [c.citizen_id, `/complaints/${c.complaint_id}`]);
  return { status: row.status, resolved_at: row.resolved_at, points, resolved: Number(resolved), rejected: Number(rejected), notes: Number(notes) };
}

const parallel = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
const statuses = (results) => results.map((r) => r.status).sort().join(',');

before(async () => {
  if (!ENABLED) return;
  const mysql = require('mysql2/promise');
  db = mysql.createPool({
    host: process.env.RACE_DB_HOST || 'localhost',
    port: Number(process.env.RACE_DB_PORT || 3306),
    user: process.env.RACE_DB_USER || 'root',
    password: process.env.RACE_DB_PASSWORD,
    database: process.env.RACE_DB_NAME || 'aismp',
    connectionLimit: 4,
  });
  for (const [k, email] of [['admin', 'admin@aismp.lb'], ['nour', 'nour@example.com'], ['rami', 'rami@example.com']]) {
    tok[k] = (await call('POST', '/auth/login', { body: { email, password: 'Password123' } })).body.token;
    assert.ok(tok[k], `demo login ${email} (needs SEED_DEMO=true)`);
  }
  [savedPoints] = await db.query("SELECT user_id, points FROM users WHERE email IN ('nour@example.com', 'rami@example.com')");
});

after(async () => {
  if (!db) return;
  for (const name of triggers) await db.query(`DROP TRIGGER IF EXISTS \`${name}\``);
  // otherwise a citizen can end up a "trusted" reporter (100+ points) and later runs of the API tests see
  // their new complaints skip the "submitted" step
  for (const u of savedPoints) await db.query('UPDATE users SET points = ? WHERE user_id = ?', [u.points, u.user_id]);
  await db.end();
});

test(`${PARALLEL} simultaneous "resolved" requests: resolved once, points awarded once`, { skip: SKIP }, async () => {
  const c = await inProgressComplaint();
  const s0 = await snapshot(c);
  const results = await parallel(PARALLEL, () => call('PATCH', `/complaints/${c.complaint_id}/status`, { token: tok.admin, body: { status: 'resolved' } }));
  const s1 = await snapshot(c);

  assert.equal(results.filter((r) => r.status === 200).length, 1, `exactly one request succeeds (got ${statuses(results)})`);
  assert.ok(results.every((r) => r.status === 200 || r.status === 400), `losers get the normal 400 (got ${statuses(results)})`);
  assert.equal(s1.status, 'resolved');
  assert.ok(s1.resolved_at);
  assert.equal(s1.points - s0.points, 10, 'points +10 exactly once');
  assert.equal(s1.resolved, 1, 'one "resolved" history row');
  assert.equal(s1.notes - s0.notes, 1, 'one status notification');
});

test('repeating a "resolved" request after success changes nothing', { skip: SKIP }, async () => {
  const c = await inProgressComplaint();
  assert.equal((await call('PATCH', `/complaints/${c.complaint_id}/status`, { token: tok.admin, body: { status: 'resolved' } })).status, 200);
  const s0 = await snapshot(c);
  for (let i = 0; i < 3; i++) {
    const again = await call('PATCH', `/complaints/${c.complaint_id}/status`, { token: tok.admin, body: { status: 'resolved' } });
    assert.equal(again.status, 400);
    assert.match(again.body.error, /Cannot move complaint from "resolved"/);
  }
  assert.deepEqual(await snapshot(c), s0);
});

test(`${PARALLEL} simultaneous "rejected as invalid" requests: points deducted once`, { skip: SKIP }, async () => {
  const c = await inProgressComplaint('rami');
  await db.query('UPDATE users SET points = 100 WHERE user_id = ?', [c.citizen_id]);   // disposable DB: room to deduct
  const s0 = await snapshot(c);
  const results = await parallel(PARALLEL, () => call('PATCH', `/complaints/${c.complaint_id}/status`, {
    token: tok.admin, body: { status: 'rejected', note: 'Race test: false report', invalid: true },
  }));
  const s1 = await snapshot(c);

  assert.equal(results.filter((r) => r.status === 200).length, 1, `exactly one request succeeds (got ${statuses(results)})`);
  assert.equal(s1.status, 'rejected');
  assert.equal(s1.points - s0.points, -15, 'points -15 exactly once');
  assert.equal(s1.rejected, 1, 'one "rejected" history row');
  assert.equal(s1.notes - s0.notes, 1, 'one status notification');
});

test('simultaneous "resolved" and "rejected" requests: only one outcome is applied', { skip: SKIP }, async () => {
  const c = await inProgressComplaint();
  await db.query('UPDATE users SET points = 100 WHERE user_id = ?', [c.citizen_id]);
  const s0 = await snapshot(c);
  const results = await parallel(PARALLEL, (i) => call('PATCH', `/complaints/${c.complaint_id}/status`, {
    token: tok.admin,
    body: i % 2 ? { status: 'resolved' } : { status: 'rejected', note: 'Race test: false report', invalid: true },
  }));
  const s1 = await snapshot(c);

  assert.equal(results.filter((r) => r.status === 200).length, 1, `exactly one request succeeds (got ${statuses(results)})`);
  assert.equal(s1.resolved + s1.rejected, 1, 'one final history row');
  assert.equal(s1.points - s0.points, s1.status === 'resolved' ? 10 : -15, `points match the single outcome (${s1.status})`);
});

test('a failure inside the transaction leaves status, history, points and notifications unchanged', { skip: SKIP }, async () => {
  const c = await inProgressComplaint();
  const link = `/complaints/${c.complaint_id}`;
  // Fail the LAST write of the transaction (the citizen's notification), after status, history and points
  const name = `race_test_fail_${c.complaint_id}`;
  triggers.push(name);
  await db.query(`CREATE TRIGGER \`${name}\` BEFORE INSERT ON notifications FOR EACH ROW
    BEGIN IF NEW.link = '${link}' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'race test: simulated failure'; END IF; END`);
  const s0 = await snapshot(c);

  const failed = await call('PATCH', `/complaints/${c.complaint_id}/status`, { token: tok.admin, body: { status: 'resolved' } });
  assert.equal(failed.status, 500, JSON.stringify(failed.body));
  assert.deepEqual(await snapshot(c), s0, 'nothing was written');

  await db.query(`DROP TRIGGER \`${name}\``);
  const retry = await call('PATCH', `/complaints/${c.complaint_id}/status`, { token: tok.admin, body: { status: 'resolved' } });
  assert.equal(retry.status, 200, 'the same request succeeds once the failure is gone');
  const s1 = await snapshot(c);
  assert.equal(s1.points - s0.points, 10);
  assert.equal(s1.resolved, 1);
  assert.equal(s1.notes - s0.notes, 1);
});

// ------------------------------------------------------------------ moving a complaint to another department

const department = async (category) => (await call('GET', '/departments', { token: tok.admin })).body.items.find((d) => d.category === category);

/** A new water complaint assigned to the first water employee; returns it with that employee's login. */
async function assignedComplaint() {
  const created = await call('POST', '/complaints', {
    token: tok.nour,
    body: { title: 'Race test water leak', description: 'A water pipe burst and the street is flooded since this morning.', area: 'Mazraa' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const c = created.body.complaint;
  const emp = (await call('GET', `/departments/${c.department_id}/employees`, { token: tok.admin })).body.items[0];
  assert.equal((await call('PATCH', `/complaints/${c.complaint_id}/assign`, { token: tok.admin, body: { employee_id: emp.employee_id } })).status, 200);
  const empToken = (await call('POST', '/auth/login', { body: { email: emp.email, password: 'Password123' } })).body.token;
  return { c, emp, empToken };
}

/** Department, assignee, status, history and citizen notifications of a complaint. */
async function moveSnapshot(c) {
  const row = await one('SELECT department_id, assigned_employee_id, status FROM complaints WHERE complaint_id = ?', [c.complaint_id]);
  const { moves } = await one("SELECT COUNT(*) AS moves FROM complaint_status_history WHERE complaint_id = ? AND note = '@department'", [c.complaint_id]);
  const { history } = await one('SELECT COUNT(*) AS history FROM complaint_status_history WHERE complaint_id = ?', [c.complaint_id]);
  const last = await one('SELECT status FROM complaint_status_history WHERE complaint_id = ? ORDER BY status_id DESC LIMIT 1', [c.complaint_id]);
  const { notes } = await one('SELECT COUNT(*) AS notes FROM notifications WHERE user_id = ? AND link = ?', [c.citizen_id, `/complaints/${c.complaint_id}`]);
  const { movedNotes } = await one("SELECT COUNT(*) AS movedNotes FROM notifications WHERE user_id = ? AND link = ? AND message LIKE '%was moved to%'",
    [c.citizen_id, `/complaints/${c.complaint_id}`]);
  return { ...row, moves: Number(moves), history: Number(history), lastStatus: last.status, notes: Number(notes), movedNotes: Number(movedNotes) };
}

test(`${PARALLEL} simultaneous moves to two departments: every move recorded and notified once, state consistent`, { skip: SKIP }, async () => {
  const { c } = await assignedComplaint();
  // (not the roads department: the API tests expect it to hold only road complaints)
  const [a, b] = [await department('electricity'), await department('waste')];
  const results = await parallel(PARALLEL, (i) => call('PATCH', `/complaints/${c.complaint_id}/assign`, {
    token: tok.admin, body: { department_id: (i % 2 ? a : b).department_id },
  }));
  const s = await moveSnapshot(c);

  assert.ok(results.every((r) => r.status === 200), `moves are applied one after the other (got ${statuses(results)})`);
  assert.ok([a.department_id, b.department_id].includes(s.department_id));
  assert.equal(s.assigned_employee_id, null);
  assert.equal(s.status, 'under_review', 'never "assigned" with nobody assigned');
  assert.ok(s.moves >= 1 && s.moves <= PARALLEL, `${s.moves} moves recorded`);
  assert.equal(s.movedNotes, s.moves, 'one citizen notification per recorded move');
  assert.equal(s.lastStatus, s.status, 'history ends with the current status');
});

test('a move and the assignee starting work at the same time: one consistent order, no lost update', { skip: SKIP }, async () => {
  const target = await department('electricity');
  const seen = new Set();
  for (let round = 0; round < 6; round++) {
    const { c, empToken } = await assignedComplaint();
    const [move, work] = await Promise.all([
      call('PATCH', `/complaints/${c.complaint_id}/assign`, { token: tok.admin, body: { department_id: target.department_id } }),
      call('PATCH', `/complaints/${c.complaint_id}/status`, { token: empToken, body: { status: 'in_progress' } }),
    ]);
    const s = await moveSnapshot(c);
    assert.equal(move.status, 200, JSON.stringify(move.body));
    assert.equal(s.department_id, target.department_id);
    assert.equal(s.assigned_employee_id, null);
    assert.equal(s.moves, 1);
    assert.equal(s.lastStatus, s.status, 'history ends with the current status');
    // either order ends "under review" in the new department with nobody assigned
    assert.equal(s.status, 'under_review');
    if (work.status === 200) {
      // the employee started first: their change is kept in the history (not lost), then the move resets the status
      seen.add('work first');
      const rows = (await db.query('SELECT status, note FROM complaint_status_history WHERE complaint_id = ? ORDER BY status_id', [c.complaint_id]))[0];
      assert.deepEqual(rows.slice(-2).map((h) => [h.status, h.note]), [['in_progress', null], ['under_review', '@department']]);
    } else {
      // the move came first: the former assignee no longer has access to it
      seen.add('move first');
      assert.equal(work.status, 404, JSON.stringify(work.body));
    }
  }
  assert.ok(seen.size >= 1, [...seen].join(', '));
});

test(`${PARALLEL} simultaneous unassigned moves of a complaint in progress: back to review once, consistent`, { skip: SKIP }, async () => {
  const { c, empToken } = await assignedComplaint();
  assert.equal((await call('PATCH', `/complaints/${c.complaint_id}/status`, { token: empToken, body: { status: 'in_progress' } })).status, 200);
  const [a, b] = [await department('electricity'), await department('waste')];
  const results = await parallel(PARALLEL, (i) => call('PATCH', `/complaints/${c.complaint_id}/assign`, {
    token: tok.admin, body: { department_id: (i % 2 ? a : b).department_id },
  }));
  const s = await moveSnapshot(c);
  assert.ok(results.every((r) => r.status === 200), `got ${statuses(results)}`);
  assert.deepEqual([s.assigned_employee_id, s.status, s.lastStatus], [null, 'under_review', 'under_review']);
  assert.equal(Number((await one(
    "SELECT COUNT(*) AS n FROM complaint_status_history WHERE complaint_id = ? AND status = 'under_review' AND note = '@department'", [c.complaint_id],
  )).n), s.moves, 'every recorded move is "under review" (the reset happens on the first one)');
  assert.equal(s.movedNotes, s.moves, 'one citizen notification per recorded move');
});

for (const start of ['assigned', 'in_progress']) test(`a failure inside the move transaction (from "${start}") leaves department, assignee, status, history and notifications unchanged`, { skip: SKIP }, async () => {
  const { c, empToken } = await assignedComplaint();
  if (start === 'in_progress') {
    assert.equal((await call('PATCH', `/complaints/${c.complaint_id}/status`, { token: empToken, body: { status: 'in_progress' } })).status, 200);
  }
  const target = await department('electricity');
  const link = `/complaints/${c.complaint_id}`;
  // fail the citizen's "moved" notification, the last write after the update and the history entry
  const name = `race_test_move_fail_${c.complaint_id}`;
  triggers.push(name);
  await db.query(`CREATE TRIGGER \`${name}\` BEFORE INSERT ON notifications FOR EACH ROW
    BEGIN IF NEW.link = '${link}' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'race test: simulated failure'; END IF; END`);
  const s0 = await moveSnapshot(c);

  const failed = await call('PATCH', `/complaints/${c.complaint_id}/assign`, { token: tok.admin, body: { department_id: target.department_id } });
  assert.equal(failed.status, 500, JSON.stringify(failed.body));
  assert.deepEqual(await moveSnapshot(c), s0, 'nothing was written');

  await db.query(`DROP TRIGGER \`${name}\``);
  const retry = await call('PATCH', `/complaints/${c.complaint_id}/assign`, { token: tok.admin, body: { department_id: target.department_id } });
  assert.equal(retry.status, 200);
  const s1 = await moveSnapshot(c);
  assert.deepEqual([s1.department_id, s1.assigned_employee_id, s1.status, s1.moves, s1.movedNotes], [target.department_id, null, 'under_review', 1, 1]);
});
