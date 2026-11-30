/**
 * Client IP detection behind nginx and per-visitor rate limits (no database or running stack needed).
 *   node --test test/proxy.test.js
 *
 * The real app is started on 127.0.0.1, so each request reaches it from a private address, exactly
 * like nginx inside Docker; the X-Forwarded-For header plays the part nginx gives it. Every request
 * is rejected by input validation, which runs after the rate limiter, so no database is touched.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { trustProxy, isPrivateAddress } = require('../src/config/proxy');
const app = require('../src/app');
const { pool } = require('../src/config/db');

let server;
let base;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

/** POST from the "nginx" hop; `xff` is the X-Forwarded-For header (omit for none). */
async function send(path, body, xff) {
  const headers = { 'Content-Type': 'application/json' };
  if (xff) headers['X-Forwarded-For'] = xff;
  const res = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  await res.arrayBuffer();
  return res.status;
}

// The three limiters, with their real limits (unchanged by these tests)
const LIMITERS = [
  { name: 'login (failed attempts)', path: '/auth/login', body: {}, limit: 20 },
  { name: 'forgot-password', path: '/auth/forgot-password', body: {}, limit: 5 },
  { name: 'chatbot', path: '/chat', body: {}, limit: 40 },
];

// ------------------------------------------------------------------ trust rules

test('trust rules: only the nearest hop, and only from a private address', () => {
  for (const addr of ['172.18.0.5', '::ffff:172.18.0.5', '10.1.2.3', '192.168.65.1', '127.0.0.1', '::1', 'fd00::5']) {
    assert.equal(trustProxy(addr, 0), true, `nearest hop ${addr} should be trusted`);
  }
  for (const addr of ['203.0.113.9', '::ffff:8.8.8.8', '2001:db8::1', '172.32.0.1', 'not-an-ip', '']) {
    assert.equal(trustProxy(addr, 0), false, `public/invalid ${addr} must not be trusted`);
  }
  // a second hop is never trusted, even if private: a client can't add proxies of its own
  assert.equal(trustProxy('172.18.0.5', 1), false);
  assert.equal(trustProxy('10.0.0.1', 2), false);
  assert.equal(isPrivateAddress('172.15.255.255'), false);
  assert.equal(isPrivateAddress('172.31.255.255'), true);
});

test('the app uses these trust rules (never "trust everything")', () => {
  assert.equal(app.get('trust proxy fn'), trustProxy);
  assert.notEqual(app.get('trust proxy'), true);
});

// ------------------------------------------------------------------ real limiters

for (const [n, l] of LIMITERS.entries()) {
  test(`${l.name}: each visitor has an independent limit (${l.limit})`, async () => {
    const a = `198.51.100.${10 + n}`;
    const b = `198.51.100.${20 + n}`;
    for (let i = 0; i < l.limit; i++) assert.notEqual(await send(l.path, l.body, a), 429, `visitor A request ${i + 1}`);
    assert.equal(await send(l.path, l.body, a), 429, 'visitor A is limited after the limit');
    assert.notEqual(await send(l.path, l.body, b), 429, 'visitor B is not affected by visitor A');
  });

  test(`${l.name}: spoofed X-Forwarded-For entries cannot bypass the limit`, async () => {
    const real = `198.51.100.${30 + n}`;
    for (let i = 0; i < l.limit; i++) {
      // a different fake "original client" every time, in front of the real address added by nginx
      assert.notEqual(await send(l.path, l.body, `203.0.113.${i + 1}, 10.9.9.${i + 1}, ${real}`), 429);
    }
    assert.equal(await send(l.path, l.body, `192.0.2.250, ${real}`), 429, 'still limited with yet another spoofed value');
    assert.equal(await send(l.path, l.body, real), 429, 'and without any spoofed value');
  });
}

test('without X-Forwarded-For the direct peer address is used (no shared "unknown" bucket)', async () => {
  // all requests from 127.0.0.1 with no header share one bucket, separate from the visitors above
  assert.notEqual(await send('/auth/forgot-password', {}), 429);
});
