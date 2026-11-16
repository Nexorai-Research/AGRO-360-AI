// The daily briefing ("good morning", "briefing", "aaj ka summary"). Pure: no DOM, no fetch, no clock. The assistant calls the read-only paths below with the signed-in person's own token and hands
// the answers to buildBriefing. Every figure comes from those answers; a part that was denied, missing or failed is said in words and listed in `missing`, never shown as zero.
//
// Real endpoints (all GET, read-only):
//   context  GET /context/ai?from=<today>&to=<today>  needs reports.sales   -> { asOf, scope, completeness, view: { tier, facts: [{ kind, valueKind, freshness, provenance, data }], withheld: [{ kind, reason }] } }
//            facts of kind 'business.dashboard' (data.tiles[{ id, label, value, unit, state, changePct }], data.from/to) and 'sales.performance' (data.totals.netSales / bills / previous.changePct)
//   alerts   GET /alerts?status=OPEN&limit=100       needs inventory.view   -> { items: [{ type: LOW_STOCK | NEAR_EXPIRY, ... }], total }
//   digest   GET /ai/digest                           needs ai.assistant.use -> { date, counts: { HIGH, MEDIUM, LOW }, total, summary, items: [{ severity, title }], notScanned: string[], snoozed }

export const BRIEFING_PATHS = [
  { key: 'context', path: '/context/ai', permission: 'reports.sales' },
  { key: 'alerts', path: '/alerts?status=OPEN&limit=100', permission: 'inventory.view' },
  { key: 'digest', path: '/ai/digest', permission: 'ai.assistant.use' },
];

/** The paths with today's date filled in (the context call is for today only). */
export function briefingPaths(today) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(today ?? '')) ? today : null;
  return BRIEFING_PATHS.map((p) => (p.key === 'context' && d ? { ...p, path: `${p.path}?from=${d}&to=${d}` } : { ...p }));
}

// ---- formatting ----------------------------------------------------------------------------------------------------------------------------------------------------------
const num = (v) => {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
/** Indian digit grouping: 1234567 -> 12,34,567. */
export function groupIndian(n) {
  const neg = n < 0;
  const s = String(Math.round(Math.abs(n)));
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3);
  const head = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' : '';
  return (neg ? '-' : '') + head + last3;
}
const rupeeText = (n) => `₹${groupIndian(n)}`;

