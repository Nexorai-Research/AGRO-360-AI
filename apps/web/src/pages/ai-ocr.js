// M15 'Documents' tab: UC-266 supplier invoice to a DRAFT bill, UC-G10 document classification, UC-G09 product label scan. The screen only shows and sends: the API reads the file, validates it and
// keeps the original; every field shows how sure the reader was (amber = check it), a person corrects and confirms, and nothing is posted, filed or created in the catalogue without that.
import { api } from '../api.js';
import { badge, fileToBase64, h, table, toast } from '../ui.js';

const note = (text) => h('p', { class: 'muted small' }, text);
const errText = (e) => e?.problem?.detail ?? e?.problem?.title ?? e?.message ?? 'Something went wrong';
const KINDS = { PURCHASE_BILL: 'Supplier invoice', LABEL: 'Product label', CLASSIFY: 'Any document' };
const PATH = { PURCHASE_BILL: '/ai/ocr/purchase-bill', LABEL: '/ai/ocr/label', CLASSIFY: '/ai/ocr/classify' };
const CLASSES = ['PURCHASE_INVOICE', 'DELIVERY_CHALLAN', 'LICENCE', 'GST_CERTIFICATE', 'KYC', 'OTHER'];
const ST = { REVIEW: 'warn', CONFIRMED: 'ok', REJECTED: 'off' };
const INVOICE_HEADER = [
  ['supplierName', 'Supplier'],
  ['supplierGstin', 'Supplier GSTIN'],
  ['invoiceNo', 'Invoice no'],
  ['invoiceDate', 'Invoice date'],
  ['subtotal', 'Subtotal'],
  ['taxTotal', 'Tax total'],
  ['total', 'Total'],
];
const LINE_COLS = [
  ['description', 'Item'],
  ['hsn', 'HSN'],
  ['qty', 'Qty'],
  ['unit', 'Unit'],
  ['rate', 'Rate'],
  ['taxPct', 'Tax %'],
  ['amount', 'Amount'],
];
const LABEL_FIELDS = [
  ['productName', 'Product name'],
  ['brand', 'Brand'],
  ['manufacturer', 'Manufacturer'],
  ['batchNo', 'Batch'],
  ['mfgDate', 'Mfg date'],
  ['expiryDate', 'Expiry date'],
  ['composition', 'Composition'],
  ['packSize', 'Pack size'],
  ['mrp', 'MRP'],
  ['registrationNo', 'CIB&RC registration'],
  ['licenceNo', 'Licence no'],
];
const conf = (f) => badge(f?.value ? `${Math.round((f.confidence ?? 0) * 100)}%` : 'not read', f?.value && f.confidence >= 0.8 ? 'ok' : 'warn');

