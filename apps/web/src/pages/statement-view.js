// The customer statement inside the app, as the server drew it, with a Print button. The document's styles are applied by htmlPreview, so the page's strict style policy stays in force.
import { h, htmlPreview } from '../ui.js';

export function statementViewer(html) {
  const host = h('div', { class: 'statement-host' });
  const close = () => {
    document.body.classList.remove('printing-statement');
    dlg.close();
    dlg.remove();
  };
  const print = () => {
    document.body.classList.add('printing-statement');
    window.addEventListener('afterprint', () => document.body.classList.remove('printing-statement'), { once: true });
    window.print();
  };
  const dlg = h(
    'dialog',
    { class: 'modal fullscreen statement-doc', 'aria-label': 'Customer statement' },
    h(
      'div',
      { class: 'drill-head statement-bar' },
      h('button', { type: 'button', class: 'btn small', onClick: close }, 'Close'),
      h('button', { type: 'button', class: 'btn primary small', onClick: print }, 'Print'),
    ),
    host,
  );
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  document.body.append(dlg);
  htmlPreview(host, html);
  dlg.showModal();
}
