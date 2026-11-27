// The shape of a horizontal bar chart: a solid bar from a common start with its figure written right after the end.
// The sums are pure; `scaleBars` and `bar` only hand them to the stylesheet through custom properties (the page's style policy allows that, not inline markup).

/** How much of the longest bar a value takes, 0 to 1. Zero draws nothing; a small value still shows as a sliver. */
export function barShare(value, top) {
  const v = Math.abs(Number(value) || 0);
  if (!v || !(top > 0)) return 0;
  return Math.min(1, Math.max(0.02, v / top));
}

/** Room to keep after the longest bar, in characters, so that every figure fits and all bars share one scale. */
export const figureRoom = (figures) => Math.max(1, ...figures.map((f) => String(f ?? '').length)) + 2;

export function scaleBars(chart, figures) {
  chart.style.setProperty('--bar-room', `${figureRoom(figures)}ch`);
  return chart;
}

export function bar(el, share) {
  el.style.setProperty('--share', String(share));
  return el;
}

/**
 * Rows from the biggest value to the smallest, each with its step along the colours: 0 for the biggest, up to 1. Equal values share a step, nothing
 * (zero) has none. Up to nine different values keep the same colours however many there are; more are spread over the same range, so every one
 * still differs. Worked out from the figures each time the chart is drawn, so it follows the data.
 */
export function byRank(rows, valueOf) {
  const value = (row) => Number(valueOf(row)) || 0;
  const sorted = [...rows].sort((a, b) => value(b) - value(a));
  const places = [...new Set(sorted.map(value).filter((v) => v !== 0))];
  const span = Math.max(places.length - 1, 8);
  return sorted.map((row) => ({ row, step: value(row) === 0 ? null : places.indexOf(value(row)) / span }));
}

/** The same rows as they came, with no colour of rank: for charts that have an order or colours of their own. */
export const asTheyCome = (rows) => rows.map((row) => ({ row, step: null }));

/** Gives a row the colour of its step (the stylesheet turns the step into a colour). */
export function rankColour(el, step) {
  if (step === null) return el;
  el.classList.add('ranked');
  el.style.setProperty('--rank-step', String(step));
  return el;
}

const STEP =
  /^\d{4}-\d{2}(-\d{2})?$|^(19|20)\d{2}(-\d{2,4})?$|^\d{1,2}[/-]\d{1,2}([/-]\d{2,4})?$|^\d{1,2}:\d{2}|\bdays?\b|^(mon|tue|wed|thu|fri|sat|sun)\b|^(\d{1,2} )?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*( \d{2,4})?$/i;

/** Rows that follow one another (days, months, hours, age bands) have an order of their own and are not ranked. */
export const isSequence = (labels) => labels.filter((l) => STEP.test(String(l ?? '').trim())).length * 2 > labels.length;