export async function ocrTab() {
  const branches = (await api('GET', '/branches')).items;
  let kind = 'PURCHASE_BILL';
  const host = h('div', {});
  const panel = h('div', {});

  const kindSel = h(
    'select',
    { onChange: (e) => (kind = e.target.value) },
    Object.entries(KINDS).map(([v, l]) => h('option', { value: v }, l)),
  );
  const branchSel = h(
    'select',
    {},
    branches.map((b) => h('option', { value: b.id }, b.name)),
  );
  const file = h('input', { type: 'file', accept: 'application/pdf,image/png,image/jpeg' });
  async function send(e) {
    e.preventDefault();
    const f = file.files?.[0];
    if (!f) return toast('Choose a file first.', 'warn');
    if (f.size > 4 * 1024 * 1024) return toast('The file is larger than 4 MB.', 'warn');
    panel.replaceChildren(h('p', { class: 'muted' }, 'Reading the document...'));
    try {
      const r = await api('POST', PATH[kind], { body: { filename: f.name, contentBase64: await fileToBase64(f), branchId: branchSel.value } });
      if (r.duplicate) toast('This file was already read; showing the earlier result.', 'warn');
      await open(r.document.id);
      await list();
    } catch (err) {
      panel.replaceChildren(h('p', { class: 'form-error' }, err.status === 503 ? 'The document reader is not set up on this server.' : errText(err)));
    }
  }

  const listHost = h('div', {});
  async function list() {
    const items = (await api('GET', '/ai/ocr/documents')).items;
    listHost.replaceChildren(
      h('h3', {}, 'Recent documents'),
      table(
        [
          { title: 'When', render: (d) => new Date(d.createdAt).toLocaleString() },
          { title: 'Kind', render: (d) => KINDS[d.kind] },
          { title: 'File', render: (d) => d.filename },
          { title: 'Status', render: (d) => badge(d.status.toLowerCase(), ST[d.status]) },
          { title: 'Checks', render: (d) => (d.validation.issues.length ? `${d.validation.issues.length} to check` : 'clean') },
          {
            title: '',
            render: (d) => h('button', { class: 'btn small', type: 'button', onClick: () => open(d.id) }, d.status === 'REVIEW' ? 'Review' : 'View'),
          },
        ],
        items,
        'No documents read yet.',
      ),
    );
  }

  async function open(id, supplierId) {
    const r = await api('GET', `/ai/ocr/documents/${id}${supplierId ? `?supplierId=${supplierId}` : ''}`);
    const d = r.document;
    const editable = d.status === 'REVIEW';
    const inputs = {}; // header field -> input
    const lineInputs = []; // [{ key -> input }]
    const picks = []; // receipt line select per invoice line
    let supplierSel = null;
    let catSel = null;

    const fieldRow = ([k, label]) => {
      const f = d.extracted.fields[k];
      inputs[k] = h('input', { value: f?.value ?? '', disabled: !editable, class: f?.value && f.confidence >= 0.8 ? '' : 'needs-check' });
      return h('tr', {}, h('th', {}, label), h('td', {}, inputs[k]), h('td', {}, conf(f)));
    };
    const issues = d.validation.issues.length
      ? h(
          'ul',
          { class: 'small' },
          d.validation.issues.map((i) =>
            h('li', { class: i.severity === 'ERROR' ? 'form-error' : 'muted' }, `${i.severity === 'ERROR' ? 'Error' : 'Check'}: ${i.message}`),
          ),
        )
      : h('p', { class: 'muted small' }, 'No problems found. Check the values against the document anyway.');

    const body = [
      h('h3', {}, `${KINDS[d.kind]}: ${d.filename}`),
      note(`Read by ${d.provider}. The original is kept in the document library until ${d.retainUntil} (8 years).`),
      issues,
    ];

    if (d.kind === 'CLASSIFY') {
      catSel = h(
        'select',
        { disabled: !editable },
        CLASSES.map((c) =>
          h('option', { value: c, selected: c === (d.result?.category ?? d.suggestion?.category) || null }, c.replaceAll('_', ' ').toLowerCase()),
        ),
      );
      body.push(
        h(
          'p',
          {},
          `Suggested: ${String(d.suggestion?.category ?? 'OTHER')
            .replaceAll('_', ' ')
            .toLowerCase()} (${Math.round((d.suggestion?.confidence ?? 0) * 100)}% sure). ${d.suggestion?.reason ?? ''}`,
        ),
        note('Nothing is filed until you confirm. Pick the right category if the suggestion is wrong.'),
        catSel,
      );
    } else {
      const defs = d.kind === 'PURCHASE_BILL' ? INVOICE_HEADER : LABEL_FIELDS;
      body.push(h('table', { class: 'facts-table' }, h('tbody', {}, defs.map(fieldRow))));
    }

    if (d.kind === 'PURCHASE_BILL') {
      const p = r.purchase;
      const suppliers = editable ? (await api('GET', '/suppliers?limit=200')).items : [];
      supplierSel = h('select', { disabled: !editable, onChange: (e) => open(id, e.target.value || undefined) }, [
        h('option', { value: '' }, 'Choose the supplier...'),
        ...suppliers.map((s) => h('option', { value: s.id, selected: s.id === p.supplier?.id || null }, s.name)),
      ]);
      body.push(
        h('h4', {}, 'Supplier'),
        p.supplier ? note(`Matched by GSTIN: ${p.supplier.name}.`) : note('No supplier matched the GSTIN. Choose one.'),
        supplierSel,
        p.duplicateBillId ? h('p', { class: 'form-error' }, 'A bill with this invoice number is already entered for this supplier.') : null,
        h('h4', {}, 'Lines'),
        note('Match each invoice line to the goods receipt it is for. The bill is saved as a DRAFT; you post it in Purchases.'),
      );
      const rows = d.extracted.lines.map((l, i) => {
        const cells = {};
        lineInputs[i] = cells;
        const guess = p.matches.find((m) => m.line === i)?.suggestion;
        picks[i] = h('select', { disabled: !editable }, [
          h('option', { value: '' }, 'Choose the receipt line...'),
          ...p.candidates.map((c) =>
            h('option', { value: c.grnLineId, selected: c.grnLineId === guess?.grnLineId || null }, `${c.grnNumber} ${c.productName} (${c.unbilledQty} left)`),
          ),
        ]);
        return h(
          'tr',
          {},
          LINE_COLS.map(([k]) => {
            cells[k] = h('input', {
              value: l[k]?.value ?? '',
              disabled: !editable,
              size: k === 'description' ? 22 : 7,
              class: l[k]?.value && l[k].confidence >= 0.8 ? '' : 'needs-check',
            });
            return h('td', {}, cells[k]);
          }),
          h('td', {}, picks[i]),
        );
      });
      body.push(h('table', {}, h('thead', {}, h('tr', {}, [...LINE_COLS.map(([, t]) => h('th', {}, t)), h('th', {}, 'Receipt line')])), h('tbody', {}, rows)));
    }

    if (d.kind === 'LABEL' && (r.productDraft || d.result?.productDraft)) {
      const pd = d.result?.productDraft ?? r.productDraft;
      body.push(
        h('h4', {}, 'Prefilled product form'),
        h('pre', { class: 'small' }, JSON.stringify(pd, null, 2)),
        note('Nothing is created in the catalogue. Open Products > New product and copy these values.'),
      );
    }
    if (d.status === 'CONFIRMED' && d.result?.billId) body.push(h('p', {}, 'A draft bill was created. Open Purchases to check and post it.'));

    const collect = () => {
      const edits = { expectedVersion: d.version, fields: {} };
      for (const [k, el] of Object.entries(inputs)) if (el.value.trim() !== (d.extracted.fields[k]?.value ?? '')) edits.fields[k] = el.value.trim() || null;
      if (d.kind === 'PURCHASE_BILL')
        edits.lines = lineInputs.map((c, i) =>
          Object.fromEntries(LINE_COLS.map(([k]) => [k, c[k].value.trim() || null]).filter(([k, v]) => v !== (d.extracted.lines[i][k]?.value ?? null))),
        );
      return edits;
    };
    const run = async (fn) => {
      try {
        await fn();
      } catch (e) {
        const fields = e?.problem?.errors;
        toast(fields?.length ? fields.map((x) => x.message).join(' / ') : errText(e), 'warn');
      }
    };
    if (editable) {
      const save = h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onClick: () =>
            run(async () => {
              await api('PUT', `/ai/ocr/documents/${id}/review`, { body: { ...collect(), ...(supplierSel?.value ? { supplierId: supplierSel.value } : {}) } });
              await open(id);
              await list();
            }),
        },
        'Save corrections',
      );
      const confirm = h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          onClick: () =>
            run(async () => {
              let version = d.version;
              if (d.kind !== 'CLASSIFY') {
                const hasEdits = Object.keys(collect().fields).length > 0 || (collect().lines ?? []).some((l) => Object.keys(l).length > 0);
                if (hasEdits)
                  version = (
                    await api('PUT', `/ai/ocr/documents/${id}/review`, {
                      body: { ...collect(), ...(supplierSel?.value ? { supplierId: supplierSel.value } : {}) },
                    })
                  ).version;
              }
              const b = { expectedVersion: version };
              if (d.kind === 'CLASSIFY') b.category = catSel.value;
              if (d.kind === 'PURCHASE_BILL') {
                b.supplierId = supplierSel.value;
                b.lines = picks.map((s, i) => ({ line: i, grnLineId: s.value }));
              }
              await api('POST', `/ai/ocr/documents/${id}/confirm`, { body: b });
              toast(
                d.kind === 'PURCHASE_BILL'
                  ? 'Draft bill created. Post it in Purchases.'
                  : d.kind === 'CLASSIFY'
                    ? 'Filed in the document library.'
                    : 'Product form prefilled.',
              );
              await open(id);
              await list();
            }),
        },
        d.kind === 'PURCHASE_BILL' ? 'Create draft bill' : d.kind === 'CLASSIFY' ? 'File in library' : 'Confirm label',
      );
      const reject = h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onClick: () =>
            run(async () => {
              await api('POST', `/ai/ocr/documents/${id}/reject`, { body: { expectedVersion: d.version } });
              await open(id);
              await list();
            }),
        },
        'Reject',
      );
      body.push(h('div', { class: 'row-actions' }, d.kind === 'CLASSIFY' ? null : save, confirm, reject));
    }
    panel.replaceChildren(...body.filter(Boolean));
  }
  host.append(
    note(
      'Upload a supplier invoice, a product label or any business document (PDF, PNG or JPEG, up to 4 MB). The assistant reads it and you check every value before anything is created.',
    ),
    h('form', { class: 'ai-form', onSubmit: send }, kindSel, branchSel, file, h('button', { class: 'btn', type: 'submit' }, 'Read document')),
    panel,
    listHost,
  );
  await list();
  return host;
}
