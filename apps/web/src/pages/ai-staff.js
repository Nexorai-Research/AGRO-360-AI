// M15 staff tabs: UC-265 voice cart draft, UC-G13 training assistant, UC-G16 shelf check. The screens only show and send: the transcript is parsed by the API, every product and quantity of the voice cart is
// confirmed by the person and nothing is billed from here; a shelf check is a suggestion and never changes stock; training answers are quoted passages with their source and version.
import { api } from '../api.js';
import { badge, formDialog, h, table, toast } from '../ui.js';
import { VOICE_LANGS, captureSpeech, speechSupported } from '../voice-capture.js';

const note = (text) => h('p', { class: 'muted small' }, text);
const errText = (e) => e?.problem?.detail ?? e?.message ?? 'Something went wrong';

// ---- UC-265 voice cart ------------------------------------------------------------------------------------------------------------------------------------------------
export async function voiceTab() {
  let lang = 'en';
  let cap = null;
  let cart = []; // {query, qty, unit, qtyAssumed, options:[products], chosen}
  let customer = null; // {query, options, chosen}
  const out = h('div');
  const status = h('p', { class: 'muted small', 'aria-live': 'polite' });
  const text = h('input', { type: 'text', class: 'ai-input', placeholder: 'e.g. do bag urea, ek DAP, Ramesh Patil ko', 'aria-label': 'What was said' });
  try {
    // a one-shot hand-over from the AI assistant (open_voice_cart): read once, cleared, never parsed or billed without the person
    const said = sessionStorage.getItem('agro360.voiceCart.prefill');
    sessionStorage.removeItem('agro360.voiceCart.prefill');
    if (said) text.value = said.slice(0, 500);
  } catch {
    /* storage blocked: the person types it */
  }
  const supported = speechSupported();
  const mic = h(
    'button',
    {
      type: 'button',
      class: 'ai-mic',
      'aria-label': 'Speak the order',
      title: supported ? 'Speak the order' : 'Voice input needs Chrome or Edge',
      disabled: supported ? undefined : 'disabled',
    },
    '\u{1F3A4}',
  );
  const langSel = h(
    'select',
    { 'aria-label': 'Language', onChange: (e) => (lang = e.target.value) },
    ...VOICE_LANGS.map(([k, n]) => h('option', { value: k }, n)),
  );

  async function lookup(path) {
    try {
      return (await api('GET', path)).items ?? [];
    } catch {
      return null; // no permission or offline: the name stays as heard
    }
  }
  async function build(transcript) {
    status.textContent = 'Reading...';
    let r;
    try {
      r = await api('POST', '/ai/voice/parse', { body: { transcript, lang } });
    } catch (e) {
      status.textContent = errText(e);
      return;
    }
    status.textContent = '';
    cart = [];
    for (const l of r.lines) {
      const found = await lookup(`/products?sellable=true&limit=6&q=${encodeURIComponent(l.productQuery)}`);
      cart.push({ ...l, options: found ?? [], lookedUp: found !== null, chosen: found && found.length === 1 ? found[0].id : '' });
    }
    customer = null;
    if (r.customer) {
      const found = await lookup(`/customers?limit=5&q=${encodeURIComponent(r.customer.query)}`);
      customer = { query: r.customer.query, options: found ?? [], chosen: found && found.length === 1 ? found[0].id : '' };
    }
    draw(r.warnings);
  }
  function draw(warnings = []) {
    const rows = cart.map((l, i) => ({ l, i }));
    const body = [];
    if (customer) {
      body.push(
        h(
          'p',
          {},
          'Customer: ',
          customer.options.length === 0
            ? h('strong', {}, customer.query)
            : h(
                'select',
                { 'aria-label': 'Which customer', onChange: (e) => (customer.chosen = e.target.value) },
                ...(customer.options.length > 1 ? [h('option', { value: '' }, `Which "${customer.query}"?`)] : []),
                ...customer.options.map((c) =>
                  h('option', { value: c.id, ...(c.id === customer.chosen ? { selected: 'selected' } : {}) }, `${c.name}${c.mobile ? ` - ${c.mobile}` : ''}`),
                ),
              ),
          customer.options.length === 0 ? note(' not found in your customers; pick the customer at the billing counter.') : null,
        ),
      );
    }
    body.push(
      table(
        [
          { title: 'Heard', render: ({ l }) => l.productQuery },
          {
            title: 'Product',
            render: ({ l }) =>
              l.options.length === 0
                ? badge(l.lookedUp ? 'not found' : 'not checked', 'warn')
                : h(
                    'select',
                    { 'aria-label': `Which product for ${l.productQuery}`, onChange: (e) => (l.chosen = e.target.value) },
                    ...(l.options.length > 1 ? [h('option', { value: '' }, 'Which one?')] : []),
                    ...l.options.map((p) => h('option', { value: p.id, ...(p.id === l.chosen ? { selected: 'selected' } : {}) }, p.name)),
                  ),
          },
          {
            title: 'Quantity',
            render: ({ l }) => [
              h('input', {
                type: 'number',
                min: '0.001',
                step: 'any',
                value: String(l.qty),
                'aria-label': `Quantity of ${l.productQuery}`,
                style: 'width:5.5rem',
                onChange: (e) => (l.qty = Number(e.target.value)),
              }),
              ' ',
              l.unit ? l.unit.toLowerCase() : '',
              l.qtyAssumed ? badge('check', 'warn') : null,
            ],
          },
          { title: '', render: ({ i }) => h('button', { class: 'btn small', type: 'button', onClick: () => (cart.splice(i, 1), draw()) }, 'Remove') },
        ],
        rows,
        'Nothing was recognised. Try again or type the order.',
        { tools: false },
      ),
    );
    for (const w of warnings) body.push(note(w));
    body.push(note('This is a cart DRAFT. Nothing is billed or reserved. Check each product and quantity, then bill it at the counter.'));
    out.replaceChildren(...body);
  }

  const stop = () => {
    cap?.stop();
    cap = null;
    mic.classList.remove('on');
  };
  mic.addEventListener('click', () => {
    if (cap) return stop();
    status.textContent = 'Listening...';
    mic.classList.add('on');
    cap = captureSpeech(lang, {
      interim: (t) => (text.value = t),
      text: (t) => {
        text.value = t;
        stop();
        build(t);
      },
      error: (m) => (status.textContent = m),
      end: () => {
        cap = null;
        mic.classList.remove('on');
        if (status.textContent === 'Listening...') status.textContent = '';
      },
    });
    if (!cap) mic.classList.remove('on');
  });
  const form = h(
    'form',
    { class: 'ai-form', onSubmit: (e) => (e.preventDefault(), text.value.trim() && build(text.value.trim())) },
    mic,
    text,
    langSel,
    h('button', { class: 'btn', type: 'submit' }, 'Make cart'),
  );
  return h(
    'div',
    {},
    note(
      supported
        ? 'Tap the mic and say the order in English, Hindi or Marathi. Only the words the browser recognises are sent; no recording is made or sent.'
        : 'This browser has no voice input (use Chrome or Edge). You can type or paste the order below.',
    ),
    form,
    status,
    out,
  );
}

