// The sync loop of the offline client (UC-274, UC-394, UC-409). It sends what is PENDING, in the order it was written, in batches; it believes only what the server answers; and after a
// crash it asks about operations left in SENDING instead of guessing. The network is a `transport`:
//   push(body) -> { results: [{ clientOpId, status, result?, error?, conflictId?, replayed }] }     status(body) -> { items: [...] }     pull(params) -> { items, cursor, more }
// A transport that throws means "no answer": the operations stay as they were and the next run tries again. Backoff is the caller's timer; the loop reports how many failures in a row.

export function backoffMs(failures, base = 5_000, max = 15 * 60_000) {
  if (failures <= 0) return 0;
  return Math.min(max, base * 2 ** Math.min(failures - 1, 10));
}

async function settle(journal, op, r) {
  if (r.status === 'APPLIED') return journal.update(op.clientOpId, { state: 'APPLIED', result: r.result ?? null, error: null, conflictId: null });
  if (r.status === 'CONFLICT') return journal.update(op.clientOpId, { state: 'CONFLICT', error: r.error ?? null, conflictId: r.conflictId ?? null });
  return journal.update(op.clientOpId, { state: 'REJECTED', error: r.error ?? null });
}

export async function reconcileSending(journal, transport) {
  const sending = await journal.byState('SENDING');
  if (sending.length === 0) return 0;
  const { items } = await transport.status({ deviceId: journal.deviceId, clientOpIds: sending.map((o) => o.clientOpId) });
  const known = new Map(items.map((i) => [i.clientOpId, i]));
  let n = 0;
  for (const o of sending) {
    const s = known.get(o.clientOpId);
    if (!s)
      await journal.update(o.clientOpId, { state: 'PENDING' }); // the server never saw it: safe to send again
    else {
      await settle(journal, o, s);
      n++;
    }
  }
  return n;
}

/**
 * One pass. Returns { sent, applied, conflicts, rejected, offline, failures } where `offline` is true when the transport gave no answer. `appVersion` goes with every push so the server can
 * refuse an app that is too old; that refusal is thrown to the caller as { code: 'UPGRADE_REQUIRED' } and the journal is left as it was.
 */
export async function runSync({ journal, transport, appVersion, batch = 50, failures = 0, platform = 'WEB' }) {
  const out = { sent: 0, applied: 0, conflicts: 0, rejected: 0, offline: false, failures };
  try {
    await reconcileSending(journal, transport);
    for (;;) {
      const pending = (await journal.byState('PENDING')).slice(0, batch);
      if (pending.length === 0) break;
      for (const o of pending) await journal.update(o.clientOpId, { state: 'SENDING', attempts: o.attempts + 1 });
      const info = await journal.pendingInfo();
      let res;
      try {
        res = await transport.push({
          deviceId: journal.deviceId,
          appVersion,
          platform,
          pending: info,
          ops: pending.map(({ clientOpId, seq, kind, payload, createdAt }) => ({ clientOpId, seq, kind, payload, createdAt })),
        });
      } catch (e) {
        if (e && e.code === 'UPGRADE_REQUIRED') for (const o of pending) await journal.update(o.clientOpId, { state: 'PENDING' });
        throw e; // any other failure is "no answer": the operations stay SENDING and are asked about next time
      }
      out.sent += pending.length;
      const by = new Map(res.results.map((r) => [r.clientOpId, r]));
      for (const o of pending) {
        const r = by.get(o.clientOpId);
        if (!r) {
          await journal.update(o.clientOpId, { state: 'PENDING' });
          continue;
        }
        await settle(journal, o, r);
        if (r.status === 'APPLIED') out.applied++;
        else if (r.status === 'CONFLICT') out.conflicts++;
        else out.rejected++;
      }
    }
    out.failures = 0;
  } catch (e) {
    if (e && e.code === 'UPGRADE_REQUIRED') throw e;
    out.offline = true;
    out.failures = failures + 1;
  }
  return out;
}

/** Fetches reference-data changes until the server says there is no more, handing each page to `apply` and keeping the cursor only after `apply` succeeded (the inbox, UC-394). */
export async function pullAll({ store, transport, entity, deviceId, apply, limit = 200 }) {
  const ckey = `cursor:${entity}`;
  let cursor = (await store.get(ckey))?.cursor ?? null;
  let total = 0;
  for (;;) {
    const page = await transport.pull({ entity, deviceId, limit, ...(cursor ? { cursor } : {}) });
    if (page.items.length) await apply(page.items);
    total += page.items.length;
    if (page.cursor) {
      cursor = page.cursor;
      await store.put(ckey, { cursor });
    }
    if (!page.more || page.items.length === 0) break;
  }
  return total;
}