const L = {
  en: {
    hello: (name, h) => `${h === null ? 'Hello' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'}${name ? ` ${name}` : ''}`,
    money: (n) => `${groupIndian(n)} rupees`,
    period: (a, b) => (a === b ? a : `${a} to ${b}`),
    sales: (greet, when, amt, bills) => `${greet}, sales ${when} are ${amt}${bills === null ? '' : ` from ${bills} bills`}.`,
    noSales: (greet, when) => `${greet}, no sales recorded ${when}.`,
    when: { today: 'today' },
    forRange: (r) => `for ${r}`,
    change: (p) => `${p >= 0 ? 'up' : 'down'} ${Math.abs(p)} percent on the earlier period`,
    dues: (a) => `Overdue dues are ${a}.`,
    cash: (a) => `Cash and bank balance is ${a}.`,
    alerts: (n, low, exp) => `${n} open stock alert${n === 1 ? '' : 's'}${low !== null ? ` (${low} low stock, ${exp} near expiry)` : ''}.`,
    noAlerts: 'No open stock alerts.',
    exc: (n, hi, top) => `${n} exception${n === 1 ? '' : 's'} to look at${hi > 0 ? `, ${hi} urgent` : ''}${top ? `: ${top}` : ''}.`,
    noExc: 'No exceptions in the daily scan.',
    parts: { sales: 'sales', dues: 'overdue dues', cash: 'cash', alerts: 'stock alerts', exceptions: 'the exception scan' },
    cantRead: (what, why) => `I could not read ${what}: ${why}.`,
    why: { denied: 'your role does not allow it', nodata: 'there is no data yet', failed: 'the source did not answer' },
    notScanned: (n) => `${n} check${n === 1 ? '' : 's'} in the scan did not run.`,
    age: (n, u) => `figures are ${n} ${u}${n === 1 ? '' : 's'} old`,
    units: { min: 'minute', hour: 'hour', day: 'day' },
    stale: 'figures may be out of date',
    nothing: 'I have nothing to report yet.',
    labels: { sales: 'Sales', bills: 'Bills', dues: 'Overdue dues', cash: 'Cash and bank', alerts: 'Open stock alerts', exceptions: 'Exceptions' },
    urgent: (n) => `${n} urgent`,
  },
  hi: {
    hello: (name, h) => `${h === null ? 'नमस्ते' : h < 12 ? 'सुप्रभात' : h < 17 ? 'नमस्कार' : 'शुभ संध्या'}${name ? ` ${name}` : ''}`,
    money: (n) => `${groupIndian(n)} रुपये`,
    period: (a, b) => (a === b ? a : `${a} से ${b}`),
    sales: (greet, when, amt, bills) => `${greet}, ${when} की बिक्री ${amt}${bills === null ? '' : `, ${bills} बिल`} है।`,
    noSales: (greet, when) => `${greet}, ${when} अभी कोई बिक्री दर्ज नहीं है।`,
    when: { today: 'आज' },
    forRange: (r) => r,
    change: (p) => `पिछली अवधि से ${Math.abs(p)} प्रतिशत ${p >= 0 ? 'ज़्यादा' : 'कम'}`,
    dues: (a) => `बकाया उधारी ${a} है।`,
    cash: (a) => `नकद और बैंक शेष ${a} है।`,
    alerts: (n, low, exp) => `${n} स्टॉक अलर्ट खुले हैं${low !== null ? ` (${low} कम स्टॉक, ${exp} एक्सपायरी के पास)` : ''}।`,
    noAlerts: 'कोई स्टॉक अलर्ट खुला नहीं है।',
    exc: (n, hi, top) => `${n} बातों पर ध्यान देना है${hi > 0 ? `, ${hi} ज़रूरी` : ''}${top ? `: ${top}` : ''}।`,
    noExc: 'रोज़ की जाँच में कोई गड़बड़ी नहीं मिली।',
    parts: { sales: 'बिक्री', dues: 'बकाया उधारी', cash: 'नकद', alerts: 'स्टॉक अलर्ट', exceptions: 'रोज़ की जाँच' },
    cantRead: (what, why) => `मैं ${what} नहीं पढ़ सका: ${why}।`,
    why: { denied: 'आपकी भूमिका को इसकी अनुमति नहीं है', nodata: 'अभी कोई डेटा नहीं है', failed: 'स्रोत से जवाब नहीं मिला' },
    notScanned: (n) => `जाँच के ${n} हिस्से नहीं चल सके।`,
    age: (n, u) => `आँकड़े ${n} ${u} पुराने हैं`,
    units: { min: 'मिनट', hour: 'घंटे', day: 'दिन' },
    stale: 'आँकड़े पुराने हो सकते हैं',
    nothing: 'अभी बताने को कुछ नहीं है।',
    labels: { sales: 'बिक्री', bills: 'बिल', dues: 'बकाया उधारी', cash: 'नकद और बैंक', alerts: 'खुले स्टॉक अलर्ट', exceptions: 'गड़बड़ियाँ' },
    urgent: (n) => `${n} ज़रूरी`,
  },
  mr: {
    hello: (name, h) => `${h === null ? 'नमस्कार' : h < 12 ? 'सुप्रभात' : h < 17 ? 'नमस्कार' : 'शुभ संध्या'}${name ? ` ${name}` : ''}`,
    money: (n) => `${groupIndian(n)} रुपये`,
    period: (a, b) => (a === b ? a : `${a} ते ${b}`),
    sales: (greet, when, amt, bills) => `${greet}, ${when}ची विक्री ${amt}${bills === null ? '' : `, ${bills} बिले`} आहे.`,
    noSales: (greet, when) => `${greet}, ${when}ची अजून कोणतीही विक्री नोंदलेली नाही.`,
    when: { today: 'आज' },
    forRange: (r) => r,
    change: (p) => `मागील कालावधीपेक्षा ${Math.abs(p)} टक्के ${p >= 0 ? 'जास्त' : 'कमी'}`,
    dues: (a) => `थकबाकी ${a} आहे.`,
    cash: (a) => `रोख आणि बँक शिल्लक ${a} आहे.`,
    alerts: (n, low, exp) => `${n} स्टॉक अलर्ट उघडे आहेत${low !== null ? ` (${low} कमी स्टॉक, ${exp} मुदत संपण्याजवळ)` : ''}.`,
    noAlerts: 'कोणताही स्टॉक अलर्ट उघडा नाही.',
    exc: (n, hi, top) => `${n} गोष्टींकडे लक्ष द्यायचे आहे${hi > 0 ? `, ${hi} तातडीच्या` : ''}${top ? `: ${top}` : ''}.`,
    noExc: 'रोजच्या तपासणीत काही आढळले नाही.',
    parts: { sales: 'विक्री', dues: 'थकबाकी', cash: 'रोख', alerts: 'स्टॉक अलर्ट', exceptions: 'रोजची तपासणी' },
    cantRead: (what, why) => `मला ${what} वाचता आले नाही: ${why}.`,
    why: { denied: 'तुमच्या भूमिकेला परवानगी नाही', nodata: 'अजून डेटा नाही', failed: 'स्रोताने उत्तर दिले नाही' },
    notScanned: (n) => `तपासणीचे ${n} भाग चालले नाहीत.`,
    age: (n, u) => `आकडे ${n} ${u} जुने आहेत`,
    units: { min: 'मिनिटे', hour: 'तास', day: 'दिवस' },
    stale: 'आकडे जुने असू शकतात',
    nothing: 'अजून सांगण्यासारखे काही नाही.',
    labels: { sales: 'विक्री', bills: 'बिले', dues: 'थकबाकी', cash: 'रोख आणि बँक', alerts: 'उघडे स्टॉक अलर्ट', exceptions: 'अपवाद' },
    urgent: (n) => `${n} तातडीचे`,
  },
  ja: {
    hello: (name, h) => `${h === null ? 'こんにちは' : h < 12 ? 'おはようございます' : h < 17 ? 'こんにちは' : 'こんばんは'}${name ? ` ${name}さん` : ''}`,
    money: (n) => `${groupIndian(n)}ルピー`,
    period: (a, b) => (a === b ? a : `${a}から${b}`),
    sales: (greet, when, amt, bills) => `${greet}。${when}の売上は${amt}${bills === null ? '' : `、${bills}件`}です。`,
    noSales: (greet, when) => `${greet}。${when}の売上はまだ記録がありません。`,
    when: { today: '今日' },
    forRange: (r) => r,
    change: (p) => `前の期間より${Math.abs(p)}パーセント${p >= 0 ? '増' : '減'}`,
    dues: (a) => `期限超過の未収金は${a}です。`,
    cash: (a) => `現金と銀行の残高は${a}です。`,
    alerts: (n, low, exp) => `未対応の在庫アラートは${n}件です${low !== null ? `（在庫少${low}件、期限間近${exp}件）` : ''}。`,
    noAlerts: '未対応の在庫アラートはありません。',
    exc: (n, hi, top) => `確認が必要な項目が${n}件${hi > 0 ? `、うち緊急${hi}件` : ''}${top ? `：${top}` : ''}。`,
    noExc: '毎日の点検で異常はありません。',
    parts: { sales: '売上', dues: '未収金', cash: '現金', alerts: '在庫アラート', exceptions: '毎日の点検' },
    cantRead: (what, why) => `${what}を読めませんでした：${why}。`,
    why: { denied: 'あなたの権限では見られません', nodata: 'まだデータがありません', failed: '取得元から応答がありません' },
    notScanned: (n) => `点検のうち${n}件は実行されませんでした。`,
    age: (n, u) => `数字は${n}${u}前のものです`,
    units: { min: '分', hour: '時間', day: '日' },
    stale: '数字は古い可能性があります',
    nothing: 'まだお伝えすることはありません。',
    labels: { sales: '売上', bills: '件数', dues: '未収金', cash: '現金と銀行', alerts: '未対応の在庫アラート', exceptions: '要確認' },
    urgent: (n) => `緊急${n}件`,
  },
};

