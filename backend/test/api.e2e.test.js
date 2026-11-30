/**
 * End-to-end API tests. Requires the stack running (API, ml-service) with the demo data
 * (NODE_ENV=development and SEED_DEMO=true in .env): the tests log in as the demo accounts.
 *   API_URL=http://localhost:3000 npm test     (through the website, which forwards /api)
 *   API_URL=http://localhost:5000 npm test     (backend directly, needs docker-compose.dev.yml)
 */
const { test, before } = require('node:test');
const assert = require('node:assert/strict');

const API = (process.env.API_URL || 'http://localhost:3000') + '/api';
const PW = 'Password123';
const tok = {};

async function call(method, path, { token, body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(API + path, { method, headers, body: payload });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}

const login = async (email) => (await call('POST', '/auth/login', { body: { email, password: PW } })).body.token;

before(async () => {
  tok.admin = await login('admin@aismp.lb');
  tok.roads = await login('roads@aismp.lb');
  tok.elec = await login('electricity@aismp.lb');
  tok.nour = await login('nour@example.com');
  tok.rami = await login('rami@example.com');
  for (const [k, v] of Object.entries(tok)) assert.ok(v, `login failed for ${k}`);
  // demo accounts can be switched to another language from the app; the tests expect the seeded ones
  for (const k of ['nour', 'rami']) await call('PATCH', '/auth/me', { token: tok[k], body: { language: 'en' } });
});

// ------------------------------------------------------------------ auth
// registration is multipart: every field + a copy of the national ID
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
function regForm(fields, { withId = true } = {}) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  if (withId) f.append('national_id', new Blob([PNG], { type: 'image/png' }), 'id.png');
  return f;
}
const person = (email, extra = {}) => ({
  first_name: 'Test', last_name: 'User', email, phone: '03 123 456', password: 'abc12345', password_confirm: 'abc12345', ...extra,
});

test('register validates input and creates a citizen', async () => {
  const bad = await call('POST', '/auth/register', { form: regForm({ first_name: 'X', email: 'nope', password: '123' }, { withId: false }) });
  assert.equal(bad.status, 400);
  const fields = bad.body.details.map((d) => d.field);
  for (const f of ['first_name', 'last_name', 'email', 'phone', 'password', 'national_id']) assert.ok(fields.includes(f), `${f} required`);

  const email = `test${Date.now()}@example.com`;
  const mismatch = await call('POST', '/auth/register', { form: regForm(person(email, { password_confirm: 'abc99999' })) });
  assert.equal(mismatch.status, 400);
  assert.ok(mismatch.body.details.some((d) => d.field === 'password_confirm'));
  const badPhone = await call('POST', '/auth/register', { form: regForm(person(email, { phone: '12' })) });
  assert.equal(badPhone.status, 400);
  const noId = await call('POST', '/auth/register', { form: regForm(person(email), { withId: false }) });
  assert.equal(noId.status, 400);

  const ok = await call('POST', '/auth/register', { form: regForm(person(email)) });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.user.role, 'citizen');
  assert.equal(ok.body.user.name, 'Test User');

  const dup = await call('POST', '/auth/register', { form: regForm(person(email)) });
  assert.equal(dup.status, 409);

  // only admins can open the ID copy
  const users = await call('GET', `/users?q=${encodeURIComponent(email)}`, { token: tok.admin });
  const id = users.body.items[0].user_id;
  assert.equal(users.body.items[0].has_national_id, 1);
  assert.equal((await call('GET', `/users/${id}/national-id`, { token: tok.admin })).status, 200);
  assert.equal((await call('GET', `/users/${id}/national-id`, { token: ok.body.token })).status, 403);
});

test('login rejects wrong password and bad tokens', async () => {
  const r = await call('POST', '/auth/login', { body: { email: 'admin@aismp.lb', password: 'wrong' } });
  assert.equal(r.status, 401);
  assert.equal((await call('GET', '/auth/me', { token: 'garbage' })).status, 401);
  assert.equal((await call('GET', '/complaints')).status, 401);
  const me = await call('GET', '/auth/me', { token: tok.roads });
  assert.equal(me.body.user.role, 'employee');
  assert.ok(me.body.user.department_id);
});

// ------------------------------------------------------------------ AI pipeline on submit
const created = {};

test('citizen submits complaints in English, Arabic and Arabizi; AI classifies + routes', async () => {
  const cases = [
    { key: 'en', title: 'Exposed wire near school', description: 'There is a fallen electricity wire sparking near the school gate, children pass here. Dangerous!', area: 'Ras Beirut', expect: 'electricity', lang: 'en' },
    { key: 'ar', title: 'تسرب مياه', description: 'في قسطل مكسور بالشارع والمياه عم تتسرب من يومين', area: 'Mousseitbeh', expect: 'water', lang: 'ar' },
    { key: 'arabizi', title: 'zbele kteer', description: 'el zbele sar elha iyem bel shere3 w el ri7a ktir 2awiye', area: 'Ras Beirut', expect: 'waste', lang: 'arabizi' },
    { key: 'noise', title: 'dajje', description: 'el jiran 3am y3emlo 7afle kel lele w el music ktiiir 3alye, ma fina nnem', area: 'Ras Beirut', expect: 'noise', lang: 'arabizi' },
    { key: 'lamp', title: 'Street lamp broken', description: 'The street lamp in front of our building has been broken for two weeks, it is very dark at night.', area: 'Mousseitbeh', expect: 'street_lighting', lang: 'en' },
  ];
  for (const c of cases) {
    const r = await call('POST', '/complaints', { token: tok.nour, body: { title: c.title, description: c.description, area: c.area } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.complaint.category, c.expect, `${c.key} category`);
    assert.equal(r.body.complaint.language, c.lang, `${c.key} language`);
    assert.ok(r.body.complaint.department_id, 'auto-routed to a department');
    assert.equal(r.body.complaint.status, 'submitted');
    created[c.key] = r.body.complaint;
  }
  // safety keywords + school should push the exposed wire to high/critical
  assert.ok(['critical', 'high'].includes(created.en.priority), `got ${created.en.priority}`);
});

test('complaint with evidence upload (multipart) and attachment download', async () => {
  const form = new FormData();
  form.append('title', 'Pothole');
  form.append('description', 'Huge pothole on the road in front of building 12');
  form.append('area', 'Ras Beirut');
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  form.append('evidence', new Blob([png], { type: 'image/png' }), 'photo.png');
  const r = await call('POST', '/complaints', { token: tok.nour, form });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.complaint.category, 'road_damage');
  created.road = r.body.complaint;

  const d = await call('GET', `/complaints/${created.road.complaint_id}`, { token: tok.nour });
  assert.equal(d.body.attachments.length, 1);
  const att = d.body.attachments[0];
  const file = await fetch(`${API}/complaints/${created.road.complaint_id}/attachments/${att.attachment_id}`, {
    headers: { Authorization: `Bearer ${tok.nour}` },
  });
  assert.equal(file.status, 200);
  // another citizen cannot download it
  const other = await fetch(`${API}/complaints/${created.road.complaint_id}/attachments/${att.attachment_id}`, {
    headers: { Authorization: `Bearer ${tok.rami}` },
  });
  assert.equal(other.status, 404);
});

