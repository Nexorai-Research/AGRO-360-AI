// Turns JUnit XML files (node:test and pytest both write them) into a readable run summary and a pass/fail decision.
// - writes a markdown table to $GITHUB_STEP_SUMMARY (visible on the workflow run page) and lists every failed test by name;
// - fails when a test failed, when NO test ran (an empty report usually means the suite did not start), or when more tests were SKIPPED than agreed
//   (a skip is reported as green by the runner, so silent skips would otherwise creep in).
// Usage: node scripts/ci/junit-summary.ts <file.xml>... [--title "Integration shard 1"] [--max-skipped N]
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

export interface Summary {
  tests: number;
  failed: string[];
  skipped: string[];
}

const decode = (s: string): string =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** Counts test cases in a JUnit document. A test case with a <failure> or <error> child failed; one with <skipped> was skipped. */
export function summarize(xml: string): Summary {
  const out: Summary = { tests: 0, failed: [], skipped: [] };
  const parts = xml.split(/<testcase\b/).slice(1);
  for (const part of parts) {
    const head = /^([^>]*)>?/.exec(part)?.[1] ?? '';
    const name = decode(/\bname="([^"]*)"/.exec(head)?.[1] ?? '(unnamed)');
    // the body of this test case ends at the next sibling/closing tag; self-closing cases (`/>`) have no children
    const selfClosing = /\/\s*$/.test(head);
    const body = selfClosing ? '' : (part.split(/<\/testcase>/)[0] ?? '');
    out.tests++;
    if (/<(failure|error)\b/.test(body)) out.failed.push(name);
    else if (/<skipped\b/.test(body)) out.skipped.push(name);
  }
  return out;
}

export function merge(list: Summary[]): Summary {
  return { tests: list.reduce((n, s) => n + s.tests, 0), failed: list.flatMap((s) => s.failed), skipped: list.flatMap((s) => s.skipped) };
}

export function render(title: string, s: Summary, maxSkipped: number): { markdown: string; problems: string[] } {
  const problems: string[] = [];
  if (s.tests === 0) problems.push('no test ran (the report is empty)');
  if (s.failed.length) problems.push(`${s.failed.length} test(s) failed`);
  if (s.skipped.length > maxSkipped) problems.push(`${s.skipped.length} test(s) skipped, more than the agreed ${maxSkipped}`);
  const lines = [
    `### ${title}`,
    '',
    '| Tests | Passed | Failed | Skipped |',
    '| ---: | ---: | ---: | ---: |',
    `| ${s.tests} | ${s.tests - s.failed.length - s.skipped.length} | ${s.failed.length} | ${s.skipped.length} |`,
  ];
  if (s.failed.length) lines.push('', '**Failed**', ...s.failed.map((n) => `- ${n}`));
  if (s.skipped.length) lines.push('', `**Skipped** (allowed: ${maxSkipped})`, ...s.skipped.map((n) => `- ${n}`));
  if (problems.length) lines.push('', `**Result: FAIL** - ${problems.join('; ')}`);
  return { markdown: lines.join('\n') + '\n', problems };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { title: { type: 'string', default: 'Test results' }, 'max-skipped': { type: 'string', default: '0' } },
  });
  const missing = positionals.filter((f) => !existsSync(f));
  if (positionals.length === 0 || missing.length) {
    console.error(`junit-summary: report file(s) not found: ${(missing.length ? missing : ['(none given)']).join(', ')}`);
    process.exit(1);
  }
  const maxSkipped = Number(values['max-skipped']);
  if (!Number.isInteger(maxSkipped) || maxSkipped < 0) {
    console.error('junit-summary: --max-skipped must be a non-negative integer');
    process.exit(2);
  }
  const { markdown, problems } = render(values.title!, merge(positionals.map((f) => summarize(readFileSync(f, 'utf8')))), maxSkipped);
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown + '\n');
  process.exit(problems.length ? 1 : 0);
}
