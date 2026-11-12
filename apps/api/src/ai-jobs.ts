// The scheduled AI pass for one franchise (UC-371, UC-374, UC-385, UC-389). Runs from the same timer as the other franchise jobs (scheduler.ts) and from POST /ai/jobs/run. The daily work
// (digest scan into the risk register, accuracy snapshot, drift scan) is claimed per branch and day, so a pass every few minutes does it once; a job that fails releases its claim and is tried
// again on the next pass. The pass runs as the system (no signed-in person): it may only READ (see systemWho), and what it finds is shown to each person by the permission the finding needs.
import type { Tx } from '#kernel';
import { log } from '#observability';
import {
  KIND_PERMISSION,
  activeSnoozeKeys,
  compareMethods,
  saveComparison,
  assertAiAllowed,
  claimJob,
  finishJob,
  logInvocation,
  notify,
  latestSnapshot,
  listLocations,
  overdueRisks,
  pruneSnapshots,
  raiseRisks,
  raiseWeatherNotices,
  saveAccuracySnapshot,
  weatherView,
} from '#ai';
import type { JobName, WeatherProvider } from '#ai';
import { branchAccuracy, scanBranch, systemWho, today } from './ai-scan.ts';
import { runReorderProposals } from './ai-reorder-plan.ts';
import { qualityBranchWork, qualityFranchiseWork, runShadow, syncPlanQuotaFromPlan } from './ai-forecast-scan.ts';
import { creditSnapshotWork, priceScanWork } from './ai-feeds-jobs.ts';
import { healthFor, weeklyFor } from './ai-reports-data.ts';
import { fetchAndStore } from './weather-provider.ts';

/** The ISO week of a date, so a standing problem is reported once a week and not every day. */
export function isoWeek(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const dow = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dow);
  const y = d.getUTCFullYear();
  const w = Math.ceil(((d.getTime() - Date.UTC(y, 0, 1)) / 86_400_000 + 1) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}

export interface PassResult {
  skipped: string | null;
  day: string;
  ran: { job: string; branchId: string | null; outcome: 'OK' | 'ERROR' | 'ALREADY_DONE'; detail?: Record<string, unknown> }[];
}