test('rejects disallowed file types', async () => {
  const form = new FormData();
  form.append('title', 'Test');
  form.append('description', 'Some description text here');
  form.append('evidence', new Blob(['#!/bin/sh'], { type: 'application/x-sh' }), 'x.sh');
  const r = await call('POST', '/complaints', { token: tok.nour, form });
  assert.equal(r.status, 400);
});

// ------------------------------------------------------------------ access control
test('role-based visibility', async () => {
  const id = created.en.complaint_id;
  assert.equal((await call('GET', `/complaints/${id}`, { token: tok.rami })).status, 404, 'other citizen');
  assert.equal((await call('GET', `/complaints/${id}`, { token: tok.roads })).status, 404, 'other department');
  assert.equal((await call('GET', `/complaints/${id}`, { token: tok.elec })).status, 200, 'own department');
  assert.equal((await call('GET', `/complaints/${id}`, { token: tok.admin })).status, 200, 'admin');

  const list = await call('GET', '/complaints', { token: tok.nour });
  assert.ok(list.body.items.every((c) => c.citizen_name === 'Nour Citizen'));

  assert.equal((await call('POST', '/complaints', { token: tok.admin, body: { title: 'abc', description: 'abcdefghijk' } })).status, 403);
  assert.equal((await call('GET', '/users', { token: tok.roads })).status, 403);
  assert.equal((await call('PATCH', `/complaints/${id}/status`, { token: tok.nour, body: { status: 'resolved' } })).status, 403);
});

test('list filters, sorting and injection-safe search', async () => {
  const r = await call('GET', '/complaints?category=electricity&sort=priority&limit=5', { token: tok.admin });
  assert.equal(r.status, 200);
  assert.ok(r.body.items.every((c) => c.category === 'electricity'));
  const inj = await call('GET', `/complaints?q=${encodeURIComponent("' OR 1=1 --")}`, { token: tok.nour });
  assert.equal(inj.status, 200);
  assert.equal(inj.body.items.length, 0);
  assert.equal((await call('GET', '/complaints?priority=urgent', { token: tok.admin })).status, 400);
});

// ------------------------------------------------------------------ workflow
test('full workflow: review -> assign -> in progress -> resolved (+points, history, notifications)', async () => {
  const id = created.en.complaint_id;

  const skip = await call('PATCH', `/complaints/${id}/status`, { token: tok.elec, body: { status: 'resolved' } });
  assert.equal(skip.status, 400, 'cannot jump steps');

  assert.equal((await call('PATCH', `/complaints/${id}/status`, { token: tok.elec, body: { status: 'under_review' } })).status, 200);
  assert.equal((await call('PATCH', `/complaints/${id}/status`, { token: tok.admin, body: { status: 'assigned' } })).status, 400, 'admin must pick an employee');

  const emps = await call('GET', `/departments/${created.en.department_id}/employees`, { token: tok.admin });
  // the electricity account the rest of this test logs in as (other test runs may add employees)
  const employeeId = (emps.body.items.find((e) => e.email === 'electricity@aismp.lb') || emps.body.items[0]).employee_id;

  const wrongDept = await call('PATCH', `/complaints/${id}/assign`, { token: tok.admin, body: { employee_id: employeeId, department_id: 1 } });
  assert.equal(wrongDept.status, 400);

  const a = await call('PATCH', `/complaints/${id}/assign`, { token: tok.admin, body: { employee_id: employeeId } });
  assert.equal(a.status, 200);
  assert.equal(a.body.complaint.status, 'assigned');

  const mine = await call('GET', '/complaints?assigned_to_me=true', { token: tok.elec });
  assert.ok(mine.body.items.some((c) => c.complaint_id === id));

  assert.equal((await call('PATCH', `/complaints/${id}/status`, { token: tok.elec, body: { status: 'in_progress' } })).status, 200);

  const before = (await call('GET', '/auth/me', { token: tok.nour })).body.user.points;
  const done = await call('PATCH', `/complaints/${id}/status`, { token: tok.elec, body: { status: 'resolved', note: 'Wire repaired' } });
  assert.equal(done.status, 200);
  assert.ok(done.body.complaint.resolved_at);
  const after = (await call('GET', '/auth/me', { token: tok.nour })).body.user.points;
  assert.equal(after - before, 10);

  const detail = await call('GET', `/complaints/${id}`, { token: tok.nour });
  assert.deepEqual(detail.body.history.map((h) => h.status), ['submitted', 'under_review', 'assigned', 'in_progress', 'resolved']);

  const n = await call('GET', '/notifications', { token: tok.nour });
  assert.ok(n.body.unread > 0);
  assert.ok(n.body.items.some((x) => x.message.includes('earned 10 points')));
  assert.equal((await call('PATCH', '/notifications/read-all', { token: tok.nour })).status, 200);
  assert.equal((await call('GET', '/notifications', { token: tok.nour })).body.unread, 0);
});

