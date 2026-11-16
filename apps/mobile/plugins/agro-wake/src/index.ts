import { registerPlugin } from '@capacitor/core';
import type { AgroWakePlugin } from './definitions.js';

/** On the web (no native side) every call rejects as unimplemented; check Capacitor.isPluginAvailable('AgroWake') first. */
export const AgroWake = registerPlugin<AgroWakePlugin>('AgroWake');
export * from './definitions.js';
