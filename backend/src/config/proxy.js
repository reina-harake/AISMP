/**
 * Which proxies Express trusts when working out the client's IP (req.ip), used by the rate limiters.
 *
 * Architecture (docker-compose.yml): browser -> nginx (frontend container, the only published port)
 * -> backend. nginx sets X-Forwarded-For to the address that connected to it (nginx.conf).
 *
 * We trust exactly ONE hop, and only when it comes from a private network address (Docker's internal
 * network): req.ip is then the last X-Forwarded-For entry, written by nginx. Anything a client adds to
 * the header itself is ignored, and if the backend were ever reached directly from a public address,
 * X-Forwarded-For is not trusted at all. Never use `trust proxy = true`: anyone could pick their own IP.
 *
 * If another proxy (load balancer, TLS terminator, CDN) is ever placed IN FRONT of nginx, configure
 * nginx's real_ip module (set_real_ip_from <that proxy>) instead of trusting more hops here.
 */
const net = require('node:net');

const PRIVATE = new net.BlockList();
PRIVATE.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('172.16.0.0', 12, 'ipv4');      // Docker's default address pools
PRIVATE.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE.addSubnet('127.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');            // unique local
PRIVATE.addAddress('::1', 'ipv6');

/** True for private / loopback addresses, including IPv4-mapped IPv6 ("::ffff:172.18.0.5"). */
function isPrivateAddress(addr) {
  const a = typeof addr === 'string' && addr.toLowerCase().startsWith('::ffff:') ? addr.slice(7) : addr;
  if (net.isIPv4(a)) return PRIVATE.check(a, 'ipv4');
  if (net.isIPv6(a)) return PRIVATE.check(a, 'ipv6');
  return false;
}

/**
 * Express 'trust proxy' function. Express calls it for each hop, starting with the socket peer (i = 0)
 * and stops at the first untrusted one; that address becomes req.ip.
 */
function trustProxy(addr, i) {
  return i === 0 && isPrivateAddress(addr);
}

module.exports = { trustProxy, isPrivateAddress };
