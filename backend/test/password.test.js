/**
 * Password hashing (no database or running stack needed).
 *   node --test test/password.test.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { hashPassword, verifyPassword, BCRYPT_COST } = require('../src/services/password');

// Hashes made by bcryptjs 2.4.3, the library every existing account was created with.
const LEGACY = [
  ['Password123', '$2a$12$uMqznNdJ45PF0lShmRcvG.hZwvwf3eIxHaVw5nwI5G9v/UfaMfY0K'],
  ['Zahlé-بيروت-Été-2026!', '$2a$12$hF7rm/jjseIld4u4m56Vs.CA5Tmo0eU8y9/IdS.8VQ2w7DwZSfQ0O'],
  ['a'.repeat(80) + 'Z9', '$2a$12$Ni5/koODj8n4k3J6ZfSRn.Ob5rBWh6/NEcUMg7YAAyrLh8q2jX1Wy'],
  ['cost10', '$2a$10$rUTY.xMIoXvJn30NMjGQveByJCNK.DZhm4ZsHoM5NworfdCROBxS2'],
];

test('new hashes use bcrypt at cost 12 and verify', async () => {
  const hash = await hashPassword('Correct-horse-9');
  assert.match(hash, new RegExp(`^\\$2[ab]\\$${BCRYPT_COST}\\$`));
  assert.equal(await verifyPassword('Correct-horse-9', hash), true);
  assert.equal(await verifyPassword('correct-horse-9', hash), false);
  assert.notEqual(await hashPassword('Correct-horse-9'), hash, 'salted: same password, different hash');
});

test('existing accounts (bcryptjs $2a$ hashes) still log in, wrong passwords still fail', async () => {
  for (const [password, hash] of LEGACY) {
    assert.equal(await verifyPassword(password, hash), true, `should accept ${hash.slice(0, 7)}…`);
    assert.equal(await verifyPassword('x' + password, hash), false);
  }
  assert.equal(await verifyPassword('', LEGACY[0][1]), false);
});

test('bcrypt only uses the first 72 bytes, exactly as bcryptjs did (unchanged behaviour)', async () => {
  const [long, hash] = LEGACY[2];   // 82 characters
  assert.equal(await verifyPassword(long.slice(0, 72), hash), true);
  assert.equal(await verifyPassword(long.slice(0, 71), hash), false);
});

test('a missing or malformed stored hash fails closed instead of throwing', async () => {
  for (const bad of [null, undefined, '', 'not-a-hash', '$2a$12$short', 42]) {
    assert.equal(await verifyPassword('Password123', bad), false);
  }
  assert.equal(await verifyPassword(undefined, LEGACY[0][1]), false);
});

test('hashing does not block the event loop', async () => {
  const delay = monitorEventLoopDelay({ resolution: 5 });
  delay.enable();
  // a login burst: hashes and verifications in parallel
  await Promise.all([
    hashPassword('Burst-test-1'), hashPassword('Burst-test-2'),
    verifyPassword(...LEGACY[0]), verifyPassword(...LEGACY[1]),
  ]);
  delay.disable();
  const maxMs = delay.max / 1e6;
  // pure-JS bcryptjs held the loop for ~400 ms here; native bcrypt stays at a few ms
  assert.ok(maxMs < 100, `event loop blocked for ${Math.round(maxMs)} ms`);
});
