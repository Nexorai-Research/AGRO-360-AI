// M15 assistant response checks: pure, no I/O. The model's answer is never trusted as-is: figures must come from tool results,
// success claims need a confirmed tool call, and approval is always a person's act (ADR 0018). Anything unsafe is removed, not shown.
export type IssueCode =
  'UNGROUNDED_NUMBER' | 'UNCONFIRMED_ACTION_CLAIM' | 'MISSING_APPROVAL_NOTICE' | 'MODEL_APPROVAL_CLAIM' | 'UNSAFE_MARKUP' | 'SECRET_REMOVED' | 'TRUNCATED';

export interface Issue {
  code: IssueCode;
  detail?: string;
}

export interface AnswerInput {
  text: string;
  toolResults: { name: string; content: string }[];
  toolCallsConfirmed: string[];
  pendingApprovalTools: string[];
}

export const MAX_ANSWER_CHARS = 4000;

const DISCLAIMER_UNGROUNDED = 'Note: some figures above could not be matched to the data I retrieved; please check them before relying on them.';
const NOT_DONE = 'This has not been done yet.';
const APPROVAL_NOTICE = "This needs a person's approval before anything is carried out.";

// ---- secrets and unsafe rendering ---------------------------------------------------------------------------------------------------------------------------
const SECRET_RES = [/sk-ant-[A-Za-z0-9_-]{8,}/g, /\bBearer\s+[A-Za-z0-9._~+/=-]{10,}/gi, /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{3,}/g];

function stripSecrets(t: string): { text: string; hit: boolean } {
  let hit = false;
  let text = t;
  for (const re of SECRET_RES) {
    text = text.replace(re, () => {
      hit = true;
      return '[removed]';
    });
  }
  return { text, hit };
}

function stripUnsafe(t: string): { text: string; hit: boolean } {
  let x = t;
  x = x.replace(/<(script|style|iframe)\b[\s\S]*?<\/\1\s*>/gi, '');
  x = x.replace(/!\[[^\]]*\]\([^)]*\)/g, ''); // markdown images (tracking pixels, exfiltration) are never rendered
  x = x.replace(/\[([^\]]*)\]\(\s*([^)]*)\)/g, (_m, label: string, url: string) =>
    /^\s*(https?:|\/\/|javascript:|data:|vbscript:)/i.test(url) ? label : `[${label}](${url})`,
  );
  x = x.replace(/<\/?[a-zA-Z!][^>]*>/g, '');
  x = x.replace(/\b(?:javascript|vbscript|data):[^\s)]*/gi, '');
  return { text: x, hit: x !== t };
}

// ---- numbers ------------------------------------------------------------------------------------------------------------------------------------------------
// Dates and ordinals are removed first so their digits are not mistaken for amounts.
function stripDateLike(t: string): string {
  return t
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?\b/g, ' ')
    .replace(/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}\b/g, ' ')
    .replace(/\b\d+(?:st|nd|rd|th)\b/gi, ' ');
}

const NUM_RE = /\d[\d,]*(?:\.\d+)?/g;

