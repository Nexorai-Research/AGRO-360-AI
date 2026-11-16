// JS contract of the native AgroWake Capacitor plugin (Kotlin: android/app/src/main/java/com/medhavya/agro360/wake/).
// The web layer must call start() only while the app is visible (Android 14+ will not let a microphone
// foreground service start from the background). On a 'wake' event the native side has already released the
// microphone; use it for speech capture, then call resume() to listen again (or stop()).

export type WakeState = 'stopped' | 'listening' | 'paused' | 'error';

export interface WakeStatus {
  state: WakeState;
  /** false when this build has no native wake word (e.g. the plain PWA) */
  available: boolean;
  /** last error code, when state is 'error' */
  error?: string;
}

export interface WakeEvent {
  /** phrase id from wake-config.mjs, e.g. HEY_AGRO */
  keyword: string;
  /** epoch ms */
  at: number;
}

export type WakeErrorCode =
  | 'permission-denied' // RECORD_AUDIO not granted
  | 'not-allowed' // Android refused the foreground service (app not visible / missing permission)
  | 'model-failed' // model or native library could not load
  | 'mic-failed' // AudioRecord could not open (mic busy or blocked)
  | 'start-failed';

export interface AgroWakePlugin {
  /** Ask for the microphone (and notification) permission if needed, then start listening. Rejects with a WakeErrorCode as the message code. */
  start(): Promise<WakeStatus>;
  /** Stop listening and remove the notification. */
  stop(): Promise<WakeStatus>;
  /** After a 'wake' event: listen again. Only while the app is visible. */
  resume(): Promise<WakeStatus>;
  status(): Promise<WakeStatus>;
  /** After a 'wake' event: listen for ONE spoken request with Android's own recogniser. Rejects with no-speech, network, busy, mic-failed, permission-denied or speech-unavailable. */
  listen(options?: { lang?: string }): Promise<{ text: string }>;
  /** Abandon a listen() in progress. */
  cancelListen(): Promise<void>;
  /** Speak a reply with Android's own text-to-speech (the WebView has no speechSynthesis). Resolves when it has been said. Rejects with empty, tts-unavailable or tts-failed. */
  speak(options: { text: string; lang?: string }): Promise<void>;
  /** Stop speaking. */
  stopSpeaking(): Promise<void>;
  addListener(event: 'speech', fn: (e: { text: string; final: boolean }) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(event: 'wake', fn: (e: WakeEvent) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(event: 'state', fn: (s: WakeStatus) => void): Promise<{ remove: () => Promise<void> }>;
}
