// Which files a picker takes, read from its `accept` list the way the browser reads it: ".csv" is matched against the file's name, "text/csv" or "image/*" against the type
// the browser reports. Either is enough, because that type differs between computers (Windows with Excel calls a CSV "application/vnd.ms-excel"). The server checks the bytes.
const rules = (accept) =>
  String(accept || '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

export function fileAllowed(accept, { name = '', type = '' }) {
  const list = rules(accept);
  const n = name.toLowerCase();
  const t = type.toLowerCase();
  return (
    !list.length ||
    list.some((r) => {
      if (r.startsWith('.')) return n.endsWith(r);
      if (r.endsWith('/*')) return t.startsWith(r.slice(0, -1));
      return t === r;
    })
  );
}

const MIME_NAMES = { 'application/pdf': 'PDF', 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WEBP', 'text/csv': 'CSV' };

/** "PDF/CSV/JPG" for the refusal message. One word with no spaces, so the translator keeps it whole as the value of the phrase. */
export const allowedNames = (accept) => [...new Set(rules(accept).map((r) => MIME_NAMES[r] ?? r.replace(/^\./, '').toUpperCase()))].join('/');