// ---- reading the answers --------------------------------------------------------------------------------------------------------------------------------------------------
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const errOf = (v) => (isObj(v) && isObj(v.error) ? v.error : null);
const reasonOfError = (e) => (e && (e.status === 403 || e.status === 401) ? 'denied' : 'failed');
const reasonOfWithheld = (w) => {
  const r = String(w?.reason ?? '').toLowerCase();
  if (r.includes('may not see')) return 'denied';
  if (r.includes('no source')) return 'nodata';
  return 'failed';
};
const ageSecondsOf = (fact) => {
  const p = isObj(fact?.provenance) ? fact.provenance : {};
  if (p.mode === 'PROJECTION' && num(p.lagSeconds) !== null && num(p.lagSeconds) > 0) return num(p.lagSeconds);
  const a = Date.parse(p.sourceAsOf ?? '');
  const b = Date.parse(p.processedAt ?? '');
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 1000) : null;
};
function ageWords(s, t) {
  if (s < 3600) return t.age(Math.max(1, Math.round(s / 60)), t.units.min);
  if (s < 86400) return t.age(Math.round(s / 3600), t.units.hour);
  return t.age(Math.round(s / 86400), t.units.day);
}

/**
 * results: { context, alerts, digest } - each the parsed answer, or { error: { status } } when the call failed or was refused.
 * opts: { today: 'YYYY-MM-DD', name?, lang?: 'en'|'hi'|'mr'|'ja', hour?: 0-23 }.
 * Returns { text, spoken, rows: [[label, value]], missing: string[] }. `missing` holds part keys (sales, dues, cash, alerts, exceptions) and any scan step the digest says did not run.
 */
