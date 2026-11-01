// Usage: node --import ./scripts/dev/register.mjs apps/api/src/main.ts
import { register } from 'node:module';
register('./swc-hooks.mjs', import.meta.url);
