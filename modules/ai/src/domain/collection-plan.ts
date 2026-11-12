// Collection prioritisation, second part (UC-259): when and how to reach a customer, and the M09 follow-up that already exists. Pure and explainable. It never creates a task, sends a message or
// changes a promise: the person works the list in M09 (and messages go through M14 with consent and approval).
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
export const MIN_RECEIPTS = 3;

export interface BestDay {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  receipts: number;
  weekday: (typeof WEEKDAYS)[number] | null;
  /** Share (0..1) of the customer's receipts that fell on that weekday. */
  share: number | null;
}
/** The weekday on which this customer has paid most often, from their own receipts. Fewer than 3 receipts is not a pattern. Ties go to the earlier weekday. */
export function bestWeekday(byWeekday: readonly number[]): BestDay {
  const total = byWeekday.reduce((s, x) => s + x, 0);
  if (byWeekday.length !== 7 || total < MIN_RECEIPTS)
    return {
      state: 'INSUFFICIENT_DATA',
      reason: `not enough payments: ${total} receipt(s), at least ${MIN_RECEIPTS} are needed to see a pattern`,
      receipts: total,
      weekday: null,
      share: null,
    };
  let best = 0;
  for (let i = 1; i < 7; i++) if ((byWeekday[i] as number) > (byWeekday[best] as number)) best = i;
  return {
    state: 'OK',
    reason: null,
    receipts: total,
    weekday: WEEKDAYS[best] as BestDay['weekday'],
    share: Math.round(((byWeekday[best] as number) / total) * 100) / 100,
  };
}

export type ConsentState = 'GRANTED' | 'WITHDRAWN' | 'NONE';
export interface ChannelAdvice {
  state: 'OK' | 'NO_PREFERENCE' | 'BLOCKED';
  channel: string | null;
  consent: ConsentState | null;
  reason: string;
}
/**
 * The channel to use for a payment reminder. The customer's own preferred channel (M08) wins, unless they withdrew consent for it. A voice call is not a message and needs no consent. With no
 * preference, the first channel with consent on record is suggested; with none, the answer says so rather than inventing one.
 */
export function pickChannel(preferred: string | null, consents: Readonly<Record<string, ConsentState>>): ChannelAdvice {
  const order = ['WHATSAPP', 'SMS', 'EMAIL'];
  const state = (c: string): ConsentState => (c === 'CALL' ? 'GRANTED' : (consents[c] ?? 'NONE'));
  if (preferred) {
    const s = state(preferred);
    if (s === 'WITHDRAWN')
      return { state: 'BLOCKED', channel: null, consent: s, reason: `prefers ${preferred} but has withdrawn consent for it; do not send, ask the customer` };
    return {
      state: 'OK',
      channel: preferred,
      consent: s,
      reason:
        s === 'GRANTED'
          ? `customer's own preference (${preferred}), consent on record`
          : `customer's own preference (${preferred}); service messages may go out, no consent recorded yet`,
    };
  }
  const granted = order.find((c) => state(c) === 'GRANTED');
  if (granted) return { state: 'OK', channel: granted, consent: 'GRANTED', reason: `no preference recorded; ${granted} has consent on record` };
  return { state: 'NO_PREFERENCE', channel: null, consent: null, reason: 'no preferred channel and no consent on record; ask the customer' };
}

export interface LinkInput {
  task: { id: string; assignee: string | null; taskDate: string } | null;
  promise: { id: string; amount: number; date: string; status: string } | null;
}
export interface PlanRow {
  customerId: string;
  followUp: { task: LinkInput['task']; promise: LinkInput['promise']; state: 'TASK_OPEN' | 'PROMISE_PENDING' | 'BOTH' | 'NONE'; note: string };
}
/** Says plainly what M09 already has for this customer, so the list does not make a second task for the same debt. */
export function followUpState(l: LinkInput): PlanRow['followUp'] {
  const state = l.task && l.promise ? 'BOTH' : l.task ? 'TASK_OPEN' : l.promise ? 'PROMISE_PENDING' : 'NONE';
  const note =
    state === 'BOTH'
      ? `open follow-up task of ${l.task!.taskDate} and a promise of ${l.promise!.amount} for ${l.promise!.date}`
      : state === 'TASK_OPEN'
        ? `open follow-up task of ${l.task!.taskDate} in M09`
        : state === 'PROMISE_PENDING'
          ? `promise to pay ${l.promise!.amount} on ${l.promise!.date}; wait for it before chasing`
          : 'no follow-up task and no promise in M09 yet; create the task there';
  return { task: l.task, promise: l.promise, state, note };
}