export function buildBriefing(results, opts = {}) {
  const lang = L[opts?.lang] ? opts.lang : 'en';
  const t = L[lang];
  const res = isObj(results) ? results : {};
  const today = String(opts?.today ?? '');
  const hour = num(opts?.hour) !== null && num(opts.hour) >= 0 && num(opts.hour) < 24 ? Math.floor(num(opts.hour)) : null;
  const greet = t.hello(typeof opts?.name === 'string' ? opts.name.trim().split(/\s+/)[0] : '', hour);

  const rows = [];
  const lines = []; // [kind, sentence-for-text, sentence-for-speech]
  const missing = [];
  const missWhy = new Map();
  const lose = (key, why) => {
    if (!missWhy.has(key)) {
      missWhy.set(key, why);
      missing.push(key);
    }
  };
  let worstAge = null;
  let staleSeen = false;
  const noteFact = (f) => {
    if (!f) return;
    if (f.freshness === 'STALE') staleSeen = true;
    const a = ageSecondsOf(f);
    if (a !== null && a >= (f.freshness === 'STALE' ? 60 : 3600)) worstAge = Math.max(worstAge ?? 0, a);
  };
  const money = (n) => ({ text: rupeeText(n), spoken: t.money(n) });

  // ---- business figures (context) ----
  const ce = errOf(res.context);
  let facts = [];
  let withheld = [];
  if (ce) for (const k of ['sales', 'dues', 'cash']) lose(k, reasonOfError(ce));
  else if (isObj(res.context) && isObj(res.context.view) && Array.isArray(res.context.view.facts)) {
    facts = res.context.view.facts.filter(isObj);
    withheld = Array.isArray(res.context.view.withheld) ? res.context.view.withheld.filter(isObj) : [];
  } else for (const k of ['sales', 'dues', 'cash']) lose(k, 'failed');
  const fact = (kind) => facts.find((f) => f.kind === kind) ?? null;
  const wh = (kind) => withheld.find((w) => w.kind === kind) ?? null;
  const dash = fact('business.dashboard');
  const perf = fact('sales.performance');
  const tiles = dash && isObj(dash.data) && Array.isArray(dash.data.tiles) ? dash.data.tiles.filter(isObj) : [];
  const tile = (id) => {
    const x = tiles.find((q) => q.id === id);
    return x ? x : null;
  };
  const tileVal = (id) => {
    const x = tile(id);
    return x && x.state !== 'INSUFFICIENT_DATA' ? num(x.value) : null;
  };

  if (!ce && facts.length + withheld.length > 0) {
    // sales
    let sales = null;
    let bills = null;
    let change = null;
    let used = null;
    if (dash && tile('net_sales') && tileVal('net_sales') !== null) {
      sales = tileVal('net_sales');
      bills = tileVal('bills');
      change = num(tile('net_sales').changePct);
      used = dash;
    } else if (perf && isObj(perf.data) && isObj(perf.data.totals) && num(perf.data.totals.netSales) !== null) {
      sales = num(perf.data.totals.netSales);
      bills = num(perf.data.totals.bills);
      change = isObj(perf.data.previous) ? num(perf.data.previous.changePct) : null;
      used = perf;
    }
    if (sales === null) {
      const w = wh('business.dashboard') ?? wh('sales.performance');
      lose('sales', w ? reasonOfWithheld(w) : dash || perf ? 'nodata' : 'failed');
    } else {
      noteFact(used);
      const from = String(used.data.from ?? '');
      const to = String(used.data.to ?? '');
      const isToday = today !== '' && from === today && to === today;
      const when = isToday ? t.when.today : /\d{4}/.test(from) ? t.forRange(t.period(from, to || from)) : t.when.today;
      const amt = money(sales);
      const chg = change === null ? '' : ` (${t.change(change)})`;
      rows.push([t.labels.sales, amt.text]);
      if (bills !== null) rows.push([t.labels.bills, String(Math.round(bills))]);
      if (sales === 0) lines.push(['sales', t.noSales(greet, when), t.noSales(greet, when)]);
      else
        lines.push([
          'sales',
          t.sales(greet, when, amt.text, bills === null ? null : Math.round(bills)).replace(/(\.|。)$/, `${chg}$1`),
          t.sales(greet, when, amt.spoken, bills === null ? null : Math.round(bills)).replace(/(\.|。)$/, `${chg}$1`),
        ]);
    }
    // dues and cash come from dashboard tiles
    const tileLine = (part, id, fn, label) => {
      const v = tileVal(id);
      if (v !== null) {
        noteFact(dash);
        const m = money(v);
        rows.push([label, m.text]);
        lines.push([part, fn(m.text), fn(m.spoken)]);
      } else if (!dash) lose(part, wh('business.dashboard') ? reasonOfWithheld(wh('business.dashboard')) : 'failed');
      else lose(part, tile(id) ? 'nodata' : 'denied'); // a tile the person may not see is left out by the API
    };
    tileLine('dues', 'receivables_overdue', t.dues, t.labels.dues);
    tileLine('cash', 'cash_position', t.cash, t.labels.cash);
  }

  // ---- stock alerts ----
  const ae = errOf(res.alerts);
  if (ae) lose('alerts', reasonOfError(ae));
  else if (isObj(res.alerts) && (Array.isArray(res.alerts.items) || num(res.alerts.total) !== null)) {
    const items = Array.isArray(res.alerts.items) ? res.alerts.items.filter(isObj) : [];
    const total = num(res.alerts.total) ?? items.length;
    if (total === 0) {
      rows.push([t.labels.alerts, '0']);
      lines.push(['alerts', t.noAlerts, t.noAlerts]);
    } else {
      const complete = items.length >= total;
      const low = complete ? items.filter((x) => x.type === 'LOW_STOCK').length : null;
      const exp = complete ? items.filter((x) => x.type === 'NEAR_EXPIRY').length : null;
      const s = t.alerts(Math.round(total), low, exp);
      rows.push([t.labels.alerts, String(Math.round(total))]);
      lines.push(['alerts', s, s]);
    }
  } else lose('alerts', 'failed');

  // ---- exceptions (daily digest) ----
  const de = errOf(res.digest);
  if (de) lose('exceptions', reasonOfError(de));
  else if (isObj(res.digest) && (num(res.digest.total) !== null || isObj(res.digest.counts))) {
    const counts = isObj(res.digest.counts) ? res.digest.counts : {};
    const total = num(res.digest.total) ?? ['HIGH', 'MEDIUM', 'LOW'].reduce((a, k) => a + (num(counts[k]) ?? 0), 0);
    const hi = num(counts.HIGH) ?? 0;
    if (Array.isArray(res.digest.notScanned)) for (const n of res.digest.notScanned) if (typeof n === 'string' && n.trim()) lose(n.trim(), 'failed');
    if (total === 0) {
      rows.push([t.labels.exceptions, '0']);
      lines.push(['exceptions', t.noExc, t.noExc]);
    } else {
      const first = Array.isArray(res.digest.items) ? res.digest.items.find((x) => isObj(x) && typeof x.title === 'string') : null;
      const top = first ? first.title : '';
      rows.push([t.labels.exceptions, hi > 0 ? `${Math.round(total)} (${t.urgent(hi)})` : String(Math.round(total))]);
      lines.push(['exceptions', t.exc(Math.round(total), hi, top), t.exc(Math.round(total), hi, top)]);
    }
  } else lose('exceptions', 'failed');

  // ---- what could not be read, and how old the figures are ----
  const keyed = missing.filter((k) => t.parts[k]);
  const extra = missing.filter((k) => !t.parts[k]);
  const byWhy = new Map();
  for (const k of keyed) byWhy.set(missWhy.get(k), [...(byWhy.get(missWhy.get(k)) ?? []), t.parts[k]]);
  const sayMissing = [...byWhy].map(([why, names]) => t.cantRead(names.join(lang === 'ja' ? '、' : ', '), t.why[why]));
  const sayExtra = extra.length ? t.notScanned(extra.length) : '';
  const sayStale = worstAge !== null ? ageWords(worstAge, t) : staleSeen ? t.stale : '';
  const staleSentence = sayStale
    ? sayStale.charAt(0).toUpperCase() + sayStale.slice(1) + (lang === 'hi' || lang === 'mr' ? (lang === 'hi' ? '।' : '.') : lang === 'ja' ? '。' : '.')
    : '';

  const text = [...lines.map((l) => l[1]), ...sayMissing, sayExtra, staleSentence].filter(Boolean).join('\n') || t.nothing;

  // spoken: at most 4 short sentences; the problems come last but are never dropped (they are merged into one sentence)
  const good = lines.map((l) => l[2]);
  const problems = [...sayMissing, sayExtra, staleSentence].filter(Boolean);
  const sep = lang === 'ja' ? '' : ' ';
  const spoken = [...good.slice(0, Math.max(4 - problems.length, 0)), ...problems].slice(0, 4);
  return { text, spoken: spoken.join(sep) || t.nothing, rows, missing };
}
