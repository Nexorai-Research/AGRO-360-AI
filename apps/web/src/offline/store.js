// The storage port of the offline client (UC-391, UC-393, UC-394). Everything else in this folder talks to this small interface, so the same logic runs on IndexedDB in the browser
// (idb-store.js) and on a Map in tests. A value is any JSON-serialisable object; keys are strings; `list` returns the entries whose key starts with a prefix, in key order.

export function memoryStore() {
  const m = new Map();
  return {
    async get(k) {
      return m.has(k) ? structuredClone(m.get(k)) : undefined;
    },
    async put(k, v) {
      m.set(k, structuredClone(v));
    },
    async delete(k) {
      m.delete(k);
    },
    async list(prefix) {
      return [...m.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, structuredClone(v)]);
    },
  };
}
