// "Where do I find ...?" for the assistant: looks a request up in the screens THIS person can open (the shell already removes the ones their role does not allow),
// so the answer is always a screen that exists for them. Matching is by words in the screen's name and group, plus a few everyday synonyms
// (shop talk such as "udhaar" or "stock" that is not in a screen's title).
const SYNONYMS = {
  stock: ['inventory', 'products'],
  maal: ['inventory', 'products'],
  bill: ['sales'],
  invoice: ['sales'],
  billing: ['sales'],
  udhaar: ['collections', 'customers'],
  dues: ['collections', 'customers'],
  payment: ['collections'],
  receipt: ['collections'],
  kisan: ['customers'],
  farmer: ['customers'],
  buy: ['purchase'],
  supplier: ['purchase'],
  vendor: ['purchase'],
  staff: ['users'],
  employee: ['users'],
  permission: ['roles'],
  log: ['audit'],
  language: ['settings', 'account'],
  password: ['account', 'security'],
};
const tokens = (s) =>
  String(s)
    .toLowerCase()
    .match(/[a-z0-9]+/g) ?? [];

/** The best matching screens for `query`, at most `limit`: [{ path, label, group }]. */
export function findScreens(routes, query, limit = 5) {
  const want = new Set();
  for (const t of tokens(query)) {
    want.add(t);
    (SYNONYMS[t] ?? []).forEach((s) => want.add(s));
  }
  if (!want.size) return [];
  const scored = [];
  for (const r of routes) {
    const hay = new Set([...tokens(r.label), ...tokens(r.path), ...tokens(r.group ?? '')]);
    let score = 0;
    for (const w of want) {
      if (hay.has(w)) score += 3;
      else if ([...hay].some((x) => x.length > 3 && w.length > 3 && (x.startsWith(w) || w.startsWith(x)))) score += 1;
    }
    if (score) scored.push({ score, r });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ r }) => ({ path: r.path, label: r.label, group: r.group ?? '' }));
}
