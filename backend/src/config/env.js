require('dotenv').config();
const crypto = require('crypto');

const env = {
  port: parseInt(process.env.PORT || '5000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  db: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    name: process.env.DB_NAME || 'aismp',
    user: process.env.DB_USER || 'aismp',
    password: process.env.DB_PASSWORD || '',          // no built-in default: must come from .env
  },
  jwtSecret: process.env.JWT_SECRET || '',            // checked below
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
  mlServiceUrl: process.env.ML_SERVICE_URL || 'http://localhost:8000',
  mlTimeoutMs: parseInt(process.env.ML_TIMEOUT_MS || '3000', 10),
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  uploadDir: process.env.UPLOAD_DIR || require('path').join(__dirname, '..', '..', 'uploads'),
  maxUploadMb: parseInt(process.env.MAX_UPLOAD_MB || '5', 10),
  // public address of the website, used to build links in emails (password reset)
  appUrl: (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, ''),
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || 'AISMP <no-reply@aismp.local>',
  },
};

// Development convenience only: when no email server is configured, return the password reset link
// in the API response (and print it in the log) so the feature can be demonstrated.
// Must be enabled explicitly and is always off in production.
env.devShowResetLink = env.nodeEnv !== 'production' && process.env.DEV_SHOW_RESET_LINK === 'true';
if (env.nodeEnv === 'production' && process.env.DEV_SHOW_RESET_LINK === 'true') {
  console.warn('[config] DEV_SHOW_RESET_LINK is ignored in production');
}

// ---------------------------------------------------------------- secret checks
// Production refuses to start with missing, weak or example secrets; development only warns.
// Messages name the problem, never the value.
const PLACEHOLDER_RE = /change[_-]?me|changeme|example|placeholder|your[_-]?(jwt[_-]?)?secret|^secret|^password/i;
const DEFAULT_DB_PASSWORDS = new Set(['aismp_pass', 'rootpass', 'root', 'aismp', 'mysql', 'password', 'admin', '123456']);

function secretProblems() {
  const problems = [];
  const jwt = env.jwtSecret;
  if (!jwt) problems.push('JWT_SECRET is not set');
  else if (PLACEHOLDER_RE.test(jwt)) problems.push('JWT_SECRET is an example/placeholder value');
  else if (jwt.length < 32) problems.push('JWT_SECRET must be at least 32 characters');
  else if (new Set(jwt).size < 10) problems.push('JWT_SECRET is too repetitive');

  const dbPw = env.db.password;
  if (!dbPw) problems.push('DB_PASSWORD is not set');
  else if (DEFAULT_DB_PASSWORDS.has(dbPw.toLowerCase()) || PLACEHOLDER_RE.test(dbPw)) problems.push('DB_PASSWORD is a default/example value');
  else if (dbPw.length < 12) problems.push('DB_PASSWORD must be at least 12 characters');
  return problems;
}

const problems = secretProblems();
if (problems.length && env.nodeEnv === 'production') {
  throw new Error(`Insecure configuration, refusing to start in production:\n  - ${problems.join('\n  - ')}\n`
    + 'Generate secrets (e.g. `openssl rand -hex 32`) and set them in .env (see .env.example).');
}
for (const p of problems) console.warn(`[config] ${p} (allowed in development only)`);
if (!env.jwtSecret) {
  // development without a secret: a random one per run (logins don't survive a restart), never a known constant
  env.jwtSecret = crypto.randomBytes(32).toString('hex');
}

module.exports = env;
