// The browser's month box writes "November, 2026" in its own way. A drop-down beside it shows months as MM/YYYY, like the dates; the original input stays
// (hidden) and keeps its value, so the screens that read it work as before (AUX-003).

const pad = (n) => String(n).padStart(2, '0');
const index = (ym) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
const fromIndex = (i) => `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;

/** Months to offer, newest first: three years back to one year ahead of `today`, inside min / max, always including the chosen one. Pure. */
export function monthChoices({ today, min = '', max = '', value = '' }) {
  const lo = min ? index(min) : index(today) - 36;
  const hi = max ? index(max) : index(today) + 12;
  const out = [];
  for (let i = hi; i >= lo; i -= 1) out.push(fromIndex(i));
  if (value && !out.includes(value)) out.push(value);
  return out.map((v) => [v, `${v.slice(5, 7)}/${v.slice(0, 4)}`]);
}

function enhance(input) {
  input.dataset.monthSelect = '1';
  const doc = input.ownerDocument;
  const select = doc.createElement('select');
  select.className = 'month-select';
  select.setAttribute('aria-label', input.getAttribute('aria-label') || 'Month');
  const now = new Date();
  const add = (value, text) => {
    const o = doc.createElement('option');
    o.value = value;
    o.textContent = text;
    select.append(o);
  };
  if (!input.value) add('', 'Any month');
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  for (const [value, text] of monthChoices({ today, min: input.min, max: input.max, value: input.value })) add(value, text);
  select.value = input.value;
  select.addEventListener('change', () => {
    input.value = select.value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  input.addEventListener('change', () => (select.value = input.value));
  input.hidden = true;
  input.after(select);
}

/** Watches `root` and gives every month box on a screen its MM/YYYY drop-down. Dialogs keep the browser's own box (their required-field checks use it). */
export function watchMonthInputs(root) {
  const scan = () => {
    for (const input of root.querySelectorAll('main input[type="month"]:not([data-month-select])')) if (!input.closest('dialog')) enhance(input);
  };
  scan();
  const mo = new MutationObserver(scan);
  mo.observe(root, { childList: true, subtree: true });
  return () => mo.disconnect();
}
