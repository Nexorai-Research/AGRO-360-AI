// Bundles only the parts of three.js the web app uses into apps/web/src/vendor/three.min.js (the web app has no build step and its CSP allows scripts from its own origin only).
// Run after changing the list below or upgrading three:  npm run web:vendor
import { build } from 'esbuild';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const USED = [
  'WebGLRenderer',
  'Scene',
  'OrthographicCamera',
  'Group',
  'Mesh',
  'MeshBasicMaterial',
  'Shape',
  'ShapeGeometry',
  'CircleGeometry',
  'RingGeometry',
  'PlaneGeometry',
  'BoxGeometry',
  'Color',
  'DoubleSide',
  'Float32BufferAttribute',
  'BufferGeometry',
  'EdgesGeometry',
  'LineSegments',
  'LineBasicMaterial',
  'SRGBColorSpace',
];
const root = fileURLToPath(new URL('../..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'three-entry-'));
const entry = join(dir, 'entry.js');
writeFileSync(
  entry,
  `export { ${USED.join(', ')} } from ${JSON.stringify(join(root, 'node_modules/three/build/three.module.js').split(String.fromCharCode(92)).join('/'))};\n`,
);
try {
  await build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    outfile: join(root, 'apps/web/src/vendor/three.min.js'),
    legalComments: 'inline',
    logLevel: 'info',
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
