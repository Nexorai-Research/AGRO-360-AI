// Application observability: how each franchise and each user really uses the application (web screens, API calls, background jobs, mobile devices), where it is slow or failing,
// the path a user took, and a performance profile to prepare a conversation with a specific user (why they are not using the system, what goes wrong for them, whether they need training).
// Franchise administrators see their own franchise (identity.security.manage); the platform operator sees every franchise (platform.audit.read). Reads only, except the one call that lets a
// browser or phone report what happened on its screen; that call takes the identity from the verified token, never from the body.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { DomainError, UUID_RE, withPlatform, withTenant } from '#kernel';
import type { Pool } from '#db';
import { toPlatformContext, toRequestContext } from '#auth';
import {
  ADOPTION_LABEL,
  OBSERVABILITY_RETENTION_DAYS,
  observabilityBySurface,
  observabilityDaily,
  observabilityDays,
  observabilityClearIssueState,
  observabilityFranchiseUsage,
  observabilityListIssueStates,
  observabilitySaveIssueState,
  observabilityTopIssues,
  observabilityTopPages,
  observabilityTotals,
  observabilityUserJourney,
  observabilityUserUsage,
  parseClientEvents,
  userProfile,
} from '#platform';
import type { ObservabilityProfile, ObservabilityUserRow } from '#platform';
import { getUser, listUsers } from '#identity';
import type { UserView } from '#identity';
import { RequirePermission, singleValued } from './http.ts';
import { readIdempotencyKey, runIdempotent } from './idempotency.ts';
import type { AuthedRequest } from './http.ts';
import { ASSISTANT_CONFIG, PG_POOL, PLATFORM_POOL, TELEMETRY } from './tokens.ts';
import type { Cfg } from './assistant-core.ts';
import { askModelText } from './ai-model.ts';
import type { Telemetry } from './telemetry.ts';

interface Res {
  setHeader(name: string, value: string): void;
}
const pathOf = (req: AuthedRequest): string => req.url.split('?')[0] ?? req.url;

const DAY_MS = 86_400_000;
const days = (q: { days?: string }): number => {
  if (q.days === undefined) return 30;
  const d = Number(q.days);
  if (!Number.isInteger(d) || d < 1 || d > OBSERVABILITY_RETENTION_DAYS)
    throw new DomainError('VALIDATION_FAILED', `days: a whole number from 1 to ${OBSERVABILITY_RETENTION_DAYS}`, {
      errors: [{ field: 'days', message: `a whole number from 1 to ${OBSERVABILITY_RETENTION_DAYS}` }],
    });
  return observabilityDays(d);
};
/**
 * The period of a screen: `days` (the last N days) or a chosen range `from` + `to` (inclusive calendar days, UTC). A range must be a real range (from not after to), not in the future
 * and inside the retention window, so the answer is never silently empty because of a date typo.
 */
const windowOf = (q: { days?: string; from?: string; to?: string }): { days: number; from: string | null; until: string | null } => {
  if (q.from === undefined && q.to === undefined) return { days: days(q), from: null, until: null };
  const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
  const isDay = (v: string | undefined): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
  if (!isDay(q.from)) throw bad('from', 'must be a date like 2026-11-01');
  if (!isDay(q.to)) throw bad('to', 'must be a date like 2026-11-20');
  const DAY = 86_400_000;
  const today = Math.floor(Date.now() / DAY) * DAY;
  const from = Date.parse(q.from);
  const to = Date.parse(q.to);
  if (from > to) throw bad('from', 'cannot be after the end date');
  // one day of slack: a person ahead of UTC (India is 5 h 30 m ahead) already sees tomorrow's date for a few hours
  if (to > today + DAY) throw bad('to', 'cannot be in the future');
  if (today - from > (OBSERVABILITY_RETENTION_DAYS - 1) * DAY)
    throw bad('from', `activity is kept for ${OBSERVABILITY_RETENTION_DAYS} days, so the range cannot start earlier`);
  return { days: Math.round((to - from) / DAY) + 1, from: q.from, until: q.to };
};
const uuid = (v: string, field: string): string => {
  if (!UUID_RE.test(v)) throw new DomainError('VALIDATION_FAILED', `${field}: must be an id`, { errors: [{ field, message: 'must be an id' }] });
  return v;
};

interface UserOut {
  userId: string;
  userName: string | null;
  username: string | null;
  status: string;
  usage: ObservabilityUserRow | null;
  profile: ObservabilityProfile;
  adoptionLabel: string;
}

const emptyUsage = (): null => null;

