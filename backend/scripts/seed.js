/**
 * Runs before the API starts (see Dockerfile). Safe to run repeatedly (skips existing rows).
 *
 * 1. Demo data, ONLY when SEED_DEMO=true and NODE_ENV is not production: demo staff and citizen
 *    accounts (password: Password123) and sample complaints. Ignored in production.
 * 2. First admin: if no active admin exists and ADMIN_EMAIL + ADMIN_PASSWORD are set, creates one.
 *    Never changes an existing account. The password is never logged.
 */
const { hashPassword } = require('../src/services/password');
const env = require('../src/config/env');
const { query, pool, waitForDb } = require('../src/config/db');

const PASSWORD = 'Password123';   // demo accounts only
const SEED_DEMO = process.env.SEED_DEMO === 'true';

const STAFF = [
  { name: 'Admin User', email: 'admin@aismp.lb', role: 'admin' },
  { name: 'Karim Haddad', email: 'roads@aismp.lb', role: 'employee', category: 'road_damage', job_title: 'Road Engineer' },
  { name: 'Maya Khoury', email: 'electricity@aismp.lb', role: 'employee', category: 'electricity', job_title: 'Electrician' },
  { name: 'Hadi Saab', email: 'water@aismp.lb', role: 'employee', category: 'water', job_title: 'Water Technician' },
  { name: 'Lina Fares', email: 'waste@aismp.lb', role: 'employee', category: 'waste', job_title: 'Sanitation Officer' },
  { name: 'Omar Nasser', email: 'services@aismp.lb', role: 'employee', category: 'other', job_title: 'Clerk' },
  { name: 'Sami Aoun', email: 'police@aismp.lb', role: 'employee', category: 'noise', job_title: 'Municipal Police Officer' },
  { name: 'Rana Khalil', email: 'lighting@aismp.lb', role: 'employee', category: 'street_lighting', job_title: 'Street Lighting Technician' },
  { name: 'Ziad Mansour', email: 'parking@aismp.lb', role: 'employee', category: 'parking', job_title: 'Traffic & Parking Officer' },
  { name: 'Dana Rizk', email: 'animals@aismp.lb', role: 'employee', category: 'stray_animals', job_title: 'Animal Control Officer' },
  { name: 'Tarek Saliba', email: 'parks@aismp.lb', role: 'employee', category: 'public_spaces', job_title: 'Parks Supervisor' },
  { name: 'Elie Karam', email: 'permits@aismp.lb', role: 'employee', category: 'illegal_construction', job_title: 'Building Inspector' },
];

const CITIZENS = [
  { name: 'Nour Citizen', email: 'nour@example.com', language: 'en' },
  { name: 'Rami Citizen', email: 'rami@example.com', language: 'en' },
  { name: 'Layla Citizen', email: 'layla@example.com', language: 'ar' },
  { name: 'Claire Citizen', email: 'claire@example.com', language: 'fr' },
];

// Sample complaints in English, French, Arabic and Arabizi
const COMPLAINTS = [
  ['Big pothole on main road', 'There is a deep pothole near the school entrance, cars are swerving to avoid it.', 'en', 'road_damage', 'high', 'Ras Beirut'],
  ['حفرة كبيرة في الطريق', 'في حفرة كبيرة قدام الجامع وعم تعمل حوادث للسيارات', 'ar', 'road_damage', 'high', 'Ras Beirut'],
  ['Street lights off', 'All street lights on our street have been off for a week, very dark at night.', 'en', 'street_lighting', 'medium', 'Achrafieh'],
  ['el kahraba maktou3a', 'el kahraba maktou3a men 3 iyem bel 7ay w fi shrit ma2tou3 3al ard', 'arabizi', 'electricity', 'critical', 'Achrafieh'],
  ['Water leak', 'A pipe burst on the sidewalk and water has been flowing for two days.', 'en', 'water', 'high', 'Mousseitbeh'],
  ['ما في مي', 'ما في مياه بالبناية من يومين', 'ar', 'water', 'medium', 'Mousseitbeh'],
  ['Garbage not collected', 'Garbage bins overflowing for 5 days, smells terrible and attracting rats.', 'en', 'waste', 'medium', 'Ras Beirut'],
  ['zbele bel shere3', 'el zbele mkaddase bel shere3 w ri7a ktir 2awiye', 'arabizi', 'waste', 'medium', 'Ras Beirut'],
  ['Noise from construction at night', 'Construction site works after midnight every day.', 'en', 'noise', 'low', 'Mousseitbeh'],
  ['Fuite d’eau dans la rue', 'Une conduite a éclaté devant l’immeuble, l’eau coule depuis hier.', 'fr', 'water', 'high', 'Achrafieh'],
  ['Lampadaires éteints', 'Les lampadaires de notre rue sont éteints depuis une semaine.', 'fr', 'street_lighting', 'medium', 'Achrafieh'],
  ['Nid-de-poule dangereux', 'Un énorme nid-de-poule près de l’école, les voitures font des écarts.', 'fr', 'road_damage', 'high', 'Mousseitbeh'],
  ['dajje kel lele', 'el jiran fo2na 3am y3emlo 7aflet kel lele lal sob7, ma 3am nnem', 'arabizi', 'noise', 'low', 'Ras Beirut'],
  ['bina bala rokhsa', 'jarna 3am yzid tabe2 bala permis w 3am yeshteghlo bel leil', 'arabizi', 'illegal_construction', 'medium', 'Mousseitbeh'],
  ['Stray dogs near school', 'A pack of stray dogs waits by the school gate every morning and chases the kids.', 'en', 'stray_animals', 'high', 'Achrafieh'],
  ['سيارة صافة عالرصيف', 'في سيارة صافة عالرصيف قدام البناية من أسبوع والناس عم تمشي بالطريق', 'ar', 'parking', 'low', 'Ras Beirut'],
];