// ---- UC-G13 training ------------------------------------------------------------------------------------------------------------------------------------------------------
export async function trainingTab(ctx, refresh) {
  const owner = ctx.perms.includes('ai.governance.manage');
  const items = (await api('GET', `/ai/training/items${owner ? '?includeRetired=true' : ''}`)).items;
  const answer = h('div');
  const q = h('input', { type: 'text', class: 'ai-input', placeholder: 'Ask a question, e.g. what to do if a pesticide spills', 'aria-label': 'Question' });
  async function ask(e) {
    e.preventDefault();
    if (q.value.trim().length < 2) return;
    answer.replaceChildren(h('p', { class: 'muted' }, 'Searching...'));
    try {
      const a = await api('GET', `/ai/training/ask?q=${encodeURIComponent(q.value.trim())}`);
      answer.replaceChildren(
        h('p', {}, a.message),
        ...a.passages.map((p) =>
          h('blockquote', {}, h('p', {}, p.text), h('footer', { class: 'muted small' }, `${p.title} - ${p.source} - version ${p.version}`)),
        ),
        a.summary ? note(`${a.summaryNote} ${a.summary}`) : null,
      );
    } catch (err) {
      answer.replaceChildren(h('p', { class: 'form-error' }, errText(err)));
    }
  }
  async function takeQuiz(it) {
    const z = await api('GET', `/ai/training/items/${it.id}/quiz`);
    if (!z.questions.length) return toast(z.message ?? 'No quiz for this text.', 'warn');
    const chosen = {};
    const v = await formDialog({
      title: `Quiz: ${it.title} (version ${z.version})`,
      intro: 'Pick the word that completes each sentence.',
      submitLabel: 'Submit answers',
      fields: z.questions.map((qq) => ({
        name: `q${qq.id}`,
        label: qq.prompt,
        type: 'select',
        required: true,
        options: qq.options.map((o, i) => ({ value: String(i), label: o })),
      })),
      submit: (val) => {
        for (const qq of z.questions) chosen[qq.id] = Number(val[`q${qq.id}`]);
        return api('POST', `/ai/training/items/${it.id}/quiz`, { body: { answers: z.questions.map((qq) => ({ id: qq.id, option: chosen[qq.id] })) } });
      },
    });
    if (v) toast(`${v.score} of ${v.total} right - ${v.passed ? 'passed' : 'not passed yet, read the text again'}`, v.passed ? 'ok' : 'warn');
    await refresh();
  }
  async function edit(it) {
    const v = await formDialog({
      title: it ? `Edit ${it.title}` : 'Add training text',
      intro: 'Franchise-owned text only (SOPs, product handling, safety). Answers quote it word for word; a change raises the version.',
      fields: [
        { name: 'title', label: 'Title', required: true, value: it?.title ?? '' },
        { name: 'source', label: 'Source (document and section)', required: true, value: it?.source ?? '' },
        {
          name: 'category',
          label: 'Category',
          type: 'select',
          value: it?.category ?? 'SOP',
          options: ['SOP', 'PRODUCT', 'SAFETY', 'BILLING', 'COMPLIANCE', 'OTHER'].map((c) => ({ value: c, label: c })),
        },
        { name: 'body', label: 'Text', type: 'textarea', required: true, value: it?.body ?? '', attrs: { maxlength: 20000 } },
      ],
      submit: (val) =>
        it ? api('PUT', `/ai/training/items/${it.id}`, { body: { ...val, expectedVersion: it.version } }) : api('POST', '/ai/training/items', { body: val }),
    });
    if (v) await refresh();
  }
  const done = (await api('GET', '/ai/training/completions')).items;
  return h(
    'div',
    {},
    note('Answers come only from your franchise training material, quoted with the source and version. If there is none, the assistant says so.'),
    h('form', { class: 'ai-form', onSubmit: ask }, q, h('button', { class: 'btn', type: 'submit' }, 'Ask')),
    answer,
    h('h3', {}, 'Training material'),
    owner ? h('p', {}, h('button', { class: 'btn', type: 'button', onClick: () => edit(null) }, 'Add text')) : null,
    table(
      [
        { title: 'Title', render: (r) => r.title },
        { title: 'Source', render: (r) => r.source },
        { title: 'Version', render: (r) => String(r.version) },
        { title: 'Status', render: (r) => badge(r.status.toLowerCase(), r.status === 'ACTIVE' ? 'ok' : 'off') },
        {
          title: '',
          render: (r) => [
            r.status === 'ACTIVE' ? h('button', { class: 'btn small', type: 'button', onClick: () => takeQuiz(r) }, 'Take quiz') : null,
            owner ? h('button', { class: 'btn small', type: 'button', onClick: () => edit(r) }, 'Edit') : null,
          ],
        },
      ],
      items,
      'There is no training material yet.',
    ),
    h('h3', {}, owner ? 'Quiz results (everyone)' : 'My quiz results'),
    table(
      [
        { title: 'When', render: (r) => new Date(r.completedAt).toLocaleString() },
        { title: 'Text', render: (r) => `${r.title} (v${r.itemVersion})` },
        { title: 'Score', render: (r) => `${r.score}/${r.total}` },
        { title: 'Result', render: (r) => badge(r.passed ? 'passed' : 'not passed', r.passed ? 'ok' : 'warn') },
      ],
      done,
      'No quizzes taken yet.',
    ),
  );
}

