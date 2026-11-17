// The Claude Code (CLI) provider's one call, kept in its own file so the assistant evals (scripts/evals) can use exactly what the server uses without loading the web framework.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Cfg } from './assistant-core.ts';

/** Asks the Claude Code program (no tools, no project files, a fresh empty folder) and returns the text it printed. */
export function askClaudeCli(cfg: Cfg, system: string, prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = [
      '-p',
      '--output-format',
      'json',
      '--no-session-persistence',
      '--tools',
      '',
      '--disable-slash-commands',
      '--strict-mcp-config',
      '--system-prompt',
      system,
    ];
    if (cfg.model) args.push('--model', cfg.model);
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY; // use the signed-in Claude Code account, not a key that may be in the environment
    const child = spawn(cfg.cliPath, args, { cwd: mkdtempSync(join(tmpdir(), 'agro-assistant-')), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    const timer = setTimeout(() => child.kill(), 120_000);
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    child.on('error', () => (clearTimeout(timer), reject(new Error('claude program not found'))));
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out) as { result?: unknown; is_error?: boolean };
        if (code === 0 && !j.is_error && typeof j.result === 'string') return resolve(j.result);
      } catch {
        /* fall through */
      }
      reject(new Error(`claude program failed (${code})`));
    });
    child.stdin.end(prompt);
  });
}
