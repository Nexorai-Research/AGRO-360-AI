// Application observability, browser side: reports which screens a person opens, how long they took to appear, and the script errors they hit, so a franchise administrator
// (and the platform operator) can see how the application is really used. The server takes the person and the franchise from the sign-in token, never from what is sent here.
// Nothing typed by the user is sent: only the screen's path (no query), a short error text, a duration and a random visit id. Reporting is best effort and silent: it never
// shows an error, never blocks a screen and stops by itself when the API is unreachable.
import { api } from './api.js';

const FLUSH_MS = 8000;
const MAX_QUEUE = 60;
const SLOW_SCREEN_MS = 2500;
const MAX_ERRORS_PER_MINUTE = 10;

let queue = [];
let timer = null;
let on = false;
let failures = 0;
let errorWindow = { at: 0, n: 0 };
let session = '';

const surface = () => {
  try {
    const mobile = navigator.userAgentData?.mobile ?? /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
    return mobile || matchMedia('(display-mode: standalone)').matches ? 'MOBILE' : 'WEB';
  } catch {
    return 'WEB';
  }
};

function visitId() {
  try {
    let v = sessionStorage.getItem('agro360.visit');
    if (!v) {
      v = crypto.randomUUID().replaceAll('-', '').slice(0, 24);
      sessionStorage.setItem('agro360.visit', v);
    }
    return v;
  } catch {
    return crypto.randomUUID().replaceAll('-', '').slice(0, 24);
  }
}

function push(e) {
  if (!on) return;
  if (queue.length >= MAX_QUEUE) queue.shift();
  queue.push({ ...e, surface: surface(), session, at: new Date().toISOString() });
}

async function flush() {
  if (!on || queue.length === 0) return;
  const events = queue.splice(0, 50);
  try {
    await api('POST', '/observability/events', { body: { events } });
    failures = 0;
  } catch {
    // the events are dropped, not retried forever; after a few failures in a row reporting pauses until the next sign-in
    if (++failures >= 5) stop();
  }
}

/** The path of a screen as shown in the address bar, without any sub-id: `#/customers/<id>` is the customers screen. */
const screenOf = (hash) => `/${hash.replace(/^#\/?/, '').split('/')[0].split('?')[0] || 'home'}`;

/** A screen finished loading (or failed to). `ms` is how long it took from the click to the content. */
export function trackScreen(hash, ms, failed = false) {
  const slow = ms >= SLOW_SCREEN_MS;
  push({
    type: failed ? 'ERROR' : slow ? 'SLOW' : 'PAGE_VIEW',
    route: screenOf(hash),
    durationMs: Math.round(ms),
    message: failed ? 'screen failed to load' : slow ? 'screen was slow to appear' : undefined,
  });
}

/** A named thing the person did that is worth knowing about (for example a report exported). Keep the name generic: no customer names, no amounts. */
export function trackAction(name, route = screenOf(location.hash)) {
  push({ type: 'ACTION', route, message: String(name).slice(0, 80) });
}

function onError(message, where) {
  const now = Date.now();
  if (now - errorWindow.at > 60_000) errorWindow = { at: now, n: 0 };
  if (++errorWindow.n > MAX_ERRORS_PER_MINUTE) return; // an error in a loop must not flood the report
  push({ type: 'ERROR', route: screenOf(location.hash), message: `${where}: ${String(message ?? 'error').slice(0, 200)}` });
}

function stop() {
  on = false;
  queue = [];
  if (timer) clearInterval(timer);
  timer = null;
}

let wired = false;
/** Starts reporting for the signed-in franchise user. Safe to call again after a language change (it does nothing twice). */
export function startTelemetry() {
  if (on) return;
  on = true;
  failures = 0;
  session = visitId();
  timer = setInterval(() => void flush(), FLUSH_MS);
  if (!wired) {
    wired = true;
    window.addEventListener('error', (e) => onError(e.message, 'script'));
    window.addEventListener('unhandledrejection', (e) => onError(e.reason?.message ?? e.reason, 'promise'));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void flush();
    });
  }
}
