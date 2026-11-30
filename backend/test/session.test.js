/**
 * Token checks in the authenticate middleware (no database or running stack needed).
 *   node --test test/session.test.js
 *
 * The user lookup is replaced by an in-memory user, so tokens can be signed here with a test secret,
 * including forms a real client can't produce (no token_version, wrong version).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

process.env.JWT_SECRET = 'session-test-only-0123456789abcdefghijklmnopqrstuvwxyz';
const jwt = require('jsonwebtoken');

// In-memory stand-in for the database used by the middleware
let dbUser = null;
const dbPath = require.resolve(path.join(__dirname, '../src/config/db'));
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: { query: async () => (dbUser ? [dbUser] : []) },
};
const { authenticate, signToken } = require('../src/middleware/auth');

const sign = (claims) => jwt.sign(claims, process.env.JWT_SECRET, { expiresIn: '1h' });
/** Runs authenticate; resolves to { status } (error) or { user } (accepted). */
const check = (token) => new Promise((resolve) => {
  const req = { headers: { authorization: `Bearer ${token}` } };
  authenticate(req, {}, (err) => resolve(err ? { status: err.status, message: err.message } : { user: req.user }));
});
const user = (extra = {}) => ({ user_id: 7, role: 'citizen', is_active: 1, token_version: 3, ...extra });

test('a token with the current token_version is accepted', async () => {
  dbUser = user();
  const r = await check(sign({ sub: 7, role: 'citizen', tv: 3 }));
  assert.equal(r.user?.user_id, 7);
});

test('a token from before a password change (older token_version) is rejected', async () => {
  dbUser = user({ token_version: 4 });
  const r = await check(sign({ sub: 7, role: 'citizen', tv: 3 }));
  assert.equal(r.status, 401);
  assert.match(r.message, /log in again/);
});

test('a token without token_version (issued before this change) is rejected', async () => {
  dbUser = user({ token_version: 0 });
  assert.equal((await check(sign({ sub: 7, role: 'citizen' }))).status, 401);
  assert.equal((await check(sign({ sub: 7, role: 'citizen', tv: '0' }))).status, 401, 'version must be a number');
});

test('a disabled user is rejected even with a current token', async () => {
  dbUser = user({ is_active: 0 });
  assert.equal((await check(sign({ sub: 7, role: 'citizen', tv: 3 }))).status, 401);
});

test('signToken embeds the user\'s token_version (0 for new accounts)', () => {
  assert.equal(jwt.decode(signToken(user({ token_version: 5 }))).tv, 5);
  assert.equal(jwt.decode(signToken({ user_id: 1, role: 'citizen' })).tv, 0);
});

test('existing protections still apply: bad signature and missing token', async () => {
  dbUser = user();
  const forged = jwt.sign({ sub: 7, role: 'admin', tv: 3 }, 'some-other-secret-0123456789abcdefghijklmnop');
  assert.equal((await check(forged)).status, 401);
  const r = await new Promise((resolve) => authenticate({ headers: {} }, {}, (err) => resolve(err)));
  assert.equal(r.status, 401);
});
