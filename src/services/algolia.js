import { liteClient as algoliasearch } from 'algoliasearch/lite';
import { httpsCallable } from 'firebase/functions';
import { functions } from './firebase';

const appId = import.meta.env.VITE_ALGOLIA_APP_ID;
const indexName = import.meta.env.VITE_ALGOLIA_INDEX_NAME;

// No search key is built into the app. The index holds every user's bookmarks, so the
// browser only ever gets a short-lived key from the getSearchKey function, and that key
// can read the signed-in user's records and nothing else (enforced by Algolia).
export const isAlgoliaConfigured = () => !!(appId && indexName);

const REFRESH_MARGIN_SECONDS = 5 * 60;
const EMPTY_RESULTS = { results: [{ hits: [], nbHits: 0, page: 0, nbPages: 0, hitsPerPage: 0, processingTimeMS: 0, query: '', params: '' }] };

let cached = null; // { uid, client, validUntil }
let pending = null; // { uid, promise }

async function clientFor(uid) {
  const now = Date.now() / 1000;
  if (cached && cached.uid === uid && cached.validUntil - now > REFRESH_MARGIN_SECONDS) {
    return cached.client;
  }
  if (!pending || pending.uid !== uid) {
    const promise = httpsCallable(functions, 'getSearchKey')()
      .then(({ data }) => {
        cached = { uid, validUntil: data.validUntil, client: algoliasearch(appId, data.key) };
        return cached.client;
      })
      .finally(() => {
        if (pending && pending.promise === promise) pending = null;
      });
    pending = { uid, promise };
  }
  return pending.promise;
}

/**
 * Search client for InstantSearch, bound to one signed-in user.
 * The key is fetched on first use and renewed shortly before it expires.
 */
export function createUserSearchClient(uid) {
  if (!isAlgoliaConfigured() || !uid) {
    return { search: () => Promise.resolve(EMPTY_RESULTS) };
  }
  return {
    async search(requests) {
      try {
        const client = await clientFor(uid);
        return await client.search(requests);
      } catch (error) {
        console.error('Search failed:', error?.message || error);
        cached = null; // force a fresh key next time (expired key, sign-out, etc.)
        return { results: requests.map(() => EMPTY_RESULTS.results[0]) };
      }
    },
  };
}

// Call on sign-out so the next user never reuses a key.
export function clearSearchKey() {
  cached = null;
  pending = null;
}

export { indexName };
