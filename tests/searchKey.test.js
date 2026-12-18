import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { generateSecuredApiKey, userSearchKey } = require('../functions/lib/searchKey.js');

const decode = (key) => Buffer.from(key, 'base64').toString().slice(64); // drop the hex signature

describe('per-user Algolia search key', () => {
  it('locks the key to the user, the index and an expiry', () => {
    const now = 1_800_000_000_000;
    const { key, validUntil } = userSearchKey({ parentKey: 'parent', uid: 'user123', indexName: 'bookmarks', now });
    const params = new URLSearchParams(decode(key));
    expect(params.get('filters')).toBe('userId:"user123"');
    expect(params.get('restrictIndices')).toBe('bookmarks');
    expect(Number(params.get('validUntil'))).toBe(validUntil);
    expect(validUntil).toBe(now / 1000 + 3600);
  });

  it('gives different users different keys, and a different parent a different signature', () => {
    const args = { indexName: 'bookmarks', now: 1_800_000_000_000 };
    const a = userSearchKey({ parentKey: 'parent', uid: 'alice', ...args }).key;
    const b = userSearchKey({ parentKey: 'parent', uid: 'bob', ...args }).key;
    const a2 = userSearchKey({ parentKey: 'other-parent', uid: 'alice', ...args }).key;
    expect(a).not.toBe(b);
    expect(a).not.toBe(a2);
    expect(decode(a)).toBe(decode(a2)); // same restrictions, different signature
  });

  it('rejects user ids that could alter the filter', () => {
    const bad = ['', 'a b', 'x" OR userId:"y', 'a'.repeat(200), null, undefined, 42, 'x)'];
    for (const uid of bad) {
      expect(() => userSearchKey({ parentKey: 'parent', uid, indexName: 'bookmarks' })).toThrow();
    }
  });

  it('refuses to work without a parent key or index', () => {
    expect(() => userSearchKey({ parentKey: '', uid: 'alice', indexName: 'bookmarks' })).toThrow();
    expect(() => userSearchKey({ parentKey: 'parent', uid: 'alice', indexName: '' })).toThrow();
  });

  it('matches the documented Algolia format: base64(hex hmac + params)', () => {
    const key = generateSecuredApiKey('parent', { filters: 'userId:"a"', validUntil: 1 });
    const raw = Buffer.from(key, 'base64').toString();
    expect(raw.slice(0, 64)).toMatch(/^[0-9a-f]{64}$/);
    expect(raw.slice(64)).toBe('filters=userId%3A%22a%22&validUntil=1');
  });
});