// ---- UC-G16 shelf check ------------------------------------------------------------------------------------------------------------------------------------------------
const FLAG = {
  MATCH: ['matches', 'ok'],
  SHORT: ['less than system', 'bad'],
  OVER: ['more than system', 'warn'],
  LOW_CONFIDENCE: ['not sure', 'off'],
  NOT_SEEN: ['not seen', 'off'],
  UNMATCHED: ['not in stock list', 'off'],
};

export async function shelfTab(ctx, refresh) {
  const warehouses = ((await api('GET', '/warehouses').catch(() => ({ items: [] }))).items ?? []).filter((w) => w.active !== false);
  const sel = h('select', { 'aria-label': 'Warehouse' }, ...warehouses.map((w) => h('option', { value: w.id }, w.name ?? w.code)));
  const file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', capture: 'environment', 'aria-label': 'Photo of the shelf' });
  const result = h('div');
  const canCount = ctx.perms.includes('inventory.adjust.create');
  const show = (c) =>
    result.replaceChildren(
      note(`Checked ${new Date(c.createdAt).toLocaleString()}. An estimate from a photo, not a count. Stock has NOT been changed.`),
      table(
        [
          { title: 'Product', render: (r) => r.name },
          { title: 'Photo shows', render: (r) => (r.estimated === null ? '-' : String(r.estimated)) },
          { title: 'System', render: (r) => (r.systemQty === null ? '-' : String(r.systemQty)) },
          { title: 'Difference', render: (r) => (r.variance === null ? '-' : String(r.variance)) },
          { title: 'Confidence', render: (r) => (r.confidence === null ? '-' : `${Math.round(r.confidence * 100)}%`) },
          { title: '', render: (r) => badge(...(FLAG[r.flag] ?? [r.flag, 'off'])) },
        ],
        c.rows,
        'Nothing was recognised in the photo.',
        { tools: false },
      ),
      canCount && c.countCandidates?.length && !c.countId
        ? h(
            'button',
            {
              class: 'btn',
              type: 'button',
              onClick: async () => {
                try {
                  const d = await api('POST', `/ai/shelf-check/${c.id}/count-draft`);
                  toast(`Stock count ${d.number} opened. Count the goods and submit it under Inventory.`);
                  await refresh();
                } catch (e) {
                  toast(errText(e), 'warn');
                }
              },
            },
            `Open a stock count for ${c.countCandidates.length} product(s)`,
          )
        : null,
    );
  async function send(e) {
    e.preventDefault();
    const f = file.files?.[0];
    if (!f) return toast('Choose a photo first.', 'warn');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(f.type)) return toast('Use a JPEG, PNG or WebP photo.', 'warn');
    if (f.size > 4 * 1024 * 1024) return toast('The photo is larger than 4 MB. Take it at a lower resolution.', 'warn');
    const b64 = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(',')[1]);
      r.onerror = () => rej(new Error('The photo could not be read'));
      r.readAsDataURL(f);
    });
    result.replaceChildren(h('p', { class: 'muted' }, 'Reading the photo...'));
    try {
      show(await api('POST', '/ai/shelf-check', { body: { warehouseId: sel.value, image: b64, mediaType: f.type } }));
    } catch (err) {
      result.replaceChildren(h('p', { class: 'form-error' }, err.status === 503 ? 'The photo reader is not set up on this server.' : errText(err)));
    }
  }
  const recent = (await api('GET', '/ai/shelf-check')).items;
  return h(
    'div',
    {},
    note(
      'Take a photo of one shelf or rack. The assistant estimates how many of each product it sees and compares that with the system stock. It is a suggestion: nothing is adjusted.',
    ),
    h('form', { class: 'ai-form', onSubmit: send }, sel, file, h('button', { class: 'btn', type: 'submit' }, 'Check shelf')),
    result,
    h('h3', {}, 'Recent checks'),
    table(
      [
        { title: 'When', render: (c) => new Date(c.createdAt).toLocaleString() },
        { title: 'Products', render: (c) => String(c.rows.length) },
        { title: 'Differences', render: (c) => String(c.rows.filter((r) => r.flag === 'SHORT' || r.flag === 'OVER').length) },
        { title: 'Stock count', render: (c) => (c.countId ? 'opened' : '-') },
        { title: '', render: (c) => h('button', { class: 'btn small', type: 'button', onClick: () => show(c) }, 'Show') },
      ],
      recent,
      'No shelf checks yet.',
    ),
  );
}
