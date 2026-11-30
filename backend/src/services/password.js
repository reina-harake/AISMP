/**
 * Password hashing. Native bcrypt runs on libuv's thread pool, so hashing (about 150 ms at cost 12)
 * doesn't block the event loop the way pure-JS bcryptjs did. Hashes created by bcryptjs ($2a$)
 * verify unchanged, so existing accounts need no migration.
 */
const bcrypt = require('bcrypt');

const BCRYPT_COST = 12;

const hashPassword = (password) => bcrypt.hash(password, BCRYPT_COST);

/** true only for a matching password; a missing or malformed stored hash fails closed (false). */
async function verifyPassword(password, hash) {
  if (typeof password !== 'string' || typeof hash !== 'string' || !hash) return false;
  try {
    return await bcrypt.compare(password, hash);
  } catch {
    return false;
  }
}

module.exports = { hashPassword, verifyPassword, BCRYPT_COST };
