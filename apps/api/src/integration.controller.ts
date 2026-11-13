// M16 reliability and integration API (franchise scope): jobs, API keys and rate settings, webhooks, health and SLOs, integrity findings, backups and DR exercises, retention and deletion,
// idempotency keys. Thin adapters over #integration: the tenant comes only from the verified token, every route declares a permission, every mutation needs an Idempotency-Key.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import {
  JOB_DEFS,
  acknowledgeAlert,
  cancelExercise,
  closeFinding,
  completeExercise,
  createApiKey,
  createSubscription,
  decideDeletion,
  exerciseStatus,
  executeDeletion,
  getRateSetting,
  getRun,
  getSubscription,
  healthView,
  idempotencyStats,
  healthPass,
  listAlerts,
  listApiKeys,
  listBackups,
  listDeletions,
  listDeliveries,
  listEventTypes,
  listExercises,
  listFindings,
  listIdempotency,
  listIntegrityRuns,
  listJobs,
  listPolicies,
  listRuns,
  listSubscriptions,
  listVerifications,
  planExercise,
  purgeExpired,
  putRateSetting,
  replayDelivery,
  requestDeletion,
  revokeApiKey,
  rotateSecret,
  runBackup,
  runIntegrityChecks,
  runTenantJob,
  scopeCatalogue,
  sendTest,
  setJobSetting,
  setPolicy,
  setSloTarget,
  setSubscriptionStatus,
  takeSamples,
  updateSubscription,
  usageReport,
  verifyBackup,
  deliverDue,
  fanOut,
} from '#integration';
import type { WebhookDeps } from '#integration';
import { anonymizeCustomer, getCustomer } from '#customer';
import { customerOutstanding } from '#credit';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { INTEGRATION_RUNTIME, PG_POOL } from './tokens.ts';
import type { IntegrationRuntime } from './scheduler.ts';
import { crmTenantPass } from './scheduler.ts';
import { readIdempotencyKey } from './idempotency.ts';
import type { Tx } from '#kernel';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const NO_WEBHOOKS: WebhookDeps = { secret: null, allowInsecure: false, sender: null };
const NOT_CONFIGURED = new DomainError('INTEGRATION_NOT_CONFIGURED', 'this server has no integration runtime (INTEGRATION_SECRET)');

