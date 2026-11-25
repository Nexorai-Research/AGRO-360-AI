// Formal line icons (24x24, 2px stroke, drawn with currentColor so they follow the text colour in both themes).
// Built with createElementNS and attributes only: no inline styles and no raw HTML, as the page CSP and the source-safety test require.
const NS = 'http://www.w3.org/2000/svg';

const P = (d, extra = {}) => ['path', { d, ...extra }];
const C = (cx, cy, r) => ['circle', { cx, cy, r }];
const R = (x, y, width, height, rx = 0) => ['rect', { x, y, width, height, rx }];

const SHAPES = {
  camera: [P('M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z'), C(12, 13, 4)],
  home: [P('M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z')],
  user: [C(12, 8, 4), P('M4 21a8 8 0 0 1 16 0')],
  users: [P('M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2'), C(9, 7, 4), P('M22 21v-2a4 4 0 0 0-3-3.87'), P('M16 3.13a4 4 0 0 1 0 7.75')],
  shield: [P('M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z')],
  lock: [R(5, 11, 14, 10, 2), P('M8 11V7a4 4 0 0 1 8 0v4')],
  file: [P('M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z'), P('M14 3v5h5'), P('M9 13h6'), P('M9 17h6')],
  package: [P('M21 8l-9-5-9 5v8l9 5 9-5z'), P('M3 8l9 5 9-5'), P('M12 13v8')],
  building: [P('M3 21V9l9-5 9 5v12'), P('M9 21v-6h6v6')],
  cart: [C(9, 20, 1), C(18, 20, 1), P('M2 3h3l2.7 12.4a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.5L21 7H6')],
  receipt: [P('M6 3h12v18l-3-2-3 2-3-2-3 2z'), P('M9 8h6'), P('M9 12h6')],
  sprout: [P('M12 21v-8'), P('M12 13c0-4 3-6 7-6 0 4-3 6-7 6z'), P('M12 16c0-3-2-5-6-5 0 3 2 5 6 5z')],
  wallet: [R(3, 6, 18, 13, 2), P('M3 10h18'), P('M16 14.5h2')],
  message: [P('M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z')],
  map: [P('M9 4 3 6v14l6-2 6 2 6-2V4l-6 2z'), P('M9 4v14'), P('M15 6v14')],
  wrench: [P('M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-.5-.5-2.5z')],
  heart: [P('M12 21s-8-5-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 6-8 11-8 11z')],
  download: [P('M12 3v12'), P('M7 10l5 5 5-5'), P('M4 21h16')],
  sliders: [P('M4 21v-7'), P('M4 10V3'), P('M12 21v-9'), P('M12 8V3'), P('M20 21v-5'), P('M20 12V3'), P('M1 14h6'), P('M9 8h6'), P('M17 16h6')],
  store: [P('M3 9l1.5-5h15L21 9'), P('M3 9v11h18V9'), P('M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0'), P('M9 20v-6h6v6')],
  clipboard: [R(8, 2, 8, 4, 1), P('M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2')],
  maximize: [P('M8 3H5a2 2 0 0 0-2 2v3'), P('M21 8V5a2 2 0 0 0-2-2h-3'), P('M3 16v3a2 2 0 0 0 2 2h3'), P('M16 21h3a2 2 0 0 0 2-2v-3')],
  contrast: [C(12, 12, 9), P('M12 3a9 9 0 0 1 0 18z', { fill: 'currentColor' })],
  power: [P('M12 2v10'), P('M18.4 6.6a9 9 0 1 1-12.8 0')],
  'chevron-up': [P('M6 15l6-6 6 6')],
  'chevron-down': [P('M6 9l6 6 6-6')],
  alert: [P('M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z'), P('M12 9v4'), P('M12 17h.01')],
  truck: [P('M1 3h15v13H1z'), P('M16 8h4l3 3v5h-7z'), C(5.5, 18.5, 2.5), C(18.5, 18.5, 2.5)],
  calendar: [R(3, 4, 18, 18, 2), P('M16 2v4'), P('M8 2v4'), P('M3 10h18')],
  refresh: [P('M21 12a9 9 0 1 1-3-6.7'), P('M21 3v6h-6')],
  search: [C(11, 11, 7), P('M21 21l-4.3-4.3')],
  calculator: [
    R(5, 2, 14, 20, 2),
    R(8, 5, 8, 4, 0.5),
    P('M8.5 13h.01'),
    P('M12 13h.01'),
    P('M15.5 13h.01'),
    P('M8.5 17h.01'),
    P('M12 17h.01'),
    P('M15.5 17h.01'),
  ],
  rupee: [P('M6 3h12'), P('M6 8h12'), P('M6 13l8.5 8'), P('M6 13h3a4 4 0 0 0 0-8')],
  circle: [C(12, 12, 8)],
  mic: [R(9, 2, 6, 12, 3), P('M5 11a7 7 0 0 0 14 0'), P('M12 18v4'), P('M8 22h8')],
  send: [P('M22 2 11 13'), P('M22 2l-7 20-4-9-9-4z')],
  sparkle: [P('M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z'), P('M19 16l.7 1.8L21.5 18.5l-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z')],
  volume: [P('M11 5 6 9H3v6h3l5 4z'), P('M15.5 8.5a5 5 0 0 1 0 7'), P('M18.5 5.5a9 9 0 0 1 0 13')],
  'volume-off': [P('M11 5 6 9H3v6h3l5 4z'), P('M22 9l-6 6'), P('M16 9l6 6')],
  x: [P('M18 6 6 18'), P('M6 6l12 12')],
  activity: [P('M3 12h4l3-8 4 16 3-8h4')],
  eye: [P('M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z'), C(12, 12, 3)],
  edit: [P('M12 20h9'), P('M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z')],
  trash: [P('M3 6h18'), P('M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2'), P('M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6'), P('M10 11v6'), P('M14 11v6')],
  history: [P('M3 12a9 9 0 1 0 3-6.7'), P('M3 3v6h6'), P('M12 7v5l3 2')],
  replace: [P('M17 1l4 4-4 4'), P('M3 11V9a4 4 0 0 1 4-4h14'), P('M7 23l-4-4 4-4'), P('M21 13v2a4 4 0 0 1-4 4H3')],
  restore: [P('M1 4v6h6'), P('M3.5 15a9 9 0 1 0 2.1-9.4L1 10')],
  ban: [C(12, 12, 9), P('M5.6 5.6l12.8 12.8')],
  'check-circle': [C(12, 12, 9), P('M8 12.5l2.7 2.7L16 9.5')],
  'alert-circle': [C(12, 12, 9), P('M12 8v5'), P('M12 16.5h.01')],
};

/** An inline SVG icon by name; an unknown name gives an empty icon, never an error. */
export function ico(name, cls = 'ico') {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const [tag, attrs] of SHAPES[name] ?? []) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    svg.append(el);
  }
  return svg;
}
