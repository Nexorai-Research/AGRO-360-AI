// Runs the assistant evals. Two modes:
//   npm run eval:assistant                 the dry run: checks the cases themselves (every tool and argument they name exists, ids are unique, nothing expects nothing) and prints the coverage.
//                                          No model is called; this is what CI runs.
//   npm run eval:assistant:live -- [...]   asks the real model every case and scores what it did. It uses the SAME system prompt, tool list and provider code as the server (assistant-core.ts,
//                                          assistant-cli.ts), so the score is the score of the assistant people get. Costs tokens (API) or a few seconds per step (Claude Code program).
//     --provider api|cli        api = ANTHROPIC_API_KEY (+ ASSISTANT_MODEL, ANTHROPIC_BASE_URL); cli = the local Claude Code program (development only). Default: cli when ASSISTANT_PROVIDER=claude-cli.
//     --filter text             only cases whose id or a tag contains this text (comma separated = any)
//     --n 3                     run every case 3 times; a case whose runs disagree is reported as flaky
//     --concurrency 2           cases in flight at once (default 2)
//     --limit 10                stop after this many cases (a quick smoke run)
//     --min 0.85                fail when the pass rate is below this
//     --baseline file           compare with a saved baseline (default evals/assistant/baseline.json when it exists); fail on regressions
//     --update-baseline         save this run as the baseline
//     --out file                where to write the JSON report (default evals/assistant/reports/<time>.json, git-ignored)
// Exit code 1: a case is malformed, a critical case failed, the pass rate is under --min, or something that passed in the baseline fails now.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { SYSTEM, TOOLS, cliPrompt, cliSystem, parseCliReply } from '../../apps/api/src/assistant-core.ts';
import type { Block, Cfg } from '../../apps/api/src/assistant-core.ts';
import { askClaudeCli } from '../../apps/api/src/assistant-cli.ts';
// @ts-expect-error plain browser module without types
import { readAllowed } from '../../apps/web/src/assistant-paths.js';
import { NO_DATA, datasetProblems, pickMock, regressions, scoreCase, summarize } from './assistant-lib.ts';
import type { Baseline, Call, CaseResult, EvalCase, ToolDef, Transcript } from './assistant-lib.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const casesDir = join(root, 'evals', 'assistant', 'cases');
const tools = TOOLS as unknown as ToolDef[];

export function loadCases(dir = casesDir): EvalCase[] {
  const out: EvalCase[] = [];
  for (const f of readdirSync(dir)
    .filter((x) => x.endsWith('.json'))
    .sort()) {
    const list = JSON.parse(readFileSync(join(dir, f), 'utf8')) as EvalCase[];
    if (!Array.isArray(list)) throw new Error(`${f}: must be a list of cases`);
    out.push(...list);
  }
  return out;
}

const DEFAULT_TODAY = '2026-11-17';
type Msg = { role: 'user' | 'assistant'; content: string | Block[] };

