// Static file server for apps/web (no build step). Development convenience and the thing the web tests exercise; production serves the same
// files from a CDN/reverse proxy with the same headers.
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/** connect-src lists exactly the API and the identity provider the app talks to; nothing else may be contacted by page scripts. */
export function contentSecurityPolicy(connect: string[]): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    `connect-src 'self' ${connect.join(' ')}`.trim(),
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ');
}

export function createWebServer(root: string, connect: string[] = ['http://localhost:4000', 'http://localhost:8081']): Server {
  const base = resolve(root);
  const csp = contentSecurityPolicy(connect);
  return createServer(async (req, res) => {
    const headers = {
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-cache',
    };
    const send = async (f: string): Promise<void> => {
      try {
        const body = await readFile(f);
        // a browser needs byte ranges to loop or seek a video
        const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
        if (m && (m[1] || m[2]) && (TYPES[extname(f)] ?? '').startsWith('video/')) {
          const start = m[1] ? Number(m[1]) : Math.max(0, body.length - Number(m[2]));
          const end = m[1] && m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
          if (start > end || start >= body.length) {
            res.writeHead(416, { ...headers, 'Content-Range': `bytes */${body.length}` }).end();
            return;
          }
          res.writeHead(206, {
            ...headers,
            'Content-Type': TYPES[extname(f)],
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${body.length}`,
            'Content-Length': end - start + 1,
          });
          res.end(req.method === 'HEAD' ? undefined : body.subarray(start, end + 1));
          return;
        }
        res.writeHead(200, { ...headers, 'Content-Type': TYPES[extname(f)] ?? 'application/octet-stream' });
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch {
        res.writeHead(404, headers).end('not found');
      }
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...headers, Allow: 'GET, HEAD' }).end();
      return;
    }
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    } catch {
      res.writeHead(400, headers).end();
      return;
    }
    if (path.includes('\0')) {
      res.writeHead(400, headers).end();
      return;
    }
    const wanted = path === '/' ? '/index.html' : path;
    const file = normalize(join(base, wanted));
    // Never serve outside the web root (path traversal), and only index.html plus the app's own source tree.
    const inside = file === base || file.startsWith(base + sep);
    const allowed =
      wanted === '/index.html' || wanted === '/portal.html' || wanted === '/sw.js' || wanted === '/manifest.webmanifest' || wanted.startsWith('/src/');
    if (inside && allowed && extname(file) in TYPES) return send(file);
    // SPA fallback only for extension-less navigation paths; anything that looks like a file is a real 404.
    if (inside && !extname(wanted)) return send(join(base, 'index.html'));
    res.writeHead(404, headers).end('not found');
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.WEB_PORT ?? 5173);
  const connect = (process.env.WEB_CONNECT_SRC ?? 'http://localhost:4000 http://localhost:8081').split(/\s+/).filter(Boolean);
  createWebServer(join(import.meta.dirname, '..', '..', 'apps', 'web'), connect).listen(port, () => console.log(`web app on http://localhost:${port}`));
}
