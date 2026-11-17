// Plain-language notices about what the voice and camera features need, shown in the assistant panel before the person hits a dead end.
// Pure: the browser facts are passed in, so every case is tested without a browser.

/**
 * facts: { secure: bool (page is HTTPS or localhost), speechInput: bool, speechOutput: bool, mic: bool (getUserMedia exists), camera: bool }
 * Returns a list of { id, level: 'warn'|'info', text } (empty when everything is fine).
 */
export function readiness(facts) {
  const out = [];
  if (!facts.secure) {
    out.push({ id: 'https', level: 'warn', text: 'Voice and camera work only on a secure (https) page. Open the app from its https address.' });
    return out; // nothing else matters until the page is secure
  }
  if (!facts.speechInput) out.push({ id: 'stt', level: 'info', text: 'Voice input needs Chrome or Edge. You can still type.' });
  if (!facts.speechOutput) out.push({ id: 'tts', level: 'info', text: 'This browser cannot read replies aloud. Replies stay on screen.' });
  if (!facts.camera) out.push({ id: 'camera', level: 'info', text: 'This browser has no camera access, so AR mode is not available.' });
  return out;
}

/** Message for a microphone or camera permission that the person has refused, from the Permissions API state ('granted' | 'prompt' | 'denied'). */
export function permissionNotice(kind, state) {
  if (state !== 'denied') return null;
  const what = kind === 'camera' ? 'The camera' : 'The microphone';
  return `${what} is blocked for this site. Click the lock icon in the address bar, allow it, then try again.`;
}

/** The facts from the real browser. */
export function browserFacts(win) {
  const media = Boolean(win.navigator?.mediaDevices?.getUserMedia);
  return {
    secure: Boolean(win.isSecureContext),
    speechInput: Boolean(win.SpeechRecognition ?? win.webkitSpeechRecognition),
    speechOutput: 'speechSynthesis' in win,
    mic: media,
    camera: media,
  };
}

/** Asks the Permissions API (where it exists) and resolves 'granted' | 'prompt' | 'denied' | 'unknown'. */
export async function permissionState(nav, name) {
  try {
    return (await nav.permissions.query({ name })).state;
  } catch {
    return 'unknown'; // Safari and some browsers cannot be asked
  }
}