/** A franchise's whole directory (never more than a few hundred people): the page size of the identity list is 200. */
async function roster(tx: Parameters<typeof listUsers>[0]): Promise<UserView[]> {
  const out: UserView[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 25; i++) {
    const page = await listUsers(tx, { limit: '200', ...(cursor ? { cursor } : {}) });
    out.push(...page.items);
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return out;
}

@Controller('observability')
export class ObservabilityController {
  private readonly pool: Pool;
  private readonly cfg: Cfg | null;
  private readonly telemetry: Telemetry | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(ASSISTANT_CONFIG) cfg: Cfg | null, @Inject(TELEMETRY) telemetry: Telemetry | null) {
    this.pool = pool;
    this.cfg = cfg;
    this.telemetry = telemetry;
  }
  private tenant<T>(req: AuthedRequest, fn: (tx: Parameters<Parameters<typeof withTenant>[2]>[0], tenantId: string) => Promise<T>): Promise<T> {
    const ctx = toRequestContext(req.subject!, req.correlationId ?? 'unknown');
    return withTenant(this.pool, ctx, (tx) => fn(tx, ctx.tenantId));
  }

  /**
   * What a screen or phone saw: screens opened, actions, slow screens, script errors. Any signed-in user may report their OWN activity; the user and franchise are the token's.
   * Always answers 202 (a recording problem must never show the person an error); at most 50 events per call.
   */
  @Post('events')
  @HttpCode(202)
  @RequirePermission('identity.session.view')
  events(@Req() req: AuthedRequest, @Body() body: unknown) {
    const s = req.subject!;
    const { events, skipped } = parseClientEvents(body, 50);
    if (this.telemetry && s.tenantId) this.telemetry.client(s.tenantId, s.directoryUserId ?? (UUID_RE.test(s.userId) ? s.userId : null), events);
    return { accepted: this.telemetry && s.tenantId ? events.length : 0, skipped };
  }

  /** The franchise's usage picture: totals, the four surfaces, a daily trend, busiest screens, problem spots and every user with an adoption level (people with an account and no activity included). */
  @Get('overview')
  @RequirePermission('identity.security.manage')
  overview(@Req() req: AuthedRequest, @Query() query: unknown) {
    const q = singleValued<{ days?: string; from?: string; to?: string; dismissed?: string }>(query, ['days', 'from', 'to', 'dismissed']);
    const w = windowOf(q);
    const d = w.days;
    return this.tenant(req, async (tx, tenantId) => {
      const scope = { tenantId, days: d, from: w.from, until: w.until };
      const [totals, surfaces, daily, pages, rawIssues, usage, people, states] = await Promise.all([
        observabilityTotals(tx, scope),
        observabilityBySurface(tx, scope),
        observabilityDaily(tx, scope),
        observabilityTopPages(tx, scope),
        observabilityTopIssues(tx, scope),
        observabilityUserUsage(tx, scope),
        roster(tx),
        observabilityListIssueStates(tx),
      ]);
      const stateOf = new Map(states.map((x) => [`${x.surface}|${x.route}`, x]));
      const withState = rawIssues.map((i) => ({ ...i, state: stateOf.get(`${i.surface}|${i.route}`) ?? null }));
      const issues = q.dismissed === 'true' ? withState : withState.filter((i) => i.state?.status !== 'DISMISSED');
      const now = Date.now();
      const by = new Map(usage.map((u) => [u.userId, u]));
      const out: UserOut[] = [];
      for (const p of people) {
        if (p.status === 'DEACTIVATED' && !by.has(p.id)) continue;
        const u = by.get(p.id) ?? emptyUsage();
        const profile = userProfile(u, d, Math.floor((now - Date.parse(p.createdAt)) / DAY_MS), now);
        out.push({
          userId: p.id,
          userName: p.fullName,
          username: p.username,
          status: p.status,
          usage: u,
          profile,
          adoptionLabel: ADOPTION_LABEL[profile.adoption],
        });
      }
      const known = new Set(people.map((p) => p.id));
      for (const u of usage)
        if (!known.has(u.userId)) {
          const profile = userProfile(u, d, null, now);
          out.push({
            userId: u.userId,
            userName: u.userName,
            username: null,
            status: 'UNKNOWN',
            usage: u,
            profile,
            adoptionLabel: ADOPTION_LABEL[profile.adoption],
          });
        }
      const counts: Record<string, number> = {};
      for (const u of out) counts[u.profile.adoption] = (counts[u.profile.adoption] ?? 0) + 1;
      // the people to talk to first: who is slipping away or struggling, weakest first
      out.sort((a, b) => a.profile.score - b.profile.score || (a.userName ?? '').localeCompare(b.userName ?? ''));
      return {
        days: d,
        retentionDays: OBSERVABILITY_RETENTION_DAYS,
        totals: { ...totals, accounts: out.length, trainingNeeded: out.filter((u) => u.profile.trainingNeeded).length },
        adoption: counts,
        surfaces,
        daily,
        pages,
        issues,
        users: out,
      };
    });
  }

  /** One user: usage, performance profile, their problem spots, the screens they use and the path they took (visits, in order). */
  /** An administrator's decision about one trouble spot: acknowledged, resolved or dismissed (hidden from the list), with an optional note. */
  @Post('issues/state')
  @HttpCode(200)
  @RequirePermission('identity.security.manage')
  async saveIssue(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res, @Body() body: unknown) {
    return this.writeTenant(req, res, 'observability.issue.save', (tx) => observabilitySaveIssueState(tx, body));
  }

  /** Forgets that decision: the spot is open again and listed again. */
  @Post('issues/state:clear')
  @HttpCode(200)
  @RequirePermission('identity.security.manage')
  async clearIssue(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res, @Body() body: unknown) {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    return this.writeTenant(req, res, 'observability.issue.clear', (tx) => observabilityClearIssueState(tx, b.surface, b.route));
  }

  private async writeTenant<T>(req: AuthedRequest, res: Res, scope: string, work: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<T>): Promise<T> {
    readIdempotencyKey(req.headers);
    const r = await runIdempotent(this.pool, toRequestContext(req.subject!, req.correlationId ?? 'unknown'), { headers: req.headers, method: req.method, path: pathOf(req), body: req.body }, scope, work);
    if (r.replayed) res.setHeader('Idempotent-Replay', 'true');
    return r.result;
  }

  @Get('users/:id')
  @RequirePermission('identity.security.manage')
  user(@Req() req: AuthedRequest, @Param('id') id: string, @Query() query: unknown) {
    const d = days(singleValued<{ days?: string }>(query, ['days']));
    uuid(id, 'id');
    return this.tenant(req, async (tx, tenantId) => this.userView(tx, tenantId, id, d));
  }

  private async userView(tx: Parameters<typeof listUsers>[0], tenantId: string, id: string, d: number) {
    const scope = { tenantId, days: d };
    const person: UserView | null = await getUser(tx, id).catch(() => null); // a user with no directory entry (or another franchise's) still shows from their events
    const [usage, issues, pages, journey, daily] = await Promise.all([
      observabilityUserUsage(tx, scope, id),
      observabilityTopIssues(tx, scope, id),
      observabilityTopPages(tx, scope, id),
      observabilityUserJourney(tx, scope, id),
      observabilityDaily(tx, scope),
    ]);
    const u = usage[0] ?? null;
    if (!person && !u) throw new DomainError('NOT_FOUND', 'user not found');
    const now = Date.now();
    const profile = userProfile(u, d, person ? Math.floor((now - Date.parse(person.createdAt)) / DAY_MS) : null, now);
    return {
      days: d,
      user: { userId: id, userName: person?.fullName ?? u?.userName ?? null, username: person?.username ?? null, status: person?.status ?? 'UNKNOWN' },
      usage: u,
      profile: { ...profile, label: ADOPTION_LABEL[profile.adoption] },
      issues,
      pages,
      journey: journey.visits,
      journeyTruncated: journey.truncated,
      franchiseDaily: daily,
    };
  }

  /**
   * A short written briefing for the conversation with this user, from the facts above: why they may not be using the system, what goes wrong for them, whether training would help.
   * The model only words what the numbers already say (it gets no names, mobile numbers or e-mail); when the assistant is not configured the facts are still returned and `summary` is null.
   */
  @Get('users/:id/coaching')
  @RequirePermission('identity.security.manage')
  async coaching(@Req() req: AuthedRequest, @Param('id') id: string, @Query() query: unknown) {
    const d = days(singleValued<{ days?: string }>(query, ['days']));
    uuid(id, 'id');
    const v = await this.tenant(req, (tx, tenantId) => this.userView(tx, tenantId, id, d));
    if (!this.cfg)
      return {
        aiAvailable: false,
        summary: null,
        reason: 'The AI assistant is not configured on this server.',
        talkingPoints: v.profile.talkingPoints,
        trainingNeeded: v.profile.trainingNeeded,
      };
    const facts = {
      windowDays: d,
      adoption: v.profile.label,
      score: v.profile.score,
      usage: v.usage
        ? {
            activeDays: v.usage.activeDays,
            visits: v.usage.sessions,
            screensOpened: v.usage.pageViews,
            areasUsed: v.usage.distinctAreas,
            requests: v.usage.requests,
            serverErrors: v.usage.errors,
            refusedForBadData: v.usage.validation,
            accessDenied: v.usage.denied,
            slowAnswers: v.usage.slow,
            p95Ms: v.usage.p95Ms,
            lastSeen: v.usage.lastSeen,
            devices: v.usage.surfaces,
          }
        : null,
      signals: v.profile.signals.map((s) => s.text),
      topScreens: v.pages.slice(0, 5).map((p) => `${p.route} (${p.views})`),
      problemSpots: v.issues.slice(0, 5).map((i) => `${i.route}: ${i.errors} errors, ${i.warnings} warnings, ${i.slow} slow`),
    };
    let summary: string | null = null;
    let reason: string | null = null;
    try {
      summary = await askModelText(
        this.cfg,
        'You help a franchise manager prepare a friendly, respectful conversation with one staff member about how they use the AGRO 360 AI application. Use ONLY the facts in the JSON; never invent numbers, causes or events. ' +
          'Write in plain words, at most 170 words, in three short parts titled: "What we see", "Likely reasons (to ask, not to assume)", "How to help (training or fixes)". Blame the system or the setup before blaming the person.',
        JSON.stringify(facts),
      );
    } catch (e) {
      reason = `The AI assistant could not answer (${e instanceof Error ? e.message : 'error'}). The facts below are still correct.`;
    }
    return { aiAvailable: summary !== null, summary, reason, talkingPoints: v.profile.talkingPoints, trainingNeeded: v.profile.trainingNeeded };
  }
}