/** Creates the account unless the email exists; an existing account is never changed. -> { id, role } */
async function upsertUser(u, hash) {
  const existing = await query('SELECT user_id, role FROM users WHERE email = ?', [u.email]);
  if (existing[0]) return { id: existing[0].user_id, role: existing[0].role };
  const r = await query('INSERT INTO users (name, email, password_hash, role, language) VALUES (?,?,?,?,?)', [
    u.name, u.email, hash, u.role || 'citizen', u.language || 'en',
  ]);
  return { id: r.insertId, role: u.role || 'citizen' };
}

/** Creates the first admin from ADMIN_EMAIL / ADMIN_PASSWORD when the database has no active admin. */
async function bootstrapAdmin() {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  const name = (process.env.ADMIN_NAME || 'Administrator').trim().slice(0, 120);

  const [{ n }] = await query("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND is_active = 1");
  if (Number(n) > 0) {
    if (email || password) console.log('[seed] an admin account already exists: ADMIN_EMAIL / ADMIN_PASSWORD are not used (you can remove them from .env)');
    return;
  }
  if (!email || !password) {
    console.warn('[seed] no admin account exists yet. Set ADMIN_EMAIL and ADMIN_PASSWORD in .env and restart the backend to create it.');
    return;
  }
  // same rules as citizen registration (routes/auth.js), and never the public demo password
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 190) throw new Error('ADMIN_EMAIL is not a valid email address');
  if (password.length < 8 || password.length > 100 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    throw new Error('ADMIN_PASSWORD must be 8-100 characters and contain a letter and a number');
  }
  if (password === PASSWORD) throw new Error('ADMIN_PASSWORD must not be the public demo password');

  const [existing] = await query('SELECT user_id FROM users WHERE email = ?', [email]);
  if (existing) {
    console.warn(`[seed] ADMIN_EMAIL ${email} already belongs to an account; it was NOT changed. Choose another email for the first admin.`);
    return;
  }
  await query("INSERT INTO users (name, email, password_hash, role, language) VALUES (?, ?, ?, 'admin', 'en')", [
    name.length >= 2 ? name : 'Administrator', email, await hashPassword(password),
  ]);
  console.log(`[seed] created the first admin account: ${email}`);
}

/** Demo accounts and sample complaints (SEED_DEMO=true, never in production). */
async function seedDemo() {
  const hash = await hashPassword(PASSWORD);

  for (const s of STAFF) {
    const user = await upsertUser(s, hash);
    if (s.role === 'employee') {
      // an existing account with this email that is not an employee (e.g. a real citizen) is left alone
      if (user.role !== 'employee') {
        console.warn(`[seed] ${s.email} already exists as a ${user.role} account; it was NOT made a demo employee`);
        continue;
      }
      const [dept] = await query('SELECT department_id FROM departments WHERE category = ?', [s.category]);
      if (!dept) {
        throw new Error(`No department for category "${s.category}". This database was created with an older schema: `
          + 'run the files in database/migrations/ (see README), e.g. 003_more_categories.sql.');
      }
      // INSERT IGNORE: an existing employee keeps their department and job title (employees.user_id is unique)
      await query('INSERT IGNORE INTO employees (user_id, department_id, job_title) VALUES (?,?,?)', [
        user.id, dept.department_id, s.job_title,
      ]);
    }
  }

  const citizenIds = [];
  for (const c of CITIZENS) citizenIds.push((await upsertUser(c, hash)).id);

  const [{ n }] = await query('SELECT COUNT(*) AS n FROM complaints');
  if (Number(n) === 0) {
    for (const [i, [title, desc, lang, cat, pri, area]] of COMPLAINTS.entries()) {
      const [dept] = await query('SELECT department_id FROM departments WHERE category = ?', [cat]);
      const citizen = citizenIds[i % citizenIds.length];
      const r = await query(
        `INSERT INTO complaints (citizen_id, title, description, language, category, category_confidence,
            category_source, priority, priority_source, area, department_id, created_at)
         VALUES (?,?,?,?,?,0.9,'ai',?,'ai',?,?, NOW() - INTERVAL ? DAY)`,
        [citizen, title, desc, lang, cat, pri, area, dept.department_id, COMPLAINTS.length - i]
      );
      await query(
        "INSERT INTO complaint_status_history (complaint_id, status, note, changed_by, created_at) VALUES (?, 'submitted', NULL, ?, NOW() - INTERVAL ? DAY)",
        [r.insertId, citizen, COMPLAINTS.length - i]
      );
    }
    console.log(`[seed] inserted ${COMPLAINTS.length} sample complaints`);
  }

  console.log(`[seed] demo data ready. Demo accounts (password: ${PASSWORD}):`);
  console.log('  admin@aismp.lb | roads@ / electricity@ / water@ / waste@ / services@ / police@aismp.lb');
  console.log('  lighting@ / parking@ / animals@ / parks@ / permits@aismp.lb');
  console.log('  citizens: nour@ & rami@example.com (EN), layla@example.com (AR), claire@example.com (FR)');
}

(async () => {
  await waitForDb();
  if (SEED_DEMO && env.nodeEnv === 'production') {
    console.warn('[seed] SEED_DEMO is ignored in production: demo accounts use a public password');
  } else if (SEED_DEMO) {
    await seedDemo();
  }
  await bootstrapAdmin();
  await pool.end();
})().catch(async (err) => {
  console.error('[seed] failed:', err);
  await pool.end();
  process.exit(1);
});
