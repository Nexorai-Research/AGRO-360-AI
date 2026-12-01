// What the billing counter shows for a bill preview: the bill type in words, labelled amounts with the rupee sign, and each line's rate and amount. Pure.

const DOC = { BILL_OF_SUPPLY: 'Bill of supply', TAX_INVOICE: 'Tax invoice' };
const ROWS = [
  ['gross', 'Subtotal'],
  ['discount', 'Discount'],
  ['taxable', 'Taxable value'],
  ['cgst', 'CGST'],
  ['sgst', 'SGST'],
  ['igst', 'IGST'],
  ['roundOff', 'Round off'],
];

const grouped = (v) => Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** ₹1,234.50, or −₹1,234.50 for a negative amount. */
export const rupees = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n < 0 ? '−' : ''}₹${grouped(Math.abs(n))}`;
};

/** The bill box for a preview: heading, the non-zero amount rows (Discount shown as a deduction) and the total. */
export function billSummary(p) {
  const heading = `${
    DOC[p.docType] ??
    String(p.docType ?? '')
      .replace(/_/g, ' ')
      .toLowerCase()
  }${p.placeOfSupply ? ` · place of supply ${p.placeOfSupply}` : ''}`;
  // the taxable value is only worth a line when it differs from the subtotal less discount, or when there is tax
  const hasTax = ['cgst', 'sgst', 'igst'].some((k) => Number(p.totals?.[k]) !== 0);
  const rows = ROWS.filter(([k]) => Number(p.totals?.[k]) !== 0 && (k !== 'taxable' || hasTax)).map(([k, label]) => [
    label,
    rupees(k === 'discount' ? -Math.abs(Number(p.totals[k])) : p.totals[k]),
  ]);
  rows.push([gstLabel(p.lines), rupees(p.totals?.tax ?? ['cgst', 'sgst', 'igst'].reduce((t, k) => t + (Number(p.totals?.[k]) || 0), 0))]);
  return { heading: heading.charAt(0).toUpperCase() + heading.slice(1), rows, total: rupees(p.totals?.total) };
}

const pct = (v) => `${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;
/** "GST 5%" when every line has the same rate, "GST 5% + 18%" for a mix, "GST" when the rates are not known. */
export function gstLabel(lines) {
  const rates = [
    ...new Set(
      (lines ?? [])
        .map((l) => l?.ratePct)
        .filter((r) => r !== undefined && r !== null && r !== '')
        .map(Number),
    ),
  ].sort((a, b) => a - b);
  return rates.length ? `GST ${rates.map(pct).join(' + ')}` : 'GST';
}

/** Rate and amount of one previewed line (the amount includes the line's tax). */
export const lineFigures = (l) => ({
  rate: l ? rupees(l.unitPrice) : '—',
  amount: l ? rupees(l.total ?? Number(l.qtyBase) * Number(l.unitPrice)) : '—',
  // the GST of the line under its amount: "GST 5% · ₹4.76"
  gst: l && l.ratePct !== undefined && l.ratePct !== null ? `GST ${pct(l.ratePct)} · ${rupees(l.tax ?? 0)}` : '',
});

/** A figure written as plain money ("3,74,718.00", "-80.00") gets the rupee sign; counts and other text are left as they are (AUX-004). */
export const withRupee = (v) => {
  const s = String(v ?? '');
  const m = /^(-)?([\d,]+\.\d{2})$/.exec(s.trim());
  return m ? `${m[1] ? '−' : ''}₹${m[2]}` : v;
};
