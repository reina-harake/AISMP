/**
 * Sends email (used for password reset links).
 * Configure SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / MAIL_FROM to send real email.
 * Without SMTP_HOST, nothing is sent. The message body (which contains the reset link) is printed to
 * the backend log only when DEV_SHOW_RESET_LINK=true in development; otherwise only the fact that
 * the email was not sent is logged, so reset links never end up in production logs.
 */
const nodemailer = require('nodemailer');
const env = require('../config/env');

let transport = null;
if (env.smtp.host) {
  transport = nodemailer.createTransport({
    host: env.smtp.host,
    port: env.smtp.port,
    secure: env.smtp.port === 465,
    auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass } : undefined,
  });
}

const isConfigured = () => Boolean(transport);

if (!transport && env.nodeEnv === 'production') {
  console.warn('[mail] SMTP_HOST is not set: password reset emails cannot be sent. Configure SMTP_* in .env.');
}

async function sendMail({ to, subject, text }) {
  if (!transport) {
    if (env.devShowResetLink) {
      console.log(`[mail] SMTP not configured, email not sent (development).\n  To: ${to}\n  Subject: ${subject}\n  ${text.replace(/\n/g, '\n  ')}`);
    } else {
      console.warn(`[mail] SMTP not configured, email not sent: "${subject}"`);
    }
    return false;
  }
  await transport.sendMail({ from: env.smtp.from, to, subject, text });
  return true;
}

module.exports = { sendMail, isConfigured };
