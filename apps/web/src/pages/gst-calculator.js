// GST calculator: a pop-up in the middle of the screen, opened from the calculator button beside the theme button in the header. Add GST to an amount, or take it out of a
// GST-inclusive amount. It works on the screen only and reads or writes no business data; the button is shown only to a person who holds the permission tax.gst_calculator.use.
import { GST_RATES, calcGst } from '../gst-calc.js';
import { h, money } from '../ui.js';

const rupee = (n) => `₹ ${money(n)}`;
const rateLabel = (r) => `${String(Number(r))}%`;

export function openGstCalculator() {
  if (document.querySelector('dialog.gst-calc')) return; // already open
  const amount = h('input', { type: 'text', inputmode: 'decimal', id: 'gst-amount', autocomplete: 'off', placeholder: '0.00', maxlength: 15 });
  const mode = h('select', { id: 'gst-mode' }, h('option', { value: 'add' }, 'Add GST'), h('option', { value: 'remove' }, 'Remove GST'));
  const rate = h(
    'select',
    { id: 'gst-rate' },
    h('option', { value: '' }, 'Select GST rate'),
    GST_RATES.map((r) => h('option', { value: r }, rateLabel(r))),
  );
  const custom = h('input', { type: 'text', inputmode: 'decimal', id: 'gst-custom', autocomplete: 'off', placeholder: 'e.g. 7.5', maxlength: 6 });
  const amountErr = h('small', { class: 'form-error', role: 'alert' });
  const rateErr = h('small', { class: 'form-error', role: 'alert' });
  const clearBtn = h('button', { type: 'button', class: 'btn' }, 'Clear');

  const tile = (title) => {
    const value = h('div', { class: 'kpi-value' }, '-');
    const note = h('div', { class: 'kpi-note muted small' });
    return { el: h('div', { class: 'kpi-card' }, h('div', { class: 'kpi-title' }, title), value, note), value, note };
  };
  const tAmount = tile('Amount');
  const tRate = tile('GST %');
  const tGst = tile('GST Amount');
  const tNet = tile('Net Amount');

  const effectiveRate = () => (custom.value.trim() !== '' ? custom.value.trim() : rate.value);

  function draw() {
    const remove = mode.value === 'remove';
    const rt = effectiveRate();
    const res = calcGst(amount.value, rt, mode.value);
    amountErr.textContent = res.error === 'amount' ? res.message : '';
    rateErr.textContent = res.error === 'rate' ? res.message : '';
    tAmount.note.textContent = remove ? 'Incl. GST' : 'Before GST';
    tNet.note.textContent = remove ? 'Amount - GST' : 'Amount + GST';
    if (res.empty || res.error) {
      tAmount.value.textContent = res.error === 'amount' || amount.value.trim() === '' ? '-' : rupee(amount.value);
      tRate.value.textContent = rt !== '' && res.error !== 'rate' ? rateLabel(rt) : '-';
      tGst.value.textContent = '-';
      tNet.value.textContent = '-';
      return;
    }
    tAmount.value.textContent = rupee(remove ? res.total : res.net);
    tRate.value.textContent = rateLabel(rt);
    tGst.value.textContent = rupee(res.gst);
    tNet.value.textContent = rupee(remove ? res.net : res.total);
  }

  amount.addEventListener('input', draw);
  mode.addEventListener('change', draw);
  rate.addEventListener('change', () => {
    if (rate.value !== '') custom.value = ''; // one rate at a time: choosing from the list clears the custom rate
    draw();
  });
  custom.addEventListener('input', () => {
    if (custom.value.trim() !== '') rate.value = '';
    draw();
  });
  clearBtn.addEventListener('click', () => {
    amount.value = '';
    custom.value = '';
    rate.value = '';
    mode.value = 'add';
    draw();
    amount.focus();
  });

  const field = (label, control, err) => h('label', { class: 'field' }, h('span', {}, label), control, err);
  const dlg = h('dialog', { class: 'modal gst-calc', 'aria-label': 'GST calculator' });
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  dlg.append(
    h('h2', {}, 'GST calculator'),
    h('p', { class: 'muted small' }, 'Add GST to an amount or take it out of a GST-inclusive amount. Nothing is saved.'),
    h(
      'div',
      { class: 'grid2' },
      field('Amount (₹)', amount, amountErr),
      field('Select', mode),
      field('Select GST rate', rate),
      field('Custom GST rate (%)', custom, rateErr),
    ),
    h('div', { class: 'kpi-grid', 'aria-live': 'polite' }, tAmount.el, tRate.el, tGst.el, tNet.el),
    h('div', { class: 'actions' }, clearBtn, h('button', { type: 'button', class: 'btn primary', onClick: close }, 'Close')),
  );
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) close(); // a click on the dimmed background closes it
  });
  document.body.append(dlg);
  dlg.showModal();
  draw();
  amount.focus();
}