test('Beirut only: area required from the list, map location must be inside Beirut', async () => {
  const base = { title: 'Pothole', description: 'Deep pothole in the middle of the road near the school.' };
  const noArea = await call('POST', '/complaints', { token: tok.nour, body: base });
  assert.equal(noArea.status, 400, 'area is required');
  const badArea = await call('POST', '/complaints', { token: tok.nour, body: { ...base, area: 'Jounieh' } });
  assert.equal(badArea.status, 400, 'area must be a Beirut district');
  const outside = await call('POST', '/complaints', {
    token: tok.nour, body: { ...base, area: 'Achrafieh', latitude: 33.9806, longitude: 35.6178 }, // Jounieh
  });
  assert.equal(outside.status, 400, 'location outside Beirut is refused');
  const inside = await call('POST', '/complaints', {
    token: tok.nour, body: { ...base, area: 'Ras Beirut', latitude: 33.8960, longitude: 35.4823 }, // Hamra
  });
  assert.equal(inside.status, 201, JSON.stringify(inside.body));
});

test('rejection requires a note', async () => {
  const id = created.arabizi.complaint_id;
  const waste = await login('waste@aismp.lb');
  assert.equal((await call('PATCH', `/complaints/${id}/status`, { token: waste, body: { status: 'rejected' } })).status, 400);
  const before = (await call('GET', '/auth/me', { token: tok.nour })).body.user.points;
  assert.equal((await call('PATCH', `/complaints/${id}/status`, { token: waste, body: { status: 'rejected', note: 'Duplicate of #8' } })).status, 200);
  const after = (await call('GET', '/auth/me', { token: tok.nour })).body.user.points;
  assert.equal(after, before, 'an ordinary rejection costs no points');
});

test('citizen has a level; a false/abusive report costs points (never below 0)', async () => {
  const me = (await call('GET', '/auth/me', { token: tok.nour })).body.user;
  assert.ok(['newcomer', 'active', 'trusted', 'guardian'].includes(me.level));
  assert.equal(typeof me.fast_track, 'boolean');

  const id = created.noise.complaint_id;
  const r = await call('PATCH', `/complaints/${id}/status`, {
    token: tok.admin, body: { status: 'rejected', note: 'Nothing found on site, repeated fake reports', invalid: true },
  });
  assert.equal(r.status, 200);
  const after = (await call('GET', '/auth/me', { token: tok.nour })).body.user.points;
  assert.equal(after, Math.max(me.points - 15, 0));
  const detail = await call('GET', `/complaints/${id}`, { token: tok.nour });
  assert.ok(detail.body.history.some((h) => h.note?.startsWith('@invalid:')));
});

