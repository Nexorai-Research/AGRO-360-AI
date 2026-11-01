// Dev-time Node loader hook: compiles ONLY decorator-using sources (the NestJS app under apps/api) with SWC.
// Everything else (kernel, modules, scripts, tests) runs through Node's native TypeScript type stripping.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import swc from '@swc/core';

const DECORATED = [/\/apps\/api\//, /\/\.tmp-smoke\//]; // matched against forward-slash paths

export async function load(url, context, nextLoad) {
  if (url.startsWith('file:') && url.endsWith('.ts')) {
    const file = fileURLToPath(url).split('\\').join('/');
    if (DECORATED.some((r) => r.test(file))) {
      const source = await readFile(fileURLToPath(url), 'utf8');
      const { code } = await swc.transform(source, {
        filename: file,
        sourceMaps: 'inline',
        module: { type: 'es6' },
        jsc: {
          target: 'es2023',
          keepClassNames: true,
          parser: { syntax: 'typescript', decorators: true },
          transform: { legacyDecorator: true, decoratorMetadata: true },
        },
      });
      return { format: 'module', source: code, shortCircuit: true };
    }
  }
  return nextLoad(url, context);
}
