// The glue between M09 (which decides WHO is reminded and WHAT is said) and M14 (which decides whether and when it is sent): the M09 job takes a port, this builds it from the message outbox.
import type { Tx } from '#kernel';
import { enqueueMessage } from '#comms';
import { runCollectionsPass } from '#credit';
import type { ReminderEnqueue } from '#credit';

/** UC-168: reminders are TRANSACTIONAL service messages (consent follows M08: sent unless withdrawn), made once per rule and open item through the dedupe key. */
export const reminderEnqueue =
  (tx: Tx): ReminderEnqueue =>
  async (m) => {
    const r = await enqueueMessage(tx, {
      customerId: m.customerId,
      purpose: 'TRANSACTIONAL',
      channel: m.channel,
      templateKey: m.templateKey,
      bodies: m.bodies,
      sourceType: 'credit.receivable',
      sourceId: m.sourceId,
      dedupeKey: m.dedupeKey,
      notBefore: m.notBefore,
    });
    return { id: r.id, status: r.status, reason: r.reason };
  };

/** One franchise's daily collections pass (promises, hold rules, follow-up list, interest draft, reminders). */
export const collectionsPass = (tx: Tx) => runCollectionsPass(tx, reminderEnqueue(tx));
