// How long an error message stays on screen: long enough to read it, then it goes (the × closes it sooner). A short refusal goes quickly; a long set of instructions stays longer.
export const errorToastMs = (message) => Math.min(20000, Math.max(6000, 4000 + String(message ?? '').length * 70));

/** The most error messages shown at once; an older one gives way so they never cover the screen. */
export const MAX_ERROR_TOASTS = 3;