test('staff can correct AI classification (feedback for retraining) and it re-routes', async () => {
  const id = created.ar.complaint_id;
  const r = await call('PATCH', `/complaints/${id}/classification`, { token: tok.admin, body: { category: 'road_damage', priority: 'critical' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.complaint.category_source, 'manual');
  assert.equal(r.body.complaint.priority_source, 'manual');
  assert.equal(r.body.complaint.department_id, 1);
});

// ------------------------------------------------------------------ requests
test('document request lifecycle', async () => {
  const c = await call('POST', '/requests', { token: tok.rami, body: { type: 'residence_certificate', details: 'Needed for bank' } });
  assert.equal(c.status, 201);
  const id = c.body.request.request_id;
  assert.equal((await call('GET', `/requests/${id}`, { token: tok.nour })).status, 404);
  assert.equal((await call('PATCH', `/requests/${id}/status`, { token: tok.roads, body: { status: 'ready' } })).status, 400);
  for (const s of ['under_review', 'approved', 'ready']) {
    const r = await call('PATCH', `/requests/${id}/status`, { token: tok.roads, body: { status: s } });
    assert.equal(r.status, 200, s);
  }
  const n = await call('GET', '/notifications', { token: tok.rami });
  assert.ok(n.body.items.some((x) => x.message.includes('ready for pickup')));
});

// ------------------------------------------------------------------ admin + dashboard
test('admin creates employee; dashboard and public stats', async () => {
  const email = `emp${Date.now()}@aismp.lb`;
  assert.equal((await call('POST', '/users', { token: tok.admin, body: { name: 'New Emp', email, password: 'abc12345', role: 'employee' } })).status, 400);
  const u = await call('POST', '/users', { token: tok.admin, body: { name: 'New Emp', email, password: 'abc12345', role: 'employee', department_id: 2 } });
  assert.equal(u.status, 201);
  assert.ok(u.body.user.employee_id);

  const dis = await call('PATCH', `/users/${u.body.user.user_id}`, { token: tok.admin, body: { is_active: false } });
  assert.equal(dis.status, 200);
  assert.equal((await call('POST', '/auth/login', { body: { email, password: 'abc12345' } })).status, 403);

  const s = await call('GET', '/dashboard/stats?days=30', { token: tok.admin });
  assert.equal(s.status, 200);
  assert.ok(s.body.totals.total >= 10);
  assert.ok(s.body.by_category.length >= 4);
  assert.ok(Array.isArray(s.body.hotspots));
  assert.ok(s.body.ai_overrides.manual_category >= 1);

  const es = await call('GET', '/dashboard/stats', { token: tok.roads });
  assert.ok(es.body.by_category.every((c) => c.key === 'road_damage'), 'employee sees only own department');

  const p = await call('GET', '/dashboard/public');
  assert.equal(p.status, 200);
  assert.ok(!JSON.stringify(p.body).includes('@'), 'public stats contain no emails');
});

// ------------------------------------------------------------------ languages (EN / AR / FR)
test('French complaint is classified and notifications follow each user\'s language', async () => {
  const email = `fr${Date.now()}@example.com`;
  const reg = await call('POST', '/auth/register', {
    form: regForm(person(email, { first_name: 'Claire', last_name: 'Test', language: 'fr' })),
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.user.language, 'fr');
  const fr = reg.body.token;

  const c = await call('POST', '/complaints', {
    token: fr,
    body: { title: 'Poubelles pleines', description: 'Les poubelles débordent devant mon immeuble depuis une semaine.', area: 'Achrafieh' },
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.complaint.language, 'fr');
  assert.equal(c.body.complaint.category, 'waste');

  const n = await call('GET', '/notifications', { token: fr });
  assert.ok(n.body.items[0].message.includes('a été reçue'), n.body.items[0].message);
  assert.ok(n.body.items[0].message.includes('déchets'));

  // switch to Arabic -> next notification arrives in Arabic
  const p = await call('PATCH', '/auth/me', { token: fr, body: { language: 'ar' } });
  assert.equal(p.status, 200);
  assert.equal(p.body.user.language, 'ar');
  const waste = await login('waste@aismp.lb');
  const s = await call('PATCH', `/complaints/${c.body.complaint.complaint_id}/status`, {
    token: waste, body: { status: 'under_review' },
  });
  assert.equal(s.status, 200);
  const n2 = await call('GET', '/notifications', { token: fr });
  assert.ok(n2.body.items[0].message.includes('قيد المراجعة'), n2.body.items[0].message);

  assert.equal((await call('PATCH', '/auth/me', { token: fr, body: { language: 'de' } })).status, 400);
});

test('an employee moving a complaint to "assigned" takes it on', async () => {
  const c = await call('POST', '/complaints', { token: tok.rami, body: { title: 'Water cut', description: 'No water in the building since yesterday morning', area: 'Mousseitbeh' } });
  assert.equal(c.status, 201);
  const id = c.body.complaint.complaint_id;
  const water = await login('water@aismp.lb');
  assert.equal((await call('PATCH', `/complaints/${id}/status`, { token: water, body: { status: 'under_review' } })).status, 200);
  const r = await call('PATCH', `/complaints/${id}/status`, { token: water, body: { status: 'assigned' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.complaint.assigned_employee_id);
  const d = await call('GET', `/complaints/${id}`, { token: water });
  assert.equal(d.body.complaint.assigned_employee_name, 'Hadi Saab');
  assert.ok(d.body.history.some((h) => h.note === '@assigned:Hadi Saab'));
});

// ------------------------------------------------------------------ chatbot
test('chatbot: small talk, status lookup with privacy, problem -> offer -> submit', async () => {
  const hi = await call('POST', '/chat', { body: { message: 'marhaba', lang: 'ar' } });
  assert.equal(hi.status, 200);
  assert.equal(hi.body.intent, 'greeting');
  assert.ok(hi.body.messages[0].includes('مساعد البلدية'));

  // visitors are asked to log in for personal data
  const anon = await call('POST', '/chat', { body: { message: 'where is my complaint', lang: 'en' } });
  assert.equal(anon.body.intent, 'complaint_status');
  assert.ok(anon.body.buttons.some((b) => b.to === '/login'));

  // a citizen gets their own complaints, never someone else's
  const mine = await call('POST', '/chat', { token: tok.nour, body: { message: 'shu sar bi shakwete', lang: 'en' } });
  assert.equal(mine.body.intent, 'complaint_status');
  assert.ok(mine.body.items.length > 0);
  const otherId = created.road.complaint_id;          // belongs to Nour
  const spy = await call('POST', '/chat', { token: tok.rami, body: { message: `status of complaint #${otherId}`, lang: 'fr' } });
  assert.ok(spy.body.messages[0].includes(`n°${otherId}`) && spy.body.messages[0].includes('pas trouvé'), spy.body.messages[0]);

  // describing a problem -> classified offer, then confirmed submission
  const text = 'el kahraba ma2tou3a men 3 iyem bel 7ay w fi shrit 3al ard';
  const offer = await call('POST', '/chat', { token: tok.rami, body: { message: text, lang: 'en' } });
  assert.equal(offer.body.intent, 'report_problem');
  assert.equal(offer.body.offer.category, 'electricity');
  assert.ok(offer.body.buttons.some((b) => b.action === 'submit_complaint'));
  // Beirut only: without an area the bot first asks which area, then the chosen area is sent back
  const ask = await call('POST', '/chat', { token: tok.rami, body: { action: 'submit_complaint', text, lang: 'en' } });
  assert.equal(ask.body.intent, 'ask_area');
  assert.ok(ask.body.buttons.some((b) => b.area === 'Achrafieh'));
  const sub = await call('POST', '/chat', { token: tok.rami, body: { action: 'submit_complaint', text, area: 'Achrafieh', lang: 'en' } });
  assert.equal(sub.status, 201);
  const d = await call('GET', `/complaints/${sub.body.complaint_id}`, { token: tok.rami });
  assert.equal(d.body.complaint.category, 'electricity');
  assert.equal(d.body.complaint.language, 'arabizi');

  // staff and visitors cannot submit through the chat
  assert.equal((await call('POST', '/chat', { token: tok.admin, body: { action: 'submit_complaint', text } })).status, 200);
  const anonSubmit = await call('POST', '/chat', { body: { action: 'submit_complaint', text } });
  assert.ok(anonSubmit.body.buttons.some((b) => b.to === '/login'));

  // nonsense is not turned into a complaint
  const junk = await call('POST', '/chat', { body: { message: 'banana airplane', lang: 'en' } });
  assert.equal(junk.body.intent, 'unknown');
  assert.equal((await call('POST', '/chat', { body: { message: '' } })).status, 400);
});

// Town names that are also everyday words ("tyre", "chouf" = look, "aley" = on me) must not refuse a
// Beirut complaint; real places outside Beirut are still refused. (Details: test/beirut.test.js)
test('chatbot: Beirut complaints are not refused because of everyday words; outside places still are', async () => {
  const OUTSIDE_RE = /only handles problems inside Beirut/;
  const say = async (message) => {
    const r = await call('POST', '/chat', { token: tok.rami, body: { message, lang: 'en' } });
    assert.equal(r.status, 200, message);
    return r.body;
  };
  for (const message of [
    'My car tyre was destroyed in Achrafieh',
    'chouf el zbele b ashrafiye',
    'aley el may bel hamra',
    'the sidewalk in Gemmayzeh is broken and dangerous',
    'the streetlight is out in Mar Mikhael',
    'garbage is piling up near Verdun street',
    'the water is cut in Badaro since yesterday',
    'big pothole in Tariq el Jdideh',
  ]) {
    const r = await say(message);
    assert.notEqual(r.intent, 'outside_beirut', message);
    assert.ok(!r.messages.some((m) => OUTSIDE_RE.test(m)), `refused as outside Beirut: ${message}`);
  }
  const jounieh = await say('pothole in Jounieh');
  assert.ok(jounieh.messages.some((m) => OUTSIDE_RE.test(m)), 'Jounieh is still outside Beirut');
});

// ------------------------------------------------------------------ meaningless text, small talk, review routing
const fileComplaint = (token, text, extra = {}) => call('POST', '/complaints', {
  token, body: { title: text.slice(0, 200), description: text, area: 'Achrafieh', ...extra },
});

test('complaints: meaningless text and small talk are refused with a clear message, nothing is saved', async () => {
  const count = async () => (await call('GET', '/complaints', { token: tok.rami })).body.total;
  const before = await count();
  for (const text of [
    'asdkjh qwe zxcmn', 'aaaaaaaaaaaa', '12345 67890', 'test test test test', 'qwertyuiop asdfghjkl', 'fjdksla fjdksla',
    'hhhhhhh jjjjjj', 'lorem ipsum dolor sit amet', 'blah blah blah blah',
    'I love Beirut', 'hello how are you', 'good morning everyone', 'thank you very much', 'what a beautiful day today', 'who are you',
  ]) {
    const r = await fileComplaint(tok.rami, text);
    assert.equal(r.status, 400, `should be refused: ${text}`);
    assert.equal(r.body.error, 'Validation failed');
    const d = r.body.details?.[0];
    assert.equal(d?.field, 'description', text);
    assert.match(d.message, /describe the problem in words|does not look like a problem report/, text);
  }
  assert.equal(await count(), before, 'no complaint was created');

  // the message is in the citizen's language
  const layla = (await call('POST', '/auth/login', { body: { email: 'layla@example.com', password: 'Password123' } })).body.token;
  const ar = await fileComplaint(layla, 'aaaaaaaaaaaa');
  assert.equal(ar.status, 400);
  assert.match(ar.body.details[0].message, /اكتب المشكلة/);

  // the chatbot refuses the same texts instead of filing them
  const chat = await call('POST', '/chat', { token: tok.rami, body: { action: 'submit_complaint', text: 'thank you very much', area: 'Achrafieh', lang: 'en' } });
  assert.equal(chat.status, 200);
  assert.equal(chat.body.intent, 'not_a_complaint');
  assert.match(chat.body.messages[0], /does not look like a problem report/);
});

test('complaints: real complaints in every category are accepted and routed (en / ar / arabizi)', async () => {
  for (const [text, category] of [
    ['Big pothole on the main road near the school', 'road_damage'],
    ['fi jora kbire bel tari2 2eddem el madrase', 'road_damage'],
    ['The street light in front of my house has been off for a week', 'street_lighting'],
    ['الكهربا مقطوعة من مبارح بكل البناية', 'electricity'],
    ['Water pipe burst and it is flooding the street', 'water'],
    ['الزبالة مكدسة من اسبوع وما حدا شالها', 'waste'],
    ['Loud music every night from the pub until 3am', 'noise'],
    ['Someone is building an extra floor without a permit', 'illegal_construction'],
    ['Cars parked on the sidewalk blocking wheelchairs', 'parking'],
    ['Stray dogs attacking children near the park', 'stray_animals'],
    ['The public garden benches are broken', 'public_spaces'],
  ]) {
    const r = await fileComplaint(tok.rami, text);
    assert.equal(r.status, 201, `${text}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.complaint.category, category, text);
  }
});

test('complaints: gas and unsure complaints are accepted and sent to General Services for review', async () => {
  for (const text of [
    'Gas leak smell in the building', 'There is a strong smell of gas in our street',
    'ريحة غاز قوية بالبناية', 'fi ri7et ghaz 2awiye bel binaye', "Fuite de gaz dans l'immeuble",
  ]) {
    const r = await fileComplaint(tok.rami, text);
    assert.equal(r.status, 201, text);
    const c = r.body.complaint;
    assert.equal(c.category, 'other', `${text}: not routed to an unrelated team`);
    assert.ok(['high', 'critical'].includes(c.priority), `${text}: a gas leak is urgent (got ${c.priority})`);
    assert.equal(r.body.ai.classification.review_reason, 'gas');
    const d = await call('GET', `/complaints/${c.complaint_id}`, { token: tok.rami });
    assert.equal(d.body.complaint.department_category, 'other', 'General Services');
  }
  // real complaints the model is unsure about (held-out examples it misclassifies): accepted, a person decides
  for (const text of ['sakkaro el darj el 3am w 3emlouh parking ilon, mamnou3', 'fi jerdhen? la2 sraser bel binaye kella, baddna rash']) {
    const r = await fileComplaint(tok.rami, text);
    assert.equal(r.status, 201, `${text} must not be refused`);
    assert.equal(r.body.complaint.category, 'other', text);
    assert.equal(r.body.complaint.category_source, 'ai');
  }
});

// ------------------------------------------------------------------ moving a complaint to another department
test('reassignment: moving an assigned complaint to another department clears the assignee, records it and tells the citizen', async () => {
  const depts = (await call('GET', '/departments', { token: tok.admin })).body.items;
  const deptOf = (category) => depts.find((d) => d.category === category);
  const firstEmployee = async (deptId) => (await call('GET', `/departments/${deptId}/employees`, { token: tok.admin })).body.items[0];
  const roadsEmp = await firstEmployee(deptOf('road_damage').department_id);
  const water = deptOf('water');
  const waterEmp = await firstEmployee(water.department_id);
  assert.ok(roadsEmp && waterEmp, 'demo data has roads and water staff');

  // 1. a road complaint, assigned to the roads employee
  const created = await fileComplaint(tok.nour, 'Big pothole on the main road near the school, cars keep hitting it');
  assert.equal(created.status, 201);
  const id = created.body.complaint.complaint_id;
  const a = await call('PATCH', `/complaints/${id}/assign`, { token: tok.admin, body: { employee_id: roadsEmp.employee_id } });
  assert.equal(a.body.complaint.status, 'assigned');
  assert.equal(a.body.complaint.assigned_employee_id, roadsEmp.employee_id);
  assert.equal((await call('GET', `/complaints/${id}`, { token: tok.roads })).status, 200, 'the assignee sees it');
  const notesBefore = (await call('GET', '/notifications', { token: tok.nour })).body.items.filter((n) => n.link === `/complaints/${id}`).length;

  // 2. the admin moves it to the water department without choosing an employee
  const moved = await call('PATCH', `/complaints/${id}/assign`, { token: tok.admin, body: { department_id: water.department_id } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.complaint.department_id, water.department_id);
  assert.equal(moved.body.complaint.assigned_employee_id, null, 'old assignee cleared');
  assert.equal(moved.body.complaint.status, 'under_review', 'back to review: nobody is assigned any more');

  // 3. history and the citizen's notification
  const d = await call('GET', `/complaints/${id}`, { token: tok.nour });
  const last = d.body.history.at(-1);
  assert.deepEqual([last.status, last.note], ['under_review', '@department']);
  assert.equal(d.body.complaint.department_category, 'water');
  const notes = (await call('GET', '/notifications', { token: tok.nour })).body.items.filter((n) => n.link === `/complaints/${id}`);
  assert.equal(notes.length - notesBefore, 1, 'exactly one notification for the move');
  assert.match(notes[0].message, new RegExp(`#${id} was moved to the Water & Sewage team.*under review`));

  // 4. the old assignee (other department) no longer sees it; the new department does and can take it
  assert.equal((await call('GET', `/complaints/${id}`, { token: tok.roads })).status, 404);
  const tokWater = await login('water@aismp.lb');
  const queue = await call('GET', '/complaints?status=under_review&limit=100', { token: tokWater });
  assert.ok(queue.body.items.some((c) => c.complaint_id === id), 'in the new department\'s queue');
  const take = await call('PATCH', `/complaints/${id}/status`, { token: tokWater, body: { status: 'assigned' } });
  assert.equal(take.status, 200, JSON.stringify(take.body));
  assert.equal(take.body.complaint.assigned_employee_id, waterEmp.employee_id, 'self-assigned in the new department');
  // ... and the admin can also assign it to someone in the new department
  const again = await call('PATCH', `/complaints/${id}/assign`, { token: tok.admin, body: { employee_id: waterEmp.employee_id, note: 'Water team lead' } });
  assert.equal(again.status, 200);
  assert.equal(again.body.complaint.status, 'assigned');
});

test('reassignment: moving with an employee, an admin note, or after work started keeps the workflow consistent', async () => {
  const depts = (await call('GET', '/departments', { token: tok.admin })).body.items;
  const deptOf = (category) => depts.find((d) => d.category === category);
  const elecEmp = (await call('GET', `/departments/${deptOf('electricity').department_id}/employees`, { token: tok.admin })).body.items[0];

  // moving straight to an employee of another department: one @department and one @assigned entry
  const c1 = (await fileComplaint(tok.nour, 'Big pothole on the main road near the school, cars keep hitting it')).body.complaint;
  const m1 = await call('PATCH', `/complaints/${c1.complaint_id}/assign`, { token: tok.admin, body: { employee_id: elecEmp.employee_id } });
  assert.equal(m1.status, 200);
  assert.deepEqual([m1.body.complaint.status, m1.body.complaint.assigned_employee_id], ['assigned', elecEmp.employee_id]);
  const h1 = (await call('GET', `/complaints/${c1.complaint_id}`, { token: tok.nour })).body.history.slice(-2).map((h) => h.note);
  assert.deepEqual(h1, ['@department', `@assigned:${elecEmp.name}`]);

  // an admin note replaces the code (here on a complaint in progress, which also goes back to review)
  assert.equal((await call('PATCH', `/complaints/${c1.complaint_id}/status`, { token: tok.elec, body: { status: 'in_progress' } })).status, 200);
  const m2 = await call('PATCH', `/complaints/${c1.complaint_id}/assign`, {
    token: tok.admin, body: { department_id: deptOf('road_damage').department_id, note: 'This is a road problem after all' },
  });
  assert.equal(m2.status, 200);
  assert.deepEqual([m2.body.complaint.status, m2.body.complaint.assigned_employee_id], ['under_review', null]);
  const h2 = (await call('GET', `/complaints/${c1.complaint_id}`, { token: tok.nour })).body.history.at(-1);
  assert.deepEqual([h2.status, h2.note], ['under_review', 'This is a road problem after all']);

  // same department, no employee: nothing changes, nothing is recorded
  const histLen = (await call('GET', `/complaints/${c1.complaint_id}`, { token: tok.nour })).body.history.length;
  assert.equal((await call('PATCH', `/complaints/${c1.complaint_id}/assign`, { token: tok.admin, body: { department_id: deptOf('road_damage').department_id } })).status, 200);
  assert.equal((await call('GET', `/complaints/${c1.complaint_id}`, { token: tok.nour })).body.history.length, histLen);

  // permissions unchanged: only admins move complaints; finished complaints can't be moved
  // (an ordinary rejection: no points change, so repeated test runs don't make the citizen a trusted reporter)
  assert.equal((await call('PATCH', `/complaints/${c1.complaint_id}/assign`, { token: tok.roads, body: { department_id: deptOf('water').department_id } })).status, 403);
  assert.equal((await call('PATCH', `/complaints/${c1.complaint_id}/status`, { token: tok.roads, body: { status: 'rejected', note: 'Test: duplicate' } })).status, 200);
  assert.equal((await call('PATCH', `/complaints/${c1.complaint_id}/assign`, { token: tok.admin, body: { department_id: deptOf('water').department_id } })).status, 400);
});

test('reassignment: an unassigned move of a complaint in progress sends it back to review in the new department', async () => {
  const depts = (await call('GET', '/departments', { token: tok.admin })).body.items;
  const deptOf = (category) => depts.find((d) => d.category === category);
  const firstEmployee = async (category) => (await call('GET', `/departments/${deptOf(category).department_id}/employees`, { token: tok.admin })).body.items[0];
  const [roadsEmp, waterEmp] = [await firstEmployee('road_damage'), await firstEmployee('water')];
  const water = deptOf('water');
  const tokWater = await login('water@aismp.lb');

  // assigned to the roads employee, who starts working on it
  const id = (await fileComplaint(tok.nour, 'Big pothole on the main road near the school, cars keep hitting it')).body.complaint.complaint_id;
  assert.equal((await call('PATCH', `/complaints/${id}/assign`, { token: tok.admin, body: { employee_id: roadsEmp.employee_id } })).status, 200);
  const started = await call('PATCH', `/complaints/${id}/status`, { token: tok.roads, body: { status: 'in_progress' } });
  assert.equal(started.body.complaint.status, 'in_progress');
  const notesBefore = (await call('GET', '/notifications', { token: tok.nour })).body.items.filter((n) => n.link === `/complaints/${id}`).length;

  // moved to water without choosing an employee
  const moved = await call('PATCH', `/complaints/${id}/assign`, { token: tok.admin, body: { department_id: water.department_id } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.deepEqual(
    [moved.body.complaint.department_id, moved.body.complaint.assigned_employee_id, moved.body.complaint.status],
    [water.department_id, null, 'under_review'],
  );
  const d = await call('GET', `/complaints/${id}`, { token: tok.nour });
  assert.deepEqual(d.body.history.slice(-2).map((h) => [h.status, h.note]), [['in_progress', null], ['under_review', '@department']]);
  const notes = (await call('GET', '/notifications', { token: tok.nour })).body.items.filter((n) => n.link === `/complaints/${id}`);
  assert.equal(notes.length - notesBefore, 1, 'one notification for the move');
  assert.match(notes[0].message, /moved to the Water & Sewage team.*under review/);

  // the former assignee loses access; the new department takes it and starts again through the normal workflow
  assert.equal((await call('GET', `/complaints/${id}`, { token: tok.roads })).status, 404);
  assert.equal((await call('PATCH', `/complaints/${id}/status`, { token: tok.roads, body: { status: 'resolved' } })).status, 404);
  const take = await call('PATCH', `/complaints/${id}/status`, { token: tokWater, body: { status: 'assigned' } });
  assert.deepEqual([take.status, take.body.complaint?.assigned_employee_id], [200, waterEmp.employee_id]);
  assert.equal((await call('PATCH', `/complaints/${id}/status`, { token: tokWater, body: { status: 'in_progress' } })).status, 200);

  // with an employee chosen in the new department, a complaint in progress is assigned as before (status kept)
  const withEmp = await call('PATCH', `/complaints/${id}/assign`, { token: tok.admin, body: { employee_id: roadsEmp.employee_id } });
  assert.deepEqual([withEmp.body.complaint.status, withEmp.body.complaint.assigned_employee_id], ['in_progress', roadsEmp.employee_id]);
  assert.equal((await call('PATCH', `/complaints/${id}/status`, { token: tok.roads, body: { status: 'rejected', note: 'Test: duplicate' } })).status, 200);
});

// ------------------------------------------------------------------ contact details + password reset
test('public contact details come from one place (website + chatbot)', async () => {
  const m = await call('GET', '/municipality');
  assert.equal(m.status, 200);
  assert.equal(m.body.phone, '01 987 979');
  assert.ok(m.body.map_url.startsWith('https://'));
  assert.equal(m.body._note, undefined, 'internal note is not exposed');
  const bot = await call('POST', '/chat', { body: { message: 'what are your opening hours', lang: 'en' } });
  assert.equal(bot.body.intent, 'human_contact');
  assert.ok(bot.body.messages[0].includes(m.body.phone));
  assert.ok(bot.body.buttons.some((b) => b.href === m.body.map_url));
  assert.ok(bot.body.buttons.some((b) => b.href === `tel:${m.body.phone_intl}`));
});

// The full flow needs the link: it runs against a development server without SMTP and with
// DEV_SHOW_RESET_LINK=true, which returns the link (dev_reset_link) instead of emailing it.
// Against any other server the link is (correctly) never returned and the rest of the test is skipped.
test('forgot password: one-time link, same answer for unknown emails', async (t) => {
  const email = `reset${Date.now()}@example.com`;
  assert.equal((await call('POST', '/auth/register', { form: regForm(person(email)) })).status, 201);

  const unknown = await call('POST', '/auth/forgot-password', { body: { email: `nobody${Date.now()}@example.com` } });
  const known = await call('POST', '/auth/forgot-password', { body: { email } });
  assert.equal(unknown.status, 200);
  assert.equal(known.body.message, unknown.body.message, 'no hint whether the account exists');
  assert.equal(unknown.body.dev_reset_link, undefined, 'never a link for an unknown email');
  if (!known.body.dev_reset_link) {
    t.skip('server does not return reset links (production, SMTP configured, or DEV_SHOW_RESET_LINK off)');
    return;
  }
  const token = new URL(known.body.dev_reset_link).searchParams.get('token');
  assert.match(token, /^[a-f0-9]{64}$/);

  const weak = await call('POST', '/auth/reset-password', { body: { token, password: 'short', password_confirm: 'short' } });
  assert.equal(weak.status, 400);
  const ok = await call('POST', '/auth/reset-password', { body: { token, password: 'Fresh12345', password_confirm: 'Fresh12345' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const again = await call('POST', '/auth/reset-password', { body: { token, password: 'Other12345', password_confirm: 'Other12345' } });
  assert.equal(again.status, 400, 'a link works only once');

  assert.equal((await call('POST', '/auth/login', { body: { email, password: 'abc12345' } })).status, 401);
  assert.equal((await call('POST', '/auth/login', { body: { email, password: 'Fresh12345' } })).status, 200);
});

// ------------------------------------------------------------------ sessions (token_version)

test('sessions: changing the password ends all other sessions; this device gets a new token', async () => {
  const email = `sess${Date.now()}@example.com`;
  const reg = await call('POST', '/auth/register', { form: regForm(person(email)) });
  assert.equal(reg.status, 201);
  const deviceA = reg.body.token;
  const deviceB = (await call('POST', '/auth/login', { body: { email, password: 'abc12345' } })).body.token;
  assert.equal((await call('GET', '/auth/me', { token: deviceB })).status, 200);

  const changed = await call('POST', '/auth/change-password', { token: deviceA, body: { current_password: 'abc12345', new_password: 'Newpass123' } });
  assert.equal(changed.status, 200);
  assert.ok(changed.body.token, 'a fresh token for the device that changed the password');

  assert.equal((await call('GET', '/auth/me', { token: deviceA })).status, 401, 'old token of this device rejected');
  assert.equal((await call('GET', '/auth/me', { token: deviceB })).status, 401, 'other device logged out');
  assert.equal((await call('GET', '/complaints', { token: deviceB })).status, 401, 'on every protected route');
  assert.equal((await call('GET', '/auth/me', { token: changed.body.token })).status, 200, 'new token works');

  assert.equal((await call('POST', '/auth/login', { body: { email, password: 'abc12345' } })).status, 401, 'old password refused');
  const fresh = await call('POST', '/auth/login', { body: { email, password: 'Newpass123' } });
  assert.equal(fresh.status, 200);
  assert.equal((await call('GET', '/auth/me', { token: fresh.body.token })).status, 200, 'new logins work normally');
});

test('sessions: a password reset ends existing sessions', async (t) => {
  const email = `sessreset${Date.now()}@example.com`;
  const reg = await call('POST', '/auth/register', { form: regForm(person(email)) });
  assert.equal(reg.status, 201);
  const forgot = await call('POST', '/auth/forgot-password', { body: { email } });
  if (!forgot.body.dev_reset_link) {
    t.skip('server does not return reset links (needs NODE_ENV=development and DEV_SHOW_RESET_LINK=true)');
    return;
  }
  const token = new URL(forgot.body.dev_reset_link).searchParams.get('token');
  assert.equal((await call('POST', '/auth/reset-password', { body: { token, password: 'Reset12345', password_confirm: 'Reset12345' } })).status, 200);

  assert.equal((await call('GET', '/auth/me', { token: reg.body.token })).status, 401, 'session from before the reset rejected');
  const fresh = await call('POST', '/auth/login', { body: { email, password: 'Reset12345' } });
  assert.equal(fresh.status, 200);
  assert.equal((await call('GET', '/auth/me', { token: fresh.body.token })).status, 200);
});

test('sessions: a disabled user is rejected, and old sessions stay dead after re-enabling', async () => {
  const email = `sessoff${Date.now()}@example.com`;
  const reg = await call('POST', '/auth/register', { form: regForm(person(email)) });
  assert.equal(reg.status, 201);
  const id = reg.body.user.user_id;

  assert.equal((await call('PATCH', `/users/${id}`, { token: tok.admin, body: { is_active: false } })).status, 200);
  assert.equal((await call('GET', '/auth/me', { token: reg.body.token })).status, 401, 'disabled: token rejected');
  assert.equal((await call('POST', '/auth/login', { body: { email, password: 'abc12345' } })).status, 403, 'disabled: cannot log in');

  assert.equal((await call('PATCH', `/users/${id}`, { token: tok.admin, body: { is_active: true } })).status, 200);
  assert.equal((await call('GET', '/auth/me', { token: reg.body.token })).status, 401, 're-enabled: old token still rejected');
  const fresh = await call('POST', '/auth/login', { body: { email, password: 'abc12345' } });
  assert.equal(fresh.status, 200, 're-enabled: can log in again');
  assert.equal((await call('GET', '/auth/me', { token: fresh.body.token })).status, 200);
});

// Through the website, nginx replaces X-Forwarded-For with the real connection address, so a visitor
// can't get a fresh rate-limit allowance by sending a different fake header with each request.
// (Per-visitor independence with different real IPs is covered by test/proxy.test.js.)
test('rate limits: spoofed X-Forwarded-For does not give a new allowance (through nginx)', async (t) => {
  const chat = async (fakeIp) => {
    // invalid message: rejected after the rate limiter, so it costs 1 of the 40/min and no AI work
    const res = await fetch(`${API}/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': fakeIp }, body: '{}',
    });
    await res.arrayBuffer();
    return { server: res.headers.get('server') || '', remaining: Number((res.headers.get('ratelimit') || '').match(/remaining=(\d+)/)?.[1]) };
  };
  const first = await chat('203.0.113.1');
  if (!/nginx/i.test(first.server)) {
    t.skip('API_URL points at the backend directly (dev ports): spoofing protection is nginx\'s job');
    return;
  }
  const second = await chat('203.0.113.2');
  assert.ok(Number.isInteger(first.remaining), 'rate limit headers present');
  assert.equal(second.remaining, first.remaining - 1, 'both requests counted against the same visitor');
});
