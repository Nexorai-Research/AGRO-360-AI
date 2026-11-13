// IndexedDB adapter for the storage port. Not exercised by the automated tests (there is no browser in the suite); the logic above it is. A write resolves only when the transaction has
// committed, so "saved" in the journal means saved on the device.

export function idbStore(name = 'agro360-offline') {
  const open = () =>
    new Promise((resolve, reject) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  let dbp;
  const db = () => (dbp ??= open());
  const run = async (mode, fn) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction('kv', mode);
      let out;
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      out = fn(tx.objectStore('kv'), (v) => (out = v));
    });
  };
  return {
    get: (k) =>
      run('readonly', (s, set) => {
        const r = s.get(k);
        r.onsuccess = () => set(r.result);
      }),
    put: (k, v) => run('readwrite', (s) => void s.put(v, k)),
    delete: (k) => run('readwrite', (s) => void s.delete(k)),
    list: (prefix) =>
      run('readonly', (s, set) => {
        const r = s.openCursor(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
        const rows = [];
        r.onsuccess = () => {
          const c = r.result;
          if (c) {
            rows.push([c.key, c.value]);
            c.continue();
          } else set(rows);
        };
      }),
  };
}