export async function runAiPass(tx: Tx, opts: { force?: boolean } = {}): Promise<PassResult> {
  const day = await today(tx);
  // the plan's AI quota is read from M01 first, so a changed plan applies from this pass on (UC-270)
  await syncPlanQuotaFromPlan(tx);
  const result: PassResult = { skipped: null, day, ran: [] };
  try {
    await assertAiAllowed(tx, 'ai.scheduled_pass');
  } catch (e) {
    result.skipped = e instanceof Error ? e.message : String(e);
    return result;
  }
  const w = systemWho();
  const branches = (await tx.query<{ id: string; name: string }>(`SELECT id, name FROM org.branch ORDER BY seq, id`)).rows;
  const week = isoWeek(day);
  const hidden = await activeSnoozeKeys(tx);

  /** One job for one branch: claimed once a day (unless forced), run in a savepoint so a failure undoes only its own writes, and recorded either way. */
  const job = async (name: JobName, branchId: string | null, work: () => Promise<Record<string, unknown>>): Promise<void> => {
    const run = await claimJob(tx, name, branchId, day, opts.force ?? false);
    if (run === null) {
      result.ran.push({ job: name, branchId, outcome: 'ALREADY_DONE' });
      return;
    }
    await tx.query('SAVEPOINT ai_job');
    try {
      const detail = await work();
      await tx.query('RELEASE SAVEPOINT ai_job');
      if (run) await finishJob(tx, run, 'OK', detail);
      await logInvocation(tx, {
        tool: `ai.job.${name.toLowerCase()}`,
        outcome: 'OK',
        input: { branchId, day },
        output: detail,
        summary: `${name} ${JSON.stringify(detail).slice(0, 200)}`,
      });
      result.ran.push({ job: name, branchId, outcome: 'OK', detail });
    } catch (e) {
      await tx.query('ROLLBACK TO SAVEPOINT ai_job');
      const msg = e instanceof Error ? e.message : String(e);
      log('error', 'ai job failed', { job: name, branchId, error: msg });
      // the claim is outside the savepoint: mark it ERROR so the next pass takes the job again
      if (run) await finishJob(tx, run, 'ERROR', { error: msg.slice(0, 300) });
      result.ran.push({ job: name, branchId, outcome: 'ERROR', detail: { error: msg.slice(0, 300) } });
    }
  };

  for (const b of branches) {
    await job('DAILY_SCAN', b.id, async () => {
      const s = await scanBranch(tx, w, b.id, { hidden });
      const d = s.digest;
      const r = await raiseRisks(
        tx,
        d.items.map((x) => ({
          kind: x.kind,
          severity: x.severity,
          subjectRef: x.subjectRef,
          branchId: x.branchId,
          title: x.title,
          detail: { detail: x.detail, link: x.link, ...x.facts },
          dedupeKey: x.dedupeKey,
        })),
      );
      // The summary names nobody and quotes no amount, so anyone who may see the register may read it; each urgent item is a notice of its own, visible only with the permission its kind needs.
      let notices = 0;
      if (
        d.total > 0 &&
        (await notify(tx, {
          kind: 'DIGEST',
          severity: d.counts.HIGH ? 'HIGH' : d.counts.MEDIUM ? 'MEDIUM' : 'LOW',
          title: `${b.name}: ${d.counts.HIGH} urgent, ${d.counts.MEDIUM} to watch`,
          body: d.summary,
          link: `/ai/digest?branch=${b.id}`,
          branchId: b.id,
          needsPermission: null,
          dedupeKey: `DIGEST:${b.id}:${day}`,
        }))
      )
        notices++;
      for (const x of d.items.filter((i) => i.severity === 'HIGH').slice(0, 10))
        if (
          await notify(tx, {
            kind: x.kind === 'CASH_FLOW' ? 'CASH_FLOW' : 'DIGEST',
            severity: 'HIGH',
            title: x.title,
            body: x.detail,
            link: x.link,
            branchId: x.branchId,
            needsPermission: KIND_PERMISSION[x.kind] ?? null,
            dedupeKey: `ITEM:${x.dedupeKey}:${week}`,
          })
        )
          notices++;
      return { found: d.total, created: r.created, refreshed: r.refreshed, notices, snoozed: d.snoozed };
    });
    await job('ACCURACY_SNAPSHOT', b.id, async () => {
      const a = await branchAccuracy(tx, w, b.id);
      await saveAccuracySnapshot(tx, b.id, a.asOf, a.summary);
      return { products: a.summary.products, measured: a.summary.measured, wape: a.summary.wape };
    });
    await job('DRIFT_SCAN', b.id, async () => {
      const a = await branchAccuracy(tx, w, b.id);
      const found = a.drifted.filter((x) => !hidden.has(`DRIFT:${x.skuId}:${b.id}`));
      const r = await raiseRisks(
        tx,
        found.map((x) => ({
          kind: 'DRIFT',
          severity: 'MEDIUM',
          subjectRef: x.skuId,
          branchId: b.id,
          title: `Forecast for ${x.skuName} is getting less accurate`,
          detail: {
            recentWape: x.drift.recentWape,
            referenceWape: x.drift.referenceWape,
            action: x.drift.action,
            link: `/ai/forecast/accuracy?product=${x.skuId}&branch=${b.id}`,
          },
          dedupeKey: `DRIFT:${x.skuId}:${b.id}`,
        })),
      );
      // A drifting product also gets a champion-challenger comparison, stored, so the person who reviews the forecast sees whether a simple alternative would have done better. Nothing is switched.
      let compared = 0;
      for (const x of found.slice(0, 10)) {
        const cmp = compareMethods(x.history, 52);
        if (cmp.state === 'OK') {
          await saveComparison(tx, x.skuId, b.id, cmp);
          compared++;
        }
      }
      let notices = 0;
      for (const x of found.slice(0, 10))
        if (
          await notify(tx, {
            kind: 'DRIFT',
            severity: 'MEDIUM',
            title: `Forecast for ${x.skuName} is getting less accurate`,
            body: `Recent error ${x.drift.recentWape} against ${x.drift.referenceWape} before. Please review the forecast; nothing was changed.`,
            link: `/ai/forecast/accuracy?product=${x.skuId}&branch=${b.id}`,
            branchId: b.id,
            needsPermission: KIND_PERMISSION.DRIFT ?? null,
            dedupeKey: `DRIFT:${x.skuId}:${b.id}:${week}`,
          })
        )
          notices++;
      return { checked: a.items.length, drifting: found.length, created: r.created, compared, notices };
    });
  }
  await job('CREDIT_SNAPSHOT', null, () => creditSnapshotWork(tx, day));
  await job('PRICE_SCAN', null, () => priceScanWork(tx, week));
  // package C1: data-quality snapshots (UC-381) and the challenger's shadow forecasts (UC-387); each claimed once a day
  for (const b of branches) {
    await job('QUALITY_SNAPSHOT', b.id, () => qualityBranchWork(tx, w, day, b));
    await job('SHADOW_FORECAST', b.id, async () => ({ ...(await runShadow(tx, w, b.id)) }));
  }
  await job('QUALITY_SNAPSHOT', null, () => qualityFranchiseWork(tx, w, day));
  // package A: reorder PROPOSALS for products about to run out (UC-253); claimed once a branch and day in ai.proposal_run, they only wait for a person
  for (const b of branches) result.ran.push(await runReorderProposals(tx, w, b, day, opts.force ? { force: true } : {}));
  await job('CASE_REMINDERS', null, async () => {
    const late = await overdueRisks(tx);
    let notices = 0;
    for (const c of late.slice(0, 50))
      if (
        await notify(tx, {
          kind: 'CASE_OVERDUE',
          severity: c.severity === 'HIGH' ? 'HIGH' : 'MEDIUM',
          title: `Case overdue by ${c.daysLate} days: ${c.title}`,
          body: `Due ${c.dueDate}. Open the case, add a note, or close it with a reason.`,
          link: `/ai/risks/${c.id}`,
          branchId: c.branchId,
          needsPermission: c.needsPermission,
          dedupeKey: `CASE_OVERDUE:${c.id}:${week}`,
        })
      )
        notices++;
    return { overdue: late.length, notices };
  });
  return result;
}

