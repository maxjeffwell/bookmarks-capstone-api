/**
 * Guard for every URL the functions fetch on behalf of a user.
 *
 * User-supplied bookmark URLs are opened by axios and by headless Chrome inside
 * this project. Without a guard, a page can make that browser read internal
 * addresses (the cloud metadata server hands out this function's access token)
 * and send the result to its own server. Only public http(s) hosts are allowed.
 */
const dns = require('dns').promises;
const net = require('net');

const BLOCKED_HOSTNAMES = new Set(['metadata.google.internal', 'metadata', 'localhost']);

function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||   // CGNAT
      (a === 169 && b === 254) ||             // link-local, incl. 169.254.169.254 (metadata)
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224                                // multicast + reserved
    );
  }
  if (net.isIPv6(ip)) {
    // Allow only ordinary global unicast (2000::/3). Everything else is refused:
    // loopback, unspecified, IPv4-mapped (::ffff:a.b.c.d in any spelling), NAT64,
    // unique-local, link-local, multicast.
    const first = parseInt(ip.toLowerCase().split(':')[0] || '0', 16);
    if (!(first >= 0x2000 && first <= 0x3fff)) return true;
    // 6to4 (2002::/16) and Teredo (2001:0::/32) embed an IPv4 address: refuse too.
    const groups = ip.toLowerCase().split(':');
    if (first === 0x2002) return true;
    if (first === 0x2001 && (groups[1] === '0' || groups[1] === '' || groups[1] === '0000')) return true;
    return false;
  }
  return true; // not an IP at all: treat as unsafe
}

/**
 * @param {string} urlString
 * @returns {Promise<string|null>} reason the URL is blocked, or null when it is allowed
 */
async function blockedReason(urlString) {
  let u;
  try {
    u = new URL(urlString);
  } catch {
    return 'invalid URL';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return `protocol ${u.protocol} not allowed`;
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host) return 'missing host';
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return 'internal host';
  }
  if (net.isIP(host)) return isPrivateAddress(host) ? 'private or internal address' : null;
  let addresses;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    return 'host does not resolve';
  }
  if (!addresses.length) return 'host does not resolve';
  return addresses.some((a) => isPrivateAddress(a.address)) ? 'resolves to a private or internal address' : null;
}

/**
 * Make a Puppeteer page refuse every request to a non-public target,
 * including sub-resources, redirects and requests made by page scripts.
 * @param {import('puppeteer-core').Page} page
 */
async function guardPage(page) {
  // The guard is per page, so nothing else may exist: close any popup or extra
  // tab the page opens, and keep service workers out of the request path.
  const browser = page.browser();
  browser.on('targetcreated', async (target) => {
    try {
      if (target.type() === 'page') {
        const other = await target.page();
        if (other && other !== page) await other.close();
      }
    } catch { /* target already gone */ }
  });
  await page.setBypassServiceWorker(true);
  // Stop popups before they exist: closing one after the fact leaves a short
  // window in which it could send a request this page-level guard never sees.
  await page.evaluateOnNewDocument(() => {
    const deny = () => null;
    try {
      Object.defineProperty(window, 'open', { value: deny, writable: false, configurable: false });
    } catch { /* already locked */ }
  });
  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    try {
      const url = request.url();
      // data:/blob:/about: never leave the browser
      if (/^(data|blob|about):/i.test(url)) return await request.continue();
      const reason = await blockedReason(url);
      if (reason) {
        console.warn('Blocked browser request:', { reason, url: url.slice(0, 200) });
        return await request.abort('blockedbyclient');
      }
      return await request.continue();
    } catch (err) {
      try { await request.abort('failed'); } catch { /* already handled */ }
    }
  });
}

/**
 * DNS lookup for http/https agents that refuses private or internal results.
 * It runs at connection time for every hop (including redirects), so the address
 * that was checked is the address that is connected to (no rebinding window).
 */
function guardedLookup(hostname, options, callback) {
  if (typeof options === 'function') {
    callback = options;
    options = {};
  }
  const name = String(hostname).replace(/\.$/, '').toLowerCase();
  if (BLOCKED_HOSTNAMES.has(name) || name.endsWith('.internal') || name.endsWith('.localhost')) {
    return callback(new Error(`Blocked internal host: ${name}`));
  }
  require('dns').lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: net.isIPv6(addresses) ? 6 : 4 }];
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) {
      return callback(new Error(`Blocked: ${name} resolves to a private or internal address`));
    }
    if (options && options.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

const http = require('http');
const https = require('https');
const guardedAgents = {
  httpAgent: new http.Agent({ lookup: guardedLookup }),
  httpsAgent: new https.Agent({ lookup: guardedLookup }),
};

module.exports = { blockedReason, guardPage, isPrivateAddress, guardedLookup, guardedAgents };
