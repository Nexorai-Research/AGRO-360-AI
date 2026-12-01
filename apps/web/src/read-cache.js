// A short-lived memory of what the dashboard read. Opening Home again a few seconds later then costs the API nothing (every person has a limited number of
// requests a minute), and two cards that need the same list share one request. Anything this app saves makes all of it old at once.
let changes = 0;

/** Called after anything is saved. */
export const noteDataChange = () => void changes++;
/** Goes up on every save: a screen compares it with what it saw when it was drawn. */
export const dataVersion = () => changes;

// POSTs that save nothing the dashboard shows: working out a bill, usage telemetry, the sign-in note
const SAVES_NOTHING = ['/sales/invoices/preview', '/observability/events', '/me/sign-in-seen'];
export const changesData = (method, path) => method !== 'GET' && !SAVES_NOTHING.includes(path.split('?')[0]);

/** `get(path)` answers from memory while the answer is young and nothing was saved since it was asked. A failure is never remembered. */
export function createReadCache(read, { ttlMs = 30_000, now = Date.now } = {}) {
  const held = new Map();
  const fresh = (e) => e.version === changes && now() - e.at < ttlMs;
  return {
    get(path) {
      const hit = held.get(path);
      if (hit && fresh(hit)) return hit.answer;
      const entry = { at: now(), version: changes, answer: read(path) };
      held.set(path, entry);
      entry.answer.catch(() => held.get(path) === entry && held.delete(path));
      return entry.answer;
    },
    /** When the oldest answer still in use was asked: what an "Updated at" line may honestly say. Null when there is none. */
    oldest() {
      const times = [...held.values()].filter(fresh).map((e) => e.at);
      return times.length ? Math.min(...times) : null;
    },
    clear: () => held.clear(),
  };
}
