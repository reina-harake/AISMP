require('dotenv').config();

const env = {
  port: parseInt(process.env.PORT || '5000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  db: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    name: process.env.DB_NAME || 'aismp',
    user: process.env.DB_USER || 'aismp',
    password: process.env.DB_PASSWORD || 'aismp_pass',
  },
  jwtSecret: process.env.JWT_SECRET || 'change_me_in_production',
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

if (env.nodeEnv === 'production' && env.jwtSecret === 'change_me_in_production') {
  throw new Error('JWT_SECRET must be set in production');
}

module.exports = env;