/** Monday of the week a date is in. The weekly insight is claimed under this date, so it is made once a week however many passes run. */
export function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/**
 * UC-268 scheduled delivery: once a week per branch, the weekly insight and the shop health score are written to the inbox. A separate pass from runAiPass on purpose (the daily pass, its claims and
 * its tests are untouched); the scheduler calls it right after. The notice names nobody and quotes no customer; it is shown to people with reports.sales. A failed branch releases its claim.
 */
export async function runWeeklyInsights(tx: Tx, opts: { force?: boolean } = {}): Promise<PassResult> {
  const day = await today(tx);
  const result: PassResult = { skipped: null, day, ran: [] };
  try {
    await assertAiAllowed(tx, 'ai.weekly_job');
  } catch (e) {
    result.skipped = e instanceof Error ? e.message : String(e);
    return result;
  }
  const w = systemWho();
  const monday = weekStart(day);
  const week = isoWeek(day);
  const branches = (await tx.query<{ id: string; name: string }>(`SELECT id, name FROM org.branch WHERE status = 'ACTIVE' ORDER BY seq, id`)).rows;
  for (const b of branches) {
    const run = await claimJob(tx, 'WEEKLY_INSIGHTS', b.id, monday, opts.force ?? false);
    if (run === null) {
      result.ran.push({ job: 'WEEKLY_INSIGHTS', branchId: b.id, outcome: 'ALREADY_DONE' });
      continue;
    }
    await tx.query('SAVEPOINT ai_weekly');
    try {
      const { weekly } = await weeklyFor(tx, w, b.id);
      const { health } = await healthFor(tx, w, b.id);
      const urgent = weekly.counts.HIGH ?? 0;
      const watch = weekly.counts.MEDIUM ?? 0;
      const body = [
        weekly.headline,
        weekly.risingProducts.length ? `Rising: ${weekly.risingProducts.map((x) => `${x.skuName} +${x.changePct}%`).join(', ')}.` : null,
        weekly.fallingProducts.length ? `Falling: ${weekly.fallingProducts.map((x) => `${x.skuName} ${x.changePct}%`).join(', ')}.` : null,
        `${urgent} urgent and ${watch} to-watch items in the digest.`,
        health.score === null
          ? 'Shop health score: not enough data yet.'
          : `Shop health score: ${health.score} of 100 (${health.band?.toLowerCase().replace('_', ' ')})${health.complete ? '' : ', counting only the parts that could be measured'}.`,
      ]
        .filter((x): x is string => x !== null)
        .join(' ');
      const made = await notify(tx, {
        kind: 'WEEKLY',
        severity: urgent > 0 ? 'MEDIUM' : 'LOW',
        title: `${b.name}: the week to ${weekly.weekEnd}`,
        body,
        link: `/ai/insights/weekly?branch=${b.id}`,
        branchId: b.id,
        needsPermission: 'reports.sales',
        dedupeKey: `WEEKLY:${b.id}:${week}`,
      });
      await tx.query('RELEASE SAVEPOINT ai_weekly');
      const detail = { notice: made, healthScore: health.score, salesChangePct: weekly.sales.changePct, week };
      await finishJob(tx, run, 'OK', detail);
      await logInvocation(tx, {
        tool: 'ai.job.weekly_insights',
        outcome: 'OK',
        input: { branchId: b.id, monday },
        output: detail,
        summary: `WEEKLY_INSIGHTS ${JSON.stringify(detail).slice(0, 200)}`,
      });
      result.ran.push({ job: 'WEEKLY_INSIGHTS', branchId: b.id, outcome: 'OK', detail });
    } catch (e) {
      await tx.query('ROLLBACK TO SAVEPOINT ai_weekly');
      const msg = e instanceof Error ? e.message : String(e);
      log('error', 'ai weekly insight failed', { branchId: b.id, error: msg });
      await finishJob(tx, run, 'ERROR', { error: msg.slice(0, 300) });
      result.ran.push({ job: 'WEEKLY_INSIGHTS', branchId: b.id, outcome: 'ERROR', detail: { error: msg.slice(0, 300) } });
    }
  }
  return result;
}