@Controller('platform/observability')
export class PlatformObservabilityController {
  private readonly platform: Pool;
  constructor(@Inject(PLATFORM_POOL) platform: Pool) {
    this.platform = platform;
  }
  private run<T>(req: AuthedRequest, fn: (tx: Parameters<Parameters<typeof withPlatform>[2]>[0]) => Promise<T>): Promise<T> {
    return withPlatform(this.platform, toPlatformContext(req.subject!, req.correlationId ?? 'unknown'), fn);
  }

  /** Every franchise side by side: who uses the product, who struggles, who has gone quiet; plus the product-wide trend and problem spots. */
  @Get('overview')
  @RequirePermission('platform.audit.read')
  overview(@Req() req: AuthedRequest, @Query() query: unknown) {
    const w = windowOf(singleValued<{ days?: string; from?: string; to?: string }>(query, ['days', 'from', 'to']));
    const d = w.days;
    return this.run(req, async (tx) => {
      const scope = { tenantId: null, days: d, from: w.from, until: w.until };
      const [totals, surfaces, daily, pages, issues, franchises] = await Promise.all([
        observabilityTotals(tx, scope),
        observabilityBySurface(tx, scope),
        observabilityDaily(tx, scope),
        observabilityTopPages(tx, scope),
        observabilityTopIssues(tx, scope),
        observabilityFranchiseUsage(tx, d, w.from && w.until ? { from: w.from, until: w.until } : null),
      ]);
      const quiet = franchises.filter((f) => f.status === 'ACTIVE' && f.events === 0).length;
      return {
        days: d,
        from: w.from,
        to: w.until,
        retentionDays: OBSERVABILITY_RETENTION_DAYS,
        totals: { ...totals, franchises: franchises.length, quietFranchises: quiet },
        surfaces,
        daily,
        pages,
        issues,
        franchises,
      };
    });
  }

