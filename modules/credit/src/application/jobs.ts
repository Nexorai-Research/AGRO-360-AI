import type { Tx } from '#kernel';
import { applyHoldRules, evaluatePromises, generateCollectionTasks, runPromiseReminders, runReminders } from './collections.ts';
import type { ReminderEnqueue } from './collections.ts';
import { draftMonthlyInterest } from './interest.ts';

/**
 * The daily collections pass for one franchise, in the order that makes the later steps see the earlier ones: promises are settled (kept / broken), customers over the hold rule are put on hold,
 * the follow-up list is refreshed, last month's interest is drafted for review (never posted), and due reminders are queued. Every step is idempotent, so a missed or repeated run is harmless.
 * `enqueue` is the M14 port (null = reminders are not sent from here, for example in a test).
 */
export async function runCollectionsPass(
  tx: Tx,
  enqueue: ReminderEnqueue | null,
  now: Date = new Date(),
): Promise<{
  promises: { kept: number; partial: number; broken: number; pending: number };
  held: number;
  tasks: { created: number; updated: number; closed: number };
  interestDraft: string | null;
  reminders: { queued: number; suppressed: number };
}> {
  const promises = await evaluatePromises(tx);
  const held = (await applyHoldRules(tx)).length;
  const tasks = await generateCollectionTasks(tx);
  const draft = await draftMonthlyInterest(tx);
  const reminders = enqueue ? await runReminders(tx, enqueue, now) : { queued: 0, suppressed: 0 };
  if (enqueue) {
    const pr = await runPromiseReminders(tx, enqueue, now);
    reminders.queued += pr.queued;
    reminders.suppressed += pr.suppressed;
  }
  return { promises, held, tasks, interestDraft: draft?.number ?? null, reminders };
}
