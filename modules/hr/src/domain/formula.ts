import { add, dec, mul, ratio, sub, toFixed } from '#kernel';
import type { Dec } from '#kernel';

// UC-216 salary formulas. A formula is TEXT typed by a person, so it is parsed by a small hand-written parser and evaluated on exact decimals; it is never passed to eval or Function.
// Language: numbers, component codes (CAPITALS, digits, underscore), + - * /, brackets, unary minus, and the functions MIN, MAX, ROUND(x, places), ABS. Nothing else.

export type Node =
  | { t: 'num'; v: string }
  | { t: 'ref'; name: string }
  | { t: 'neg'; a: Node }
  | { t: 'bin'; op: '+' | '-' | '*' | '/'; a: Node; b: Node }
  | { t: 'fn'; name: 'MIN' | 'MAX' | 'ROUND' | 'ABS'; args: Node[] };

const FUNCS = new Set(['MIN', 'MAX', 'ROUND', 'ABS']);
const MAX_LEN = 300;
const MAX_DEPTH = 20;

export class FormulaError extends Error {}

type Tok = { k: 'num' | 'id' | 'op' | 'lp' | 'rp' | 'comma' | 'end'; s: string };
function lex(src: string): Tok[] {
  if (src.length > MAX_LEN) throw new FormulaError(`the formula is longer than ${MAX_LEN} characters`);
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t') i++;
    else if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j]!)) j++;
      const s = src.slice(i, j);
      if (!/^\d+(\.\d{1,9})?$/.test(s)) throw new FormulaError(`"${s}" is not a valid number`);
      out.push({ k: 'num', s });
      i = j;
    } else if (/[A-Z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Z0-9_]/.test(src[j]!)) j++;
      out.push({ k: 'id', s: src.slice(i, j) });
      i = j;
    } else if ('+-*/'.includes(c)) {
      out.push({ k: 'op', s: c });
      i++;
    } else if (c === '(') {
      out.push({ k: 'lp', s: c });
      i++;
    } else if (c === ')') {
      out.push({ k: 'rp', s: c });
      i++;
    } else if (c === ',') {
      out.push({ k: 'comma', s: c });
      i++;
    } else throw new FormulaError(`unexpected character "${c}" (use capital letters for component codes)`);
  }
  out.push({ k: 'end', s: '' });
  return out;
}

export function parseFormula(src: string): Node {
  const toks = lex(src.trim());
  let p = 0;
  const peek = (): Tok => toks[p]!;
  const next = (): Tok => toks[p++]!;
  const expr = (d: number): Node => {
    if (d > MAX_DEPTH) throw new FormulaError('the formula is nested too deeply');
    let left = term(d);
    while (peek().k === 'op' && (peek().s === '+' || peek().s === '-')) {
      const op = next().s as '+' | '-';
      left = { t: 'bin', op, a: left, b: term(d) };
    }
    return left;
  };
  const term = (d: number): Node => {
    let left = unary(d);
    while (peek().k === 'op' && (peek().s === '*' || peek().s === '/')) {
      const op = next().s as '*' | '/';
      left = { t: 'bin', op, a: left, b: unary(d) };
    }
    return left;
  };
  const unary = (d: number): Node => {
    if (peek().k === 'op' && peek().s === '-') {
      next();
      return { t: 'neg', a: unary(d) };
    }
    return atom(d);
  };
  const atom = (d: number): Node => {
    const t = next();
    if (t.k === 'num') return { t: 'num', v: t.s };
    if (t.k === 'lp') {
      const e = expr(d + 1);
      if (next().k !== 'rp') throw new FormulaError('a bracket is not closed');
      return e;
    }
    if (t.k === 'id') {
      if (peek().k === 'lp') {
        if (!FUNCS.has(t.s)) throw new FormulaError(`${t.s} is not a function (MIN, MAX, ROUND and ABS are available)`);
        next();
        const args: Node[] = [];
        if (peek().k !== 'rp') {
          args.push(expr(d + 1));
          while (peek().k === 'comma') {
            next();
            args.push(expr(d + 1));
          }
        }
        if (next().k !== 'rp') throw new FormulaError('a bracket is not closed');
        const name = t.s as 'MIN' | 'MAX' | 'ROUND' | 'ABS';
        if ((name === 'ROUND' && args.length !== 2) || (name === 'ABS' && args.length !== 1) || ((name === 'MIN' || name === 'MAX') && args.length < 2))
          throw new FormulaError(`${name} has the wrong number of arguments`);
        return { t: 'fn', name, args };
      }
      return { t: 'ref', name: t.s };
    }
    throw new FormulaError(t.k === 'end' ? 'the formula ends too early' : `unexpected "${t.s}"`);
  };
  if (peek().k === 'end') throw new FormulaError('the formula is empty');
  const root = expr(0);
  if (peek().k !== 'end') throw new FormulaError(`unexpected "${peek().s}"`);
  return root;
}

/** The component codes a formula reads. */
export function formulaRefs(n: Node, into: Set<string> = new Set()): Set<string> {
  if (n.t === 'ref') into.add(n.name);
  else if (n.t === 'neg') formulaRefs(n.a, into);
  else if (n.t === 'bin') {
    formulaRefs(n.a, into);
    formulaRefs(n.b, into);
  } else if (n.t === 'fn') for (const a of n.args) formulaRefs(a, into);
  return into;
}

