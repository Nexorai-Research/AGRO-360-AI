// The local-first transaction journal (UC-391) and the durable outbox (UC-394). Work is written here FIRST, on the device, and only then shown as done; nothing is lost if the app closes,
// the battery dies or the network drops. Every entry is an operation with its own id, so sending it twice is harmless on the server (it answers with what it stored the first time).
//
// States: PENDING (not sent), SENDING (sent, answer not seen: after a crash it is asked about, never assumed), APPLIED, CONFLICT (a person must decide), REJECTED (can never succeed as sent).
// An entry is never edited after it is written, except for its state and the server's answer; a corrected sale is a NEW operation (UC-409).

const pad = (n, w) => String(n).padStart(w, '0');
const key = (seq) => `op:${pad(seq, 12)}`;

export function createJournal({ store, deviceId, now = () => new Date(), newId = () => crypto.randomUUID() }) {
  async function nextSeq() {
    const cur = (await store.get('meta:seq')) ?? { n: 0 };
    const n = cur.n + 1;
    await store.put('meta:seq', { n });
    return n;
  }
  return {
    deviceId,
    /** Writes the operation and returns it. `localNumber` is the provisional document number shown on the receipt until the server gives the real one. */
    async append(kind, payload, opts = {}) {
      const seq = await nextSeq();
      const op = {
        clientOpId: `${deviceId}-${newId()}`,
        seq,
        kind,
        payload,
        createdAt: now().toISOString(),
        state: 'PENDING',
        attempts: 0,
        localNumber: opts.localNumber ?? `OFF-${deviceId.slice(0, 4).toUpperCase()}-${pad(seq, 5)}`,
        result: null,
        error: null,
        conflictId: null,
        replaces: opts.replaces ?? null,
      };
      await store.put(key(seq), op);
      return op;
    },
    async all() {
      return (await store.list('op:')).map(([, v]) => v);
    },
    async byState(...states) {
      return (await this.all()).filter((o) => states.includes(o.state));
    },
    async get(clientOpId) {
      return (await this.all()).find((o) => o.clientOpId === clientOpId);
    },
    async update(clientOpId, patch) {
      const o = await this.get(clientOpId);
      if (!o) throw new Error(`unknown operation ${clientOpId}`);
      const next = { ...o, ...patch };
      await store.put(key(o.seq), next);
      return next;
    },
    /** What the server is told on every push, so the support screen can see a device that is behind (UC-396). */
    async pendingInfo() {
      const open = await this.byState('PENDING', 'SENDING');
      return { count: open.length, oldestAt: open[0]?.createdAt ?? null };
    },
    /** A rejected or conflicting operation is corrected by writing a new one that points at it; the old one stays as the record of what happened. */
    async supersede(clientOpId, kind, payload) {
      const old = await this.get(clientOpId);
      if (!old || !['REJECTED', 'CONFLICT'].includes(old.state)) throw new Error('only a rejected or conflicting operation can be replaced');
      const neu = await this.append(kind, payload, { replaces: clientOpId, localNumber: old.localNumber });
      await this.update(clientOpId, { state: 'REJECTED', error: { ...(old.error ?? {}), superseded: neu.clientOpId } });
      return neu;
    },
    /** Applied operations older than `days` can go; everything else stays until it is settled. */
    async prune(days = 30) {
      const cut = now().getTime() - days * 86_400_000;
      let n = 0;
      for (const o of await this.all())
        if (o.state === 'APPLIED' && Date.parse(o.createdAt) < cut) {
          await store.delete(key(o.seq));
          n++;
        }
      return n;
    },
  };
}
