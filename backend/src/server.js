const app = require('./app');
const env = require('./config/env');
const { waitForDb, query } = require('./config/db');

/** Columns added by migrations that the code relies on; fail fast with a clear message if one is missing. */
async function checkSchema() {
  const [{ n }] = await query(
    "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'token_version'"
  );
  if (Number(n) === 0) {
    throw new Error('Database is missing users.token_version. Run database/migrations/007_token_version.sql once (see README).');
  }
}

(async () => {
  await waitForDb();
  await checkSchema();
  app.listen(env.port, () => console.log(`[aismp] API listening on http://localhost:${env.port}`));
})().catch((err) => {
  console.error('[aismp] failed to start:', err);
  process.exit(1);
});