/** A forecast younger than this is reused: the scheduler passes every few minutes, the provider is asked a few times a day. */
const WEATHER_REFRESH_MINUTES = 180;
/**
 * UC-257: for each branch with an active weather location, fetch a fresh forecast when the last one is older than three hours, check it against the rules and write one inbox notice per alert (once
 * per branch, rule and day). A separate pass, like the weekly one. When the provider is missing or fails there is NO alert and an operational log entry; the next pass tries again. Old forecasts
 * are removed once a day.
 */
export async function runWeatherScan(tx: Tx, provider: WeatherProvider | null, opts: { force?: boolean; now?: Date } = {}): Promise<PassResult> {
  const day = await today(tx);
  const result: PassResult = { skipped: null, day, ran: [] };
  const now = opts.now ?? new Date();
  try {
    await assertAiAllowed(tx, 'ai.weather');
  } catch (e) {
    result.skipped = e instanceof Error ? e.message : String(e);
    return result;
  }
  const names = new Map((await tx.query<{ id: string; name: string }>(`SELECT id, name FROM org.branch`)).rows.map((b) => [b.id, b.name]));
  for (const loc of await listLocations(tx, undefined, true)) {
    const detail: Record<string, unknown> = {};
    await tx.query('SAVEPOINT weather_scan');
    try {
      const last = await latestSnapshot(tx, loc.id);
      const fresh = !!last && now.getTime() - Date.parse(last.fetchedAt) < WEATHER_REFRESH_MINUTES * 60_000;
      if (!fresh || opts.force) {
        if (!provider) {
          detail.unavailable = 'no weather provider is configured';
          log('warn', 'weather: no provider configured', { branchId: loc.branchId });
        } else {
          const r = await fetchAndStore(tx, provider, loc);
          detail.fetched = r.hours;
          detail.dropped = r.dropped;
        }
      } else detail.reused = true;
      const v = await weatherView(tx, loc, now);
      if (v.evaluation && v.source && v.fetchedAt) {
        detail.alerts = v.evaluation.alerts.length;
        detail.notices = await raiseWeatherNotices(
          tx,
          { branchId: loc.branchId, branchName: names.get(loc.branchId) ?? loc.name, day, source: v.source, fetchedAt: v.fetchedAt },
          v.evaluation,
        );
      } else detail.noAlert = v.unavailable;
      await tx.query('RELEASE SAVEPOINT weather_scan');
      result.ran.push({ job: 'WEATHER_SCAN', branchId: loc.branchId, outcome: 'OK', detail });
    } catch (e) {
      await tx.query('ROLLBACK TO SAVEPOINT weather_scan');
      const msg = e instanceof Error ? e.message : String(e);
      // the provider is down or unreadable: no alert, an operational log entry, and the next pass tries again
      log('warn', 'weather scan failed', { branchId: loc.branchId, error: msg });
      await logInvocation(tx, {
        tool: 'ai.weather',
        outcome: 'ERROR',
        input: { branchId: loc.branchId, day },
        output: { error: msg.slice(0, 200) },
        summary: `weather not fetched: ${msg.slice(0, 120)}`,
      });
      result.ran.push({ job: 'WEATHER_SCAN', branchId: loc.branchId, outcome: 'ERROR', detail: { error: msg.slice(0, 300) } });
    }
  }
  const run = await claimJob(tx, 'WEATHER_SCAN', null, day, opts.force ?? false);
  if (run) {
    const removed = await pruneSnapshots(tx, 30);
    await finishJob(tx, run, 'OK', { removed });
  }
  return result;
}
