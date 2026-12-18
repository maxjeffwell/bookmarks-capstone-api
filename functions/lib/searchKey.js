/**
 * Per-user Algolia search keys ("secured API keys").
 *
 * The browser must never hold a key that can search the whole index: the index stores
 * every user's bookmarks, and a filter applied in client code can simply be removed.
 * A secured key is derived from a secret parent key and carries its restrictions inside
 * a signature, so Algolia enforces them whatever the client sends.
 *
 * Format (Algolia): base64( hex(HMAC-SHA256(parentKey, params)) + params )
 */
const crypto = require('crypto');

const DEFAULT_TTL_SECONDS = 60 * 60; // 1 hour
// Firebase Auth uids: letters, digits and a few separators, at most 128 characters.
const UID_PATTERN = /^[A-Za-z0-9_:.@-]{1,128}$/;

function serializeRestrictions(restrictions) {
  return Object.keys(restrictions)
    .sort()
    .map((key) => {
      const value = restrictions[key];
      const text = Array.isArray(value) ? JSON.stringify(value) : String(value);
      return `${key}=${encodeURIComponent(text)}`;
    })
    .join('&');
}

/**
 * @param {string} parentKey secret search-only key (never sent to the browser)
 * @param {object} restrictions Algolia secured-key restrictions
 * @returns {string} secured API key
 */
function generateSecuredApiKey(parentKey, restrictions) {
  const params = serializeRestrictions(restrictions);
  const signature = crypto.createHmac('sha256', parentKey).update(params).digest('hex');
  return Buffer.from(signature + params).toString('base64');
}

/**
 * Search key for one signed-in user: only that user's records, only this index, short-lived.
 * @returns {{key: string, validUntil: number}} validUntil is a Unix timestamp in seconds
 */
function userSearchKey({ parentKey, uid, indexName, ttlSeconds = DEFAULT_TTL_SECONDS, now = Date.now() }) {
  if (!parentKey) throw new Error('search parent key is not configured');
  if (typeof uid !== 'string' || !UID_PATTERN.test(uid)) throw new Error('invalid user id');
  if (!indexName) throw new Error('index name is required');
  const validUntil = Math.floor(now / 1000) + ttlSeconds;
  const key = generateSecuredApiKey(parentKey, {
    filters: `userId:"${uid}"`,
    restrictIndices: indexName,
    validUntil,
  });
  return { key, validUntil };
}

module.exports = { generateSecuredApiKey, userSearchKey, serializeRestrictions, UID_PATTERN };