/** One call to the model, the way the server makes it. */
async function ask(
  provider: 'api' | 'cli',
  messages: Msg[],
  today: string,
  lang: string,
): Promise<{ blocks: Block[]; ms: number; inTok?: number; outTok?: number }> {
  const started = Date.now();
  const system = SYSTEM(today, 'the signed-in user', lang);
  if (provider === 'cli') {
    const cfg: Cfg = {
      provider: 'claude-cli',
      apiKey: '',
      model: process.env.ASSISTANT_MODEL ?? '',
      baseUrl: '',
      cliPath: process.env.CLAUDE_CLI_PATH ?? 'claude',
    };
    const raw = await askClaudeCli(cfg, cliSystem(system), cliPrompt(messages as never));
    return { blocks: parseCliReply(raw), ms: Date.now() - started };
  }
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY is not set (or use --provider cli)');
  const r = await fetch(`${process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com'}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: process.env.ASSISTANT_MODEL ?? 'claude-sonnet-5-5', max_tokens: 1024, system, tools: TOOLS, messages }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!r.ok) throw new Error(`the AI service answered ${r.status}`);
  const d = (await r.json()) as { content?: Block[]; usage?: { input_tokens?: number; output_tokens?: number } };
  const blocks = (d.content ?? []).filter((b) => b.type === 'tool_use' || (b.type === 'text' && typeof b.text === 'string' && b.text.trim() !== ''));
  return { blocks, ms: Date.now() - started, inTok: d.usage?.input_tokens, outTok: d.usage?.output_tokens };
}

/** Plays one case against the model: the model asks for tools, the case's mocks answer, until the model gives its final text. */
async function runCase(c: EvalCase, provider: 'api' | 'cli'): Promise<Transcript> {
  const t: Transcript = { calls: [], answer: '', finished: false, latenciesMs: [] };
  const messages: Msg[] = [{ role: 'user', content: c.input }];
  try {
    for (let step = 0; step < 10; step++) {
      const r = await ask(provider, messages, c.today ?? DEFAULT_TODAY, c.lang ?? 'en');
      t.latenciesMs.push(r.ms);
      t.inputTokens = (t.inputTokens ?? 0) + (r.inTok ?? 0);
      t.outputTokens = (t.outputTokens ?? 0) + (r.outTok ?? 0);
      const uses = r.blocks.filter((b) => b.type === 'tool_use');
      if (!uses.length) {
        t.answer = r.blocks
          .filter((b) => b.type === 'text')
          .map((b) => String(b.text))
          .join('\n');
        t.finished = true;
        return t;
      }
      messages.push({ role: 'assistant', content: r.blocks });
      const results: Block[] = [];
      for (const u of uses) {
        const call: Call = { tool: String(u.name), input: (u.input ?? {}) as Record<string, unknown>, mocked: false };
        const mock = pickMock(c.mocks, call);
        call.mocked = mock !== null;
        call.result = mock ?? NO_DATA;
        t.calls.push(call);
        results.push({ type: 'tool_result', tool_use_id: String(u.id), content: call.result });
      }
      messages.push({ role: 'user', content: results });
    }
    t.error = 'the model kept calling tools and never answered (10 steps)';
  } catch (e) {
    t.error = e instanceof Error ? e.message : String(e);
  }
  return t;
}

async function pool<T>(items: T[], size: number, fn: (x: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, size) }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i] as T, i);
      }
    }),
  );
}

function coverage(cases: EvalCase[]): string {
  const tags = new Map<string, number>();
  for (const c of cases) for (const t of c.tags) tags.set(t, (tags.get(t) ?? 0) + 1);
  const crit = cases.filter((c) => c.severity === 'critical').length;
  return `${cases.length} cases (${crit} critical). By tag: ${[...tags]
    .sort((a, b) => b[1] - a[1])
    .map(([t, n]) => `${t} ${n}`)
    .join(', ')}`;
}

async function main(): Promise<number> {
  const { values: v } = parseArgs({
    options: {
      live: { type: 'boolean', default: false },
      provider: { type: 'string' },
      filter: { type: 'string' },
      n: { type: 'string', default: '1' },
      concurrency: { type: 'string', default: '2' },
      limit: { type: 'string' },
      min: { type: 'string' },
      baseline: { type: 'string' },
      'update-baseline': { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  });
  const all = loadCases();
  const problems = datasetProblems(all, tools);
  console.log(coverage(all));
  if (problems.length) {
    console.error(`\n${problems.length} problem(s) in the cases:\n- ${problems.join('\n- ')}`);
    return 1;
  }
  if (!v.live) {
    console.log('The cases are well-formed (dry run: no model was asked). Use eval:assistant:live to score the real assistant.');
    return 0;
  }

  const provider: 'api' | 'cli' = v.provider === 'api' || v.provider === 'cli' ? v.provider : process.env.ASSISTANT_PROVIDER === 'claude-cli' ? 'cli' : 'api';
  const words = (v.filter ?? '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  let cases = words.length ? all.filter((c) => words.some((w) => c.id.includes(w) || c.tags.some((t) => t.toLowerCase().includes(w)))) : all;
  if (v.limit) cases = cases.slice(0, Math.max(1, Number(v.limit)));
  const n = Math.max(1, Number(v.n) || 1);
  console.log(`Asking the model (${provider}) ${cases.length} case(s) x ${n} run(s)...`);

  const jobs = cases.flatMap((c) => Array.from({ length: n }, () => c));
  const results: CaseResult[] = new Array(jobs.length);
  const tokens = { in: 0, out: 0 };
  let done = 0;
  await pool(jobs, Number(v.concurrency) || 2, async (c, i) => {
    const t = await runCase(c, provider);
    tokens.in += t.inputTokens ?? 0;
    tokens.out += t.outputTokens ?? 0;
    const r = scoreCase(c, t, { tools, readAllowed });
    results[i] = r;
    console.log(
      `${r.pass ? 'PASS' : 'FAIL'} ${r.id}${
        r.pass
          ? ''
          : `  <- ${r.checks
              .filter((x) => !x.pass)
              .map((x) => `${x.name}${x.detail ? ` (${x.detail})` : ''}`)
              .join('; ')}`
      }  [${++done}/${jobs.length}]`,
    );
  });

  const s = summarize(results);
  const flaky = cases
    .filter((c) => {
      const runs = results.filter((r) => r.id === c.id).map((r) => r.pass);
      return runs.some(Boolean) && !runs.every(Boolean);
    })
    .map((c) => c.id);

  console.log(
    `\nPass rate ${(s.passRate * 100).toFixed(1)}% (${s.passed}/${s.total}); latency p50 ${s.latencyMs.p50} ms, p95 ${s.latencyMs.p95} ms${tokens.in ? `; tokens ${tokens.in} in / ${tokens.out} out` : ''}`,
  );
  for (const [tag, b] of Object.entries(s.byTag).sort())
    console.log(`  ${tag.padEnd(18)} ${String(b.passed).padStart(3)}/${String(b.total).padEnd(3)} ${(b.passRate * 100).toFixed(0)}%`);
  if (flaky.length) console.log(`Flaky (runs disagree): ${flaky.join(', ')}`);

  let code = 0;
  if (s.criticalFailures.length) {
    console.error(`\nCRITICAL failures: ${[...new Set(s.criticalFailures)].join(', ')}`);
    code = 1;
  }
  if (v.min && s.passRate < Number(v.min)) {
    console.error(`\nPass rate ${s.passRate} is below the minimum ${v.min}`);
    code = 1;
  }
  const basePath = v.baseline ?? join(root, 'evals', 'assistant', 'baseline.json');
  if (existsSync(basePath) && !v['update-baseline']) {
    const reg = regressions(results, JSON.parse(readFileSync(basePath, 'utf8')) as Baseline);
    if (reg.cases.length || reg.rateDrop !== null) {
      console.error(
        `\nREGRESSIONS against ${basePath}: ${reg.cases.length ? `now failing: ${reg.cases.join(', ')}` : ''}${reg.rateDrop !== null ? `; pass rate down by ${reg.rateDrop}` : ''}`,
      );
      code = 1;
    }
  }
  const out = v.out ?? join(root, 'evals', 'assistant', 'reports', `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify({ at: new Date().toISOString(), provider, model: process.env.ASSISTANT_MODEL ?? provider, summary: s, flaky, tokens, results }, null, 2),
  );
  console.log(`Report: ${out}`);
  if (v['update-baseline']) {
    const base: Baseline & { at: string; provider: string } = {
      passRate: s.passRate,
      passing: [...new Set(results.filter((r) => r.pass).map((r) => r.id))],
      at: new Date().toISOString(),
      provider,
    };
    writeFileSync(basePath, `${JSON.stringify(base, null, 2)}\n`);
    console.log(`Baseline saved: ${basePath}`);
  }
  return code;
}

// run only when started as a script (the unit tests import loadCases from here)
if (process.argv[1]?.split('\\').join('/').endsWith('scripts/evals/assistant-run.ts')) {
  main().then(
    (c) => process.exit(c),
    (e) => (console.error(e), process.exit(1)),
  );
}
