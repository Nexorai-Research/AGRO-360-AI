// What the M16 modules need from the outside world, behind the ports the module defines: sending a webhook (HTTP), and storing a backup file. Both are plain and replaceable; nothing in
// the module imports a network or storage library.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { BackupStore, HttpSender } from '#integration';

function privateAddress(a: string): boolean {
  const v = isIP(a);
  if (v === 4) {
    const [x, y] = a.split('.').map(Number) as [number, number];
    return (
      x === 10 ||
      x === 127 ||
      x === 0 ||
      (x === 169 && y === 254) ||
      (x === 172 && y >= 16 && y <= 31) ||
      (x === 192 && y === 168) ||
      (x === 100 && y >= 64 && y <= 127)
    );
  }
  const l = a.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80') || l.startsWith('::ffff:');
}

/**
 * Sends the webhook with fetch. Redirects are not followed (a receiver cannot bounce the call to an internal address), the call times out, and unless `allowInternal` is set the host name is
 * resolved first and refused if any address is inside the network. The address is resolved again by fetch itself, so a hostile DNS server could still change its answer between the two
 * (DNS rebinding); production should also block the platform's internal ranges at the network edge (egress rules), which is the real protection.
 */
export function fetchSender(allowInternal: boolean): HttpSender {
  return {
    async post({ url, headers, body, timeoutMs }) {
      const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
      if (!allowInternal) {
        const addrs = isIP(host) ? [host] : (await lookup(host, { all: true })).map((x) => x.address);
        if (addrs.length === 0 || addrs.some(privateAddress)) throw new Error('the receiver address points inside the network');
      }
      const res = await fetch(url, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      await res.body?.cancel();
      return { status: res.status };
    },
  };
}

/** Backups as files in one directory (development, a mounted volume, a network share). An S3 store is the same three functions behind the same port. */
export function fileBackupStore(dir: string): BackupStore {
  const root = resolve(dir);
  const inside = (p: string): string => {
    const r = resolve(p);
    if (r !== root && !r.startsWith(root + sep)) throw new Error('backup location is outside the backup directory');
    return r;
  };
  return {
    async put(tenantId, backupId, bytes) {
      const rel = join(tenantId, `${backupId}.a360bk`);
      const full = inside(join(root, rel));
      await mkdir(join(root, tenantId), { recursive: true });
      await writeFile(full, bytes, { mode: 0o600 });
      return rel.split(sep).join('/');
    },
    async get(location) {
      try {
        return await readFile(inside(join(root, location)));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      }
    },
    async delete(location) {
      await rm(inside(join(root, location)), { force: true });
    },
  };
}

/** Backups in memory: tests only. */
export function memoryBackupStore(): BackupStore & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    async put(tenantId, backupId, bytes) {
      const loc = `${tenantId}/${backupId}`;
      files.set(loc, bytes);
      return loc;
    },
    async get(location) {
      return files.get(location) ?? null;
    },
    async delete(location) {
      files.delete(location);
    },
  };
}