  /** One franchise, user by user (the people who appear in its events). The franchise's own directory is not read here; its administrators see the accounts with no activity. */
  @Get('franchises/:id')
  @RequirePermission('platform.audit.read')
  franchise(@Req() req: AuthedRequest, @Param('id') id: string, @Query() query: unknown) {
    const w = windowOf(singleValued<{ days?: string; from?: string; to?: string }>(query, ['days', 'from', 'to']));
    const d = w.days;
    uuid(id, 'id');
    return this.run(req, async (tx) => {
      const scope = { tenantId: id, days: d, from: w.from, until: w.until };
      const t = await tx.query<{ code: string; name: string; status: string }>(`SELECT code, name, status FROM platform.tenant WHERE id = $1`, [id]);
      const f = t.rows[0];
      if (!f) throw new DomainError('NOT_FOUND', 'franchise not found');
      const [totals, surfaces, daily, pages, issues, usage] = await Promise.all([
        observabilityTotals(tx, scope),
        observabilityBySurface(tx, scope),
        observabilityDaily(tx, scope),
        observabilityTopPages(tx, scope),
        observabilityTopIssues(tx, scope),
        observabilityUserUsage(tx, scope),
      ]);
      const now = Date.now();
      const users = usage
        .map((u) => {
          const profile = userProfile(u, d, null, now);
          return { userId: u.userId, userName: u.userName, status: 'ACTIVE', usage: u, profile, adoptionLabel: ADOPTION_LABEL[profile.adoption] };
        })
        .sort((a, b) => a.profile.score - b.profile.score);
      return { days: d, from: w.from, to: w.until, franchise: { id, ...f }, totals, surfaces, daily, pages, issues, users };
    });
  }
}
