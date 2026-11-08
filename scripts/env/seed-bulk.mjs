// Dev only: adds N demo rows (default 50) per master/transaction table through the REAL API as the demo-a owner, so every business rule still applies.
// Usage: node scripts/env/seed-bulk.mjs [count]
import { api, mustLogin } from '../../e2e/lib.mjs';

const N = Number(process.argv[2] ?? 50);
const tok = (await mustLogin('a.owner')).access_token;
const pad = (i) => String(i).padStart(3, '0');
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** POST that waits and retries when the API's rate limiter answers 429. */
async function post(path, body) {
  for (let t = 0; t < 8; t++) {
    const r = await api(tok, 'POST', path, body);
    if (r.s !== 429) return r;
    await sleep(1500 * (t + 1));
  }
  return api(tok, 'POST', path, body);
}

async function bulk(label, path, make, { first = false } = {}) {
  let ok = 0;
  let lastErr = '';
  const ids = [];
  for (let i = 1; i <= N; i++) {
    let r = await post(path, make(i));
    if (r.s >= 200 && r.s < 300) {
      ok++;
      ids.push(r.j?.id);
    } else lastErr = `${r.s} ${typeof r.j === 'string' ? r.j : JSON.stringify(r.j)}`.slice(0, 220);
    if (first && ok === 0 && i === 1) break;
  }
  results.push(`${ok === N ? 'OK  ' : 'FAIL'} ${label}: ${ok}/${N}${lastErr && ok < N ? '  <- ' + lastErr : ''}`);
  return ids.filter(Boolean);
}

const list = async (path) => (await api(tok, 'GET', path)).j?.items ?? [];
const only = process.argv[3]?.split(',');
const want = (k) => !only || only.includes(k);

const state = {};
if (want('masters')) {
  state.mfr = await bulk('manufacturers', '/manufacturers', (i) => ({ name: `Demo Manufacturer ${pad(i)}` }));
  state.brand = await bulk('brands', '/brands', (i) => ({ name: `Demo Brand ${pad(i)}` }));
  await bulk('product categories', '/product-categories', (i) => ({ name: `Demo Category ${pad(i)}` }));
}
if (want('products')) {
  const cats = await list('/product-categories');
  const uoms = await list('/uoms');
  const cat = cats[0]?.id;
  const kg = (uoms.find((u) => /kg/i.test(u.code ?? u.name ?? '')) ?? uoms[0])?.id;
  await bulk('products', '/products', (i) => ({
    name: `Demo Product ${pad(i)}`,
    categoryId: cat,
    baseUomId: kg,
    mrp: '120',
    sellingPrice: '100',
    purchasePrice: '80',
  }));
}
if (want('villages')) {
  await bulk('villages', '/villages', (i) => ({
    stateCode: '27',
    district: `District ${(i % 5) + 1}`,
    taluka: `Taluka ${(i % 7) + 1}`,
    name: `Demo Village ${pad(i)}`,
    pin: String(413000 + i),
  }));
  await bulk('territories', '/territories', (i) => ({ name: `Demo Territory ${pad(i)}` }));
  await bulk('crops', '/crops', (i) => ({ name: `Demo Crop ${pad(i)}`, durationDays: 90 + i }));
  await bulk('customers', '/customers', (i) => ({ name: `Demo Farmer ${pad(i)}`, mobile: String(9000000000 + i) }));
}
if (want('suppliers')) {
  await bulk('suppliers', '/procurement/suppliers', (i) => ({ name: `Demo Supplier ${pad(i)}`, stateCode: '27' }));
}
if (want('pricelists')) {
  await bulk('price lists', '/price-lists', (i) => ({ code: `PL${pad(i)}`, name: `Demo Price List ${pad(i)}`, kind: 'RETAIL' }));
}
console.log(results.join('\n'));
