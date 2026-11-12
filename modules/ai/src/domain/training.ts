// UC-G13 staff training assistant, pure part: splitting the franchise's training text into passages, BM25 ranking of passages for a question, and quiz questions from fixed templates.
// Nothing is generated: an answer is the franchise's own passages with their source and version; a quiz question is a sentence of the text with one word hidden. No data, no network.

export interface TrainingDoc {
  id: string;
  title: string;
  source: string;
  version: number;
  body: string;
}
export interface Passage {
  itemId: string;
  title: string;
  source: string;
  version: number;
  index: number;
  text: string;
}
export interface Hit extends Passage {
  score: number;
}

const STOP = new Set(
  (
    'a an the of to in on at for and or is are was were be been it this that these those with by from as how what when where which who why do does did can should must may will not no if then than so ' +
    'ka ki ke ko hai hain se me mein par aur ya kya kaise kab kahan ek ye wo yeh woh ani ahe aahe la cha chi che kasa kay ' +
    'का की के को है हैं से में पर और या क्या कैसे कब कहाँ यह वह आणि आहे ला चा ची चे काय कसे'
  ).split(' '),
);

/** Lower-case words of Latin or Devanagari letters and digits, without filler words. */
export function words(text: string): string[] {
  return (
    text
      .normalize('NFC')
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  ).filter((w) => w.length > 1 && !STOP.has(w));
}
const stem = (w: string): string => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w);
const terms = (text: string): string[] => words(text).map(stem);

/** Sentences of a text (full stops, question marks, danda, line breaks). */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?।])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Passages: blank-line separated paragraphs; long paragraphs are cut at sentence ends into pieces of up to about 420 characters. */
export function splitPassages(doc: TrainingDoc): Passage[] {
  const out: Passage[] = [];
  const push = (text: string): void => {
    if (text.trim().length >= 12)
      out.push({ itemId: doc.id, title: doc.title, source: doc.source, version: doc.version, index: out.length, text: text.trim() });
  };
  for (const para of doc.body.split(/\n\s*\n/)) {
    let acc = '';
    for (const s of sentences(para)) {
      if (acc && acc.length + s.length > 420) {
        push(acc);
        acc = '';
      }
      acc = acc ? `${acc} ${s}` : s;
    }
    push(acc);
  }
  return out;
}

const K1 = 1.5;
const B = 0.75;
/** BM25 over the passages of the given documents. Only passages that share at least one question term score above zero; the best `limit` come back. A title match counts as a term in the passage. */
export function rankPassages(question: string, docs: readonly TrainingDoc[], limit = 3): Hit[] {
  const q = [...new Set(terms(question))];
  if (q.length === 0) return [];
  const ps = docs.flatMap(splitPassages);
  if (ps.length === 0) return [];
  const toks = ps.map((p) => terms(p.text));
  const avg = toks.reduce((a, t) => a + t.length, 0) / ps.length || 1;
  const df = new Map<string, number>();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const N = ps.length;
  const hits: Hit[] = [];
  ps.forEach((p, i) => {
    const t = toks[i]!;
    const tf = new Map<string, number>();
    for (const w of t) tf.set(w, (tf.get(w) ?? 0) + 1);
    let score = 0;
    for (const w of q) {
      const f = tf.get(w);
      if (!f) continue;
      const idf = Math.log(1 + (N - (df.get(w) ?? 0) + 0.5) / ((df.get(w) ?? 0) + 0.5));
      score += (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * t.length) / avg));
    }
    if (score > 0) hits.push({ ...p, score: Math.round(score * 1000) / 1000 });
  });
  hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title) || a.index - b.index);
  return hits.slice(0, limit);
}

// ---- quiz ----------------------------------------------------------------------------------------------------------------------------------------------------------
export interface QuizQuestion {
  id: number;
  prompt: string;
  options: string[];
  /** Index into options of the right word. Never sent to the person taking the quiz. */
  answer: number;
}

const fnv = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
};

/**
 * Fill-in-the-blank questions, template "Complete the sentence: ...". For a sentence of 6 or more words the longest word (5 letters or more) is hidden; the options are that word and three other
 * words of the same document. The same document version always gives the same quiz, so a grader can rebuild it.
 */
export function makeQuiz(doc: TrainingDoc, count = 3): QuizQuestion[] {
  const pool = [...new Set(words(doc.body).filter((w) => w.length >= 5 && !/^\d+$/.test(w)))].sort();
  const out: QuizQuestion[] = [];
  const seen = new Set<string>();
  for (const s of sentences(doc.body)) {
    if (out.length >= count) break;
    const toks = s.split(/\s+/);
    if (toks.length < 6 || toks.length > 40) continue;
    let best = -1;
    let bestLen = 0;
    toks.forEach((tk, i) => {
      const w = tk.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
      if (w.length >= 5 && !STOP.has(w) && !/^\d+$/.test(w) && w.length > bestLen) {
        best = i;
        bestLen = w.length;
      }
    });
    if (best < 0) continue;
    const target = toks[best]!.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
    if (seen.has(target)) continue;
    const distractors = pool
      .filter((w) => w !== target)
      .map((w) => [fnv(`${doc.id}:${doc.version}:${out.length}:${w}`), w] as const)
      .sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]))
      .slice(0, 3)
      .map((x) => x[1]);
    if (distractors.length < 2) continue;
    seen.add(target);
    const options = [target, ...distractors].sort(
      (a, b) => fnv(`${doc.version}:${out.length}:${a}`) - fnv(`${doc.version}:${out.length}:${b}`) || a.localeCompare(b),
    );
    const blanked = toks.map((tk, i) => (i === best ? tk.replace(/[\p{L}\p{M}\p{N}]+/u, '_____') : tk)).join(' ');
    out.push({ id: out.length, prompt: `Complete the sentence: ${blanked}`, options, answer: options.indexOf(target) });
  }
  return out;
}

/** The quiz as shown to a person: no answers. */
export const publicQuiz = (qs: readonly QuizQuestion[]): { id: number; prompt: string; options: string[] }[] =>
  qs.map(({ id, prompt, options }) => ({ id, prompt, options }));

export const PASS_MARK = 0.7;
/** Scores answers (option index per question id). An unanswered or unknown question is wrong. */
export function gradeQuiz(qs: readonly QuizQuestion[], answers: readonly { id: number; option: number }[]): { score: number; total: number; passed: boolean } {
  const given = new Map(answers.map((a) => [a.id, a.option]));
  const score = qs.filter((q) => given.get(q.id) === q.answer).length;
  return { score, total: qs.length, passed: qs.length > 0 && score / qs.length >= PASS_MARK };
}