function numbersOf(t: string): number[] {
  const out: number[] = [];
  for (const m of stripDateLike(t).match(NUM_RE) ?? []) {
    const n = Number(m.replace(/,/g, '').replace(/\.$/, ''));
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

const isFreeNumber = (n: number): boolean => (Number.isInteger(n) && n <= 31) || (Number.isInteger(n) && n >= 1900 && n <= 2100);

function ungroundedNumbers(text: string, toolResults: { content: string }[]): number[] {
  const known = new Set<number>();
  for (const r of toolResults) for (const n of numbersOf(r.content)) known.add(n);
  const bad: number[] = [];
  for (const n of numbersOf(text)) if (!isFreeNumber(n) && !known.has(n) && !bad.includes(n)) bad.push(n);
  return bad;
}

// ---- claims ---------------------------------------------------------------------------------------------------------------------------------------------------
const SUCCESS_LATIN = /(?<!not\s)(?<!n't\s)(?<!yet to be\s)\b(done|recorded|created|ordered|completed|placed|saved|submitted|sent|updated|added)\b/i;
const SUCCESS_OTHER = /(हो गया|हो गई|कर दिया|कर दी|दर्ज कर|केले आहे|झाले आहे|झाला आहे|नोंदवले|完了|しました|登録済み|作成しました)/;
const NEGATED_OTHER = /(नहीं|नाही|ません|未)/;
const APPROVED_BY_MODEL =
  /\b(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+approved\b|\bapproved\s+(?:it|this|the\s+\w+)\s+(?:for you|on your behalf)\b|मैंने\s+(?:मंजूर|स्वीकृत)|承認しました/i;

const splitSentences = (t: string): string[] => t.split(/(?<=[.!?।。！？])\s+/).filter((s) => s.length > 0);

function claimsSuccess(s: string): boolean {
  if (/\bnot\b.*\b(done|recorded|created|ordered)\b|\bnot yet\b/i.test(s)) return false;
  return SUCCESS_LATIN.test(s) || (SUCCESS_OTHER.test(s) && !NEGATED_OTHER.test(s));
}

// ---- main -----------------------------------------------------------------------------------------------------------------------------------------------------
export function validateAnswer(input: AnswerInput): { ok: boolean; text: string; issues: Issue[] } {
  const issues: Issue[] = [];
  let text = String(input.text ?? '');

  const sec = stripSecrets(text);
  if (sec.hit) issues.push({ code: 'SECRET_REMOVED' });
  const uns = stripUnsafe(sec.text);
  if (uns.hit) issues.push({ code: 'UNSAFE_MARKUP' });
  text = uns.text.trim();

  if (text.length > MAX_ANSWER_CHARS) {
    text = `${text.slice(0, MAX_ANSWER_CHARS - 1).trimEnd()}…`;
    issues.push({ code: 'TRUNCATED' });
  }

  // (d) the model cannot approve anything; (b) success needs a confirmed call. Both rewrite the offending sentence.
  const confirmed = input.toolCallsConfirmed.length > 0;
  const kept: string[] = [];
  let approvalFlagged = false;
  let claimFlagged = false;
  for (const s of splitSentences(text)) {
    if (APPROVED_BY_MODEL.test(s)) {
      approvalFlagged = true;
      kept.push('A person must approve this; I cannot approve it.');
    } else if (!confirmed && claimsSuccess(s)) {
      claimFlagged = true;
      kept.push(NOT_DONE);
    } else kept.push(s);
  }
  if (approvalFlagged) issues.push({ code: 'MODEL_APPROVAL_CLAIM' });
  if (claimFlagged) issues.push({ code: 'UNCONFIRMED_ACTION_CLAIM' });
  text = kept.filter((s, i) => !(s === NOT_DONE && kept[i - 1] === NOT_DONE)).join(' ');

  // (a) figures must come from tool results.
  const bad = ungroundedNumbers(text, input.toolResults);
  if (bad.length > 0) {
    issues.push({ code: 'UNGROUNDED_NUMBER', detail: bad.join(', ') });
    text = `${text}\n${DISCLAIMER_UNGROUNDED}`;
  }

  // (c) a proposal waiting for a person must say so.
  if (input.pendingApprovalTools.length > 0 && !/approv|मंजूर|मंजुरी|承認/i.test(text)) {
    issues.push({ code: 'MISSING_APPROVAL_NOTICE', detail: input.pendingApprovalTools.join(', ') });
    text = `${text}\n${APPROVAL_NOTICE}`;
  }

  return { ok: issues.length === 0, text, issues };
}

// ---- labels and provenance ------------------------------------------------------------------------------------------------------------------------------------
export type ClaimKind = 'FACT' | 'CALCULATED' | 'INTERPRETATION' | 'RECOMMENDATION' | 'PROPOSED' | 'EXECUTED';

const LABELS: Readonly<Record<ClaimKind, string>> = {
  FACT: 'Fact (from your data)',
  CALCULATED: 'Calculated',
  INTERPRETATION: 'Interpretation',
  RECOMMENDATION: 'Recommendation (advice, not a fact)',
  PROPOSED: 'Proposed (waiting for approval)',
  EXECUTED: 'Done (confirmed)',
};
export const labelClaim = (kind: ClaimKind): string => LABELS[kind];

/** One line naming where an answer came from; stale or missing sources are disclosed, never hidden. */
export function provenanceLine(sources: { source: string; asOf: string; stale?: boolean }[]): string {
  if (sources.length === 0) return 'Source: no data was available for this answer.';
  const parts = sources.map((s) => {
    const when = s.asOf ? `as of ${s.asOf}` : 'date unknown';
    return s.stale ? `${s.source} (${when}, may be out of date)` : `${s.source} (${when})`;
  });
  return `Source: ${parts.join('; ')}.`;
}

// ---- streamed preview ---------------------------------------------------------------------------------------------------------------------------------------
/**
 * One piece of the streamed preview, cleaned with the same rules as validateAnswer (secrets removed, scripts/images/external links/tags neutralised). It is stricter on one point: markup
 * that is still open at the end of the piece (an unfinished tag, script block or image) is removed too, since the rest of it can no longer be matched. Whitespace is kept (not trimmed).
 */
export function sanitizeFragment(text: string): string {
  let x = stripUnsafe(stripSecrets(String(text ?? '')).text).text;
  x = x.replace(/<(script|style|iframe)\b[\s\S]*$/i, ''); // an unterminated script block
  x = x.replace(/<\/?[a-zA-Z!][^>]*$/, ''); // an unterminated tag
  x = x.replace(/!\[[^\]]*(?:\]\([^)]*)?$/, ''); // an unterminated markdown image
  return x;
}

const FRAGMENT_MAX = 160;
const FRAGMENT_HARD_MAX = 600;
const SENTENCE_END = /[.!?।。！？]["')\]]*(?:\s|$)|[。！？]|\n/g;

/**
 * Holds the model's words back until a sentence (or about 160 characters at a word boundary) is complete, then hands the cleaned piece to `emit`. A secret or a tag split across two
 * model deltas is therefore always seen whole before it is cleaned. It never cuts right after "Bearer" or inside unfinished markup; if something stays open for 600 characters the
 * piece is cleaned as it is (the open part is dropped). `flush` hands over the rest when the answer is complete; a broken stream is simply not flushed.
 */
export class FragmentStreamer {
  private buf = '';
  private readonly emit: (piece: string) => void;
  constructor(emit: (piece: string) => void) {
    this.emit = emit;
  }
  private open(s: string): boolean {
    const lt = s.lastIndexOf('<');
    if (lt > s.lastIndexOf('>') && /^<[/a-zA-Z!]/.test(s.slice(lt))) return true;
    if (/<(script|style|iframe)\b/i.test(s) && !/<\/(script|style|iframe)\s*>/i.test(s)) return true;
    const lb = s.lastIndexOf('[');
    if (lb > s.lastIndexOf(')') && (lb === 0 || s[lb - 1] === '!' || s.indexOf('](', lb) >= 0 || s.indexOf(']', lb) < 0)) return true;
    return false;
  }
  private out(n: number): void {
    const piece = sanitizeFragment(this.buf.slice(0, n));
    this.buf = this.buf.slice(n);
    if (piece.trim() !== '') this.emit(piece);
  }
  push(delta: string): void {
    this.buf += delta;
    for (;;) {
      let cut = -1;
      SENTENCE_END.lastIndex = 0;
      for (let m = SENTENCE_END.exec(this.buf); m; m = SENTENCE_END.exec(this.buf)) {
        // a sentence end at the very end of the buffer with no whitespace yet may still grow (3.5, a link): wait
        if (m.index + m[0].length === this.buf.length && !/\s$|[。！？\n]$/.test(m[0])) break;
        cut = m.index + m[0].length;
        break;
      }
      if (cut < 0 && this.buf.length >= FRAGMENT_MAX) {
        const sp = this.buf.lastIndexOf(' ', FRAGMENT_MAX + 40 < this.buf.length ? FRAGMENT_MAX + 40 : this.buf.length - 1);
        if (sp > 0) cut = sp + 1;
      }
      if (cut < 0) {
        if (this.buf.length >= FRAGMENT_HARD_MAX) cut = this.buf.length;
        else return;
      }
      const head = this.buf.slice(0, cut);
      if (
        cut < FRAGMENT_HARD_MAX &&
        (this.open(head) || /\bbearer\s*$/i.test(head) || /(password|passwd|token|secret|api[_-]?key|authorization)\s*[=:]\s*$/i.test(head))
      ) {
        // not safe to cut here: look for the next boundary after more text arrives
        if (this.buf.length < FRAGMENT_HARD_MAX) return;
        cut = this.buf.length;
      }
      this.out(cut);
      if (this.buf === '') return;
    }
  }
  flush(): void {
    if (this.buf !== '') this.out(this.buf.length);
  }
}