@Controller('integration')
export class IntegrationController extends CrmBase {
  private readonly runtime: IntegrationRuntime | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(INTEGRATION_RUNTIME) runtime: IntegrationRuntime | null) {
    super(pool);
    this.runtime = runtime;
  }
  private get hooks(): WebhookDeps {
    return this.runtime?.webhooks ?? NO_WEBHOOKS;
  }
  private get backups() {
    return this.runtime?.backups ?? { secret: null, store: null };
  }

  // ---- jobs (UC-278) -------------------------------------------------------------------------------------------------------------------------------------------
  @Get('jobs') @RequirePermission('integration.job.view') jobs(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listJobs(tx) }));
  }
  @Put('jobs/:key') @RequirePermission('integration.job.manage') putJob(
    @Req() req: AuthedRequest,
    @Param('key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.job.setting', async (tx) => ({ items: await setJobSetting(tx, key, body) }), { key });
  }
  @Post('jobs/:key/run') @HttpCode(200) @RequirePermission('integration.job.manage') async runJob(
    @Req() req: AuthedRequest,
    @Param('key') key: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    if (!JOB_DEFS.some((j) => j.key === key)) throw new DomainError('NOT_FOUND', 'job not found');
    void res;
    const work = this.jobWork(req, key);
    return runTenantJob(this.pool, this.ctx(req).tenantId, key, 'MANUAL', work, this.ctx(req).actorId);
  }
  @Get('job-runs') @RequirePermission('integration.job.view') runs(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ jobKey?: string; status?: string; limit?: string }>(q, ['jobKey', 'status', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listRuns(tx, {
        ...(f.jobKey ? { jobKey: f.jobKey } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Get('job-runs/:id') @RequirePermission('integration.job.view') run(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getRun(tx, id));
  }
  /** What "run now" does for each job. The franchise pass is the same function the timer calls. */
  private jobWork(req: AuthedRequest, key: string): (tx: Tx) => Promise<unknown> {
    const rt = this.runtime;
    switch (key) {
      case 'crm.pass':
        return async () => crmTenantPass(this.pool, this.ctx(req).tenantId, rt?.messageSender ?? null, rt?.weather ?? null);
      case 'webhooks.fanout':
        return (tx) => fanOut(tx);
      case 'webhooks.deliver':
        return (tx) => deliverDue(tx, this.hooks);
      case 'health.sample':
        return (tx) => healthPass(tx);
      case 'integrity.check':
        return (tx) => runIntegrityChecks(tx, 'MANUAL', rt?.extraChecks ?? []);
      case 'backup.run':
        return async () => {
          const b = await runBackup(this.pool, this.ctx(req), 'MANUAL', this.backups);
          return { backupId: b.id, rows: b.rowCount, bytes: b.bytes };
        };
      default:
        return (tx) => purgeExpired(tx, async (locations) => void (await Promise.all(locations.map((l) => this.backups.store?.delete(l)))));
    }
  }

  // ---- API keys, rate settings, usage (UC-272, UC-406) ---------------------------------------------------------------------------------------------------------
  @Get('api-keys/scopes') @RequirePermission('integration.apikey.manage') scopes() {
    return { items: scopeCatalogue() };
  }
  @Get('api-keys') @RequirePermission('integration.apikey.manage') keys(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listApiKeys(tx) }));
  }
  @Post('api-keys') @HttpCode(201) @RequirePermission('integration.apikey.manage') createKey(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.apikey.create', (tx) => createApiKey(tx, body));
  }
  @Post('api-keys/:id/revoke') @HttpCode(200) @RequirePermission('integration.apikey.manage') revokeKey(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.apikey.revoke', (tx) => revokeApiKey(tx, id), { id });
  }
  @Get('rate-settings') @RequirePermission('integration.health.view') rate(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getRateSetting(tx));
  }
  @Put('rate-settings') @RequirePermission('integration.health.manage') putRate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const v = this.version(req, b);
    return this.write(req, res, 'integration.rate.update', (tx) => putRateSetting(tx, this.clean(b), v), { v });
  }
  @Get('api-usage') @RequirePermission('integration.health.view') usage(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ hours?: string }>(q, ['hours']);
    return this.read(req, (tx) => usageReport(tx, f.hours ? Number(f.hours) : 24));
  }

  // ---- webhooks (UC-273) ---------------------------------------------------------------------------------------------------------------------------------------
  @Get('webhooks/event-types') @RequirePermission('integration.webhook.manage') eventTypes(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listEventTypes(tx) }));
  }
  @Get('webhooks') @RequirePermission('integration.webhook.manage') hooksList(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listSubscriptions(tx) }));
  }
  @Post('webhooks') @HttpCode(201) @RequirePermission('integration.webhook.manage') hookCreate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.webhook.create', (tx) => createSubscription(tx, body, this.hooks));
  }
  @Get('webhooks/:id') @RequirePermission('integration.webhook.manage') hookGet(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getSubscription(tx, id));
  }
  @Put('webhooks/:id') @RequirePermission('integration.webhook.manage') hookPut(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const v = this.version(req, b);
    return this.write(req, res, 'integration.webhook.update', (tx) => updateSubscription(tx, id, this.clean(b), v, this.hooks), { id, v });
  }
  @Post('webhooks/:id/pause') @HttpCode(200) @RequirePermission('integration.webhook.manage') hookPause(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.webhook.pause', (tx) => setSubscriptionStatus(tx, id, 'PAUSED'), { id });
  }
  @Post('webhooks/:id/resume') @HttpCode(200) @RequirePermission('integration.webhook.manage') hookResume(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.webhook.resume', (tx) => setSubscriptionStatus(tx, id, 'ACTIVE'), { id });
  }
  @Post('webhooks/:id/disable') @HttpCode(200) @RequirePermission('integration.webhook.manage') hookDisable(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.webhook.disable', (tx) => setSubscriptionStatus(tx, id, 'DISABLED'), { id });
  }
  @Post('webhooks/:id/rotate-secret') @HttpCode(200) @RequirePermission('integration.webhook.manage') hookRotate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.webhook.rotate', (tx) => rotateSecret(tx, id, this.hooks), { id });
  }
  @Post('webhooks/:id/test') @HttpCode(200) @RequirePermission('integration.webhook.manage') hookTest(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => sendTest(tx, id, this.hooks));
  }
  @Get('webhook-deliveries') @RequirePermission('integration.webhook.manage') deliveries(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ subscriptionId?: string; status?: string; limit?: string }>(q, ['subscriptionId', 'status', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listDeliveries(tx, {
        ...(f.subscriptionId ? { subscriptionId: f.subscriptionId } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Post('webhook-deliveries/:id/replay') @HttpCode(200) @RequirePermission('integration.webhook.manage') replay(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.webhook.replay', (tx) => replayDelivery(tx, id), { id });
  }

  // ---- health, SLOs, integrity (UC-278, UC-400, UC-407) -----------------------------------------------------------------------------------------------------------
  @Get('health') @RequirePermission('integration.health.view') health(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ ...(await healthView(tx)), disasterRecovery: await exerciseStatus(tx) }));
  }
  @Post('health/sample') @HttpCode(200) @RequirePermission('integration.health.manage') sample(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.health.sample', async (tx) => {
      await takeSamples(tx);
      return healthView(tx);
    });
  }
  @Put('slo/:service') @RequirePermission('integration.health.manage') slo(
    @Req() req: AuthedRequest,
    @Param('service') service: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.slo.set', async (tx) => ({ items: await setSloTarget(tx, service, body) }), { service });
  }
  @Get('integrity/findings') @RequirePermission('integration.health.view') findings(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; limit?: string }>(q, ['status', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listFindings(tx, { ...(f.status ? { status: f.status } : {}), ...(f.limit ? { limit: Number(f.limit) } : {}) }),
    }));
  }
  @Get('integrity/runs') @RequirePermission('integration.health.view') integrityRuns(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listIntegrityRuns(tx) }));
  }
  @Post('integrity/run') @HttpCode(200) @RequirePermission('integration.health.manage') integrityRun(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.integrity.run', (tx) => runIntegrityChecks(tx, 'MANUAL', this.runtime?.extraChecks ?? []));
  }
  @Post('integrity/findings/:id/acknowledge') @HttpCode(200) @RequirePermission('integration.health.manage') ack(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.integrity.ack', (tx) => closeFinding(tx, id, 'ACKNOWLEDGED', body), { id });
  }
  @Post('integrity/findings/:id/resolve') @HttpCode(200) @RequirePermission('integration.health.manage') resolve(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.integrity.resolve', (tx) => closeFinding(tx, id, 'RESOLVED', body), { id });
  }

  // ---- backups and DR exercises (UC-276, UC-401, UC-402) --------------------------------------------------------------------------------------------------------
  @Get('backups') @RequirePermission('integration.backup.manage') backupList(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listBackups(tx), configured: !!(this.backups.store && this.backups.secret) }));
  }
  @Post('backups') @HttpCode(201) @RequirePermission('integration.backup.manage') async backupRun(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    readIdempotencyKey(req.headers);
    if (!this.runtime) throw NOT_CONFIGURED;
    // a backup takes its own transactions (record, read, record), so it cannot run inside the idempotency wrapper; the Idempotency-Key is still required and the "already running" rule stops a double run
    void res;
    return runBackup(this.pool, this.ctx(req), 'MANUAL', this.backups);
  }
  @Post('backups/:id/verify') @HttpCode(200) @RequirePermission('integration.backup.manage') backupVerify(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.backup.verify', (tx) => verifyBackup(tx, id, this.backups), { id });
  }
  @Get('backup-verifications') @RequirePermission('integration.backup.manage') verifications(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ backupId?: string }>(q, ['backupId']);
    return this.read(req, async (tx) => ({ items: await listVerifications(tx, f.backupId) }));
  }
  @Get('dr-exercises') @RequirePermission('integration.backup.manage') exercises(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listExercises(tx), status: await exerciseStatus(tx) }));
  }
  @Post('dr-exercises') @HttpCode(201) @RequirePermission('integration.backup.manage') exercisePlan(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.dr.plan', (tx) => planExercise(tx, body));
  }
  @Post('dr-exercises/:id/complete') @HttpCode(200) @RequirePermission('integration.backup.manage') exerciseComplete(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.dr.complete', (tx) => completeExercise(tx, id, body), { id });
  }
  @Post('dr-exercises/:id/cancel') @HttpCode(200) @RequirePermission('integration.backup.manage') exerciseCancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.dr.cancel', (tx) => cancelExercise(tx, id), { id });
  }

  // ---- retention and deletion (UC-405) -------------------------------------------------------------------------------------------------------------------------
  @Get('retention') @RequirePermission('integration.retention.manage') retention(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listPolicies(tx) }));
  }
  @Put('retention/:dataClass') @RequirePermission('integration.retention.manage') retentionPut(
    @Req() req: AuthedRequest,
    @Param('dataClass') dataClass: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.retention.set', async (tx) => ({ items: await setPolicy(tx, dataClass, body) }), { dataClass });
  }
  @Post('retention/purge') @HttpCode(200) @RequirePermission('integration.retention.manage') purge(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.retention.purge', async (tx) => ({
      deleted: await purgeExpired(tx, async (locations) => void (await Promise.all(locations.map((l) => this.backups.store?.delete(l))))),
    }));
  }
  @Get('deletion-requests') @RequirePermission('integration.retention.manage') deletions(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string }>(q, ['status']);
    return this.read(req, async (tx) => ({ items: await listDeletions(tx, f.status) }));
  }
  @Post('deletion-requests') @HttpCode(201) @RequirePermission('integration.retention.manage') deletionRequest(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.deletion.request', (tx) =>
      requestDeletion(tx, body, async (t, id) => {
        try {
          await getCustomer(t, id);
          return true;
        } catch {
          return false;
        }
      }),
    );
  }
  @Post('deletion-requests/:id/approve') @HttpCode(200) @RequirePermission('integration.retention.manage') deletionApprove(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.deletion.approve', (tx) => decideDeletion(tx, id, true, body), { id });
  }
  @Post('deletion-requests/:id/reject') @HttpCode(200) @RequirePermission('integration.retention.manage') deletionReject(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.deletion.reject', (tx) => decideDeletion(tx, id, false, body), { id });
  }
  @Post('deletion-requests/:id/execute') @HttpCode(200) @RequirePermission('integration.retention.manage') deletionExecute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(
      req,
      res,
      'integration.deletion.execute',
      (tx) =>
        executeDeletion(tx, id, {
          outstanding: (t, cid) => customerOutstanding(t, cid),
          anonymise: async (t, cid, note) => {
            const c = await getCustomer(t, cid);
            return anonymizeCustomer(
              t,
              cid,
              { reason: note.slice(0, 500), confirm: `ANONYMIZE ${(c as { code: string }).code}` },
              { outstanding: (t2, x) => customerOutstanding(t2, x) },
            );
          },
        }),
      { id },
    );
  }

  // ---- alerts (UC-278) -----------------------------------------------------------------------------------------------------------------------------------------------
  @Get('alerts') @RequirePermission('integration.health.view') alerts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string }>(q, ['status']);
    return this.read(req, async (tx) => ({ items: await listAlerts(tx, f.status) }));
  }
  @Post('alerts/:id/acknowledge') @HttpCode(200) @RequirePermission('integration.health.manage') alertAck(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.alert.ack', (tx) => acknowledgeAlert(tx, id), { id });
  }

  // ---- idempotency keys (UC-397) -------------------------------------------------------------------------------------------------------------------------------
  @Get('idempotency/stats') @RequirePermission('integration.idempotency.view') idemStats(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => idempotencyStats(tx));
  }
  @Get('idempotency/keys') @RequirePermission('integration.idempotency.view') idemKeys(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ scope?: string; status?: string; limit?: string }>(q, ['scope', 'status', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listIdempotency(tx, {
        ...(f.scope ? { scope: f.scope } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
}