export function evaluate(n: Node, vars: ReadonlyMap<string, Dec>): Dec {
  switch (n.t) {
    case 'num':
      return dec(n.v);
    case 'ref': {
      const v = vars.get(n.name);
      if (v === undefined) throw new FormulaError(`${n.name} has no value`);
      return v;
    }
    case 'neg':
      return -evaluate(n.a, vars);
    case 'bin': {
      const a = evaluate(n.a, vars);
      const b = evaluate(n.b, vars);
      if (n.op === '+') return add(a, b);
      if (n.op === '-') return sub(a, b);
      if (n.op === '*') return mul(a, b);
      if (b === 0n) throw new FormulaError('division by zero');
      return ratio(a, dec('1'), b);
    }
    case 'fn': {
      const xs = n.args.map((a) => evaluate(a, vars));
      if (n.name === 'ABS') return xs[0]! < 0n ? -xs[0]! : xs[0]!;
      if (n.name === 'MIN') return xs.reduce((m, x) => (x < m ? x : m));
      if (n.name === 'MAX') return xs.reduce((m, x) => (x > m ? x : m));
      const places = Number(toFixed(xs[1]!, 0));
      if (places < 0 || places > 6) throw new FormulaError('ROUND keeps 0 to 6 decimal places');
      return dec(toFixed(xs[0]!, places));
    }
  }
}

/** Check a formula against the codes that exist; returns an error message or null. */
export function checkFormula(src: string, known: ReadonlySet<string>, self?: string): string | null {
  try {
    const refs = formulaRefs(parseFormula(src));
    for (const r of refs) {
      if (r === self) return `${r} cannot refer to itself`;
      if (!known.has(r)) return `${r} is not a salary component`;
    }
    return null;
  } catch (e) {
    if (e instanceof FormulaError) return e.message;
    throw e;
  }
}

// ---- a structure: the monthly amount of every component ----------------------------------------------------------------------------------------------
export interface StructureLine {
  code: string;
  name: string;
  kind: 'EARNING' | 'DEDUCTION';
  calcType: 'FIXED' | 'PERCENT' | 'FORMULA';
  /** FIXED: an amount. PERCENT: "40 of BASIC". FORMULA: an expression. */
  value: string;
  prorate: boolean;
  sort: number;
}
export interface MonthlyAmount {
  code: string;
  name: string;
  kind: 'EARNING' | 'DEDUCTION';
  amount: string;
  prorate: boolean;
}
const PERCENT_RE = /^(\d+(?:\.\d{1,4})?)\s+of\s+([A-Z][A-Z0-9_]*)$/;

/** A line's expression: FIXED is a number, PERCENT is rewritten as a product, FORMULA is as typed. */
export function lineExpression(l: Pick<StructureLine, 'calcType' | 'value'>): string {
  const v = l.value.trim();
  if (l.calcType === 'FIXED') {
    if (!/^\d+(\.\d{1,4})?$/.test(v)) throw new FormulaError(`"${v}" is not an amount`);
    return v;
  }
  if (l.calcType === 'PERCENT') {
    const m = PERCENT_RE.exec(v);
    if (!m) throw new FormulaError(`"${v}" must look like "40 of BASIC"`);
    return `${m[2]} * ${m[1]} / 100`;
  }
  return v;
}

/** Validate every line of a structure: values parse, references exist and there is no cycle. Returns messages by code. */
export function checkStructure(lines: readonly StructureLine[]): { code: string; message: string }[] {
  const known = new Set(lines.map((l) => l.code));
  const errs: { code: string; message: string }[] = [];
  const deps = new Map<string, Set<string>>();
  for (const l of lines) {
    try {
      const e = lineExpression(l);
      const bad = checkFormula(e, known, l.code);
      if (bad) errs.push({ code: l.code, message: bad });
      else deps.set(l.code, formulaRefs(parseFormula(e)));
    } catch (e) {
      if (e instanceof FormulaError) errs.push({ code: l.code, message: e.message });
      else throw e;
    }
  }
  const state = new Map<string, 1 | 2>();
  const visit = (c: string): boolean => {
    if (state.get(c) === 2) return false;
    if (state.get(c) === 1) return true;
    state.set(c, 1);
    for (const d of deps.get(c) ?? []) if (visit(d)) return true;
    state.set(c, 2);
    return false;
  };
  for (const c of deps.keys()) if (visit(c)) errs.push({ code: c, message: 'the components refer to each other in a circle' });
  return errs;
}

/** The full-month amount of each component, in dependency order. Amounts are rounded to the paisa. `extra` supplies values such as BASIC when the structure has no such line. */
export function computeMonthly(lines: readonly StructureLine[], extra: ReadonlyMap<string, Dec> = new Map()): MonthlyAmount[] {
  const bad = checkStructure(lines);
  if (bad.length) throw new FormulaError(`${bad[0]!.code}: ${bad[0]!.message}`);
  const byCode = new Map(lines.map((l) => [l.code, l]));
  const done = new Map<string, Dec>(extra);
  const calc = (code: string): Dec => {
    const have = done.get(code);
    if (have !== undefined) return have;
    const l = byCode.get(code);
    if (!l) throw new FormulaError(`${code} has no value`);
    const node = parseFormula(lineExpression(l));
    for (const r of formulaRefs(node)) calc(r);
    const v = dec(toFixed(evaluate(node, done), 2));
    done.set(code, v);
    return v;
  };
  return [...lines]
    .sort((a, b) => a.sort - b.sort || (a.code < b.code ? -1 : 1))
    .map((l) => ({ code: l.code, name: l.name, kind: l.kind, amount: toFixed(calc(l.code), 2), prorate: l.prorate }));
}
