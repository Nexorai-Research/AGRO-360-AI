// Keycloak adapter (ADR-A2): implements the #identity IdentityProvider port with the Keycloak Admin REST API. Single realm, tenant as a user attribute.
// Vendor access lives here, never in modules. All operations are idempotent (event redelivery is safe). Secrets come from the environment, never from code.
import type { IdentityProvider, IdpSession } from '#identity';

export interface KeycloakConfig {
  baseUrl: string;
  realm: string;
  adminUser: string;
  adminPassword: string;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
}

type Json = Record<string, any>;

export class KeycloakAdmin implements IdentityProvider {
  private readonly cfg: KeycloakConfig;
  private readonly f: typeof fetch;
  private token: { value: string; until: number } | null = null;
  constructor(cfg: KeycloakConfig) {
    this.cfg = cfg;
    this.f = cfg.fetchImpl ?? fetch;
  }

  private async adminToken(): Promise<string> {
    if (this.token && this.token.until > Date.now() + 5_000) return this.token.value;
    const r = await this.f(`${this.cfg.baseUrl}/realms/master/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: this.cfg.adminUser, password: this.cfg.adminPassword }),
    });
    if (!r.ok) throw new Error(`keycloak admin token failed: ${r.status}`);
    const j = (await r.json()) as { access_token: string; expires_in: number };
    this.token = { value: j.access_token, until: Date.now() + j.expires_in * 1000 };
    return j.access_token;
  }

  private async call(method: string, path: string, body?: unknown, ok: number[] = [200, 201, 204]): Promise<{ status: number; data: any; headers: Headers }> {
    const res = await this.f(`${this.cfg.baseUrl}/admin/realms/${this.cfg.realm}${path}`, {
      method,
      headers: { authorization: `Bearer ${await this.adminToken()}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!ok.includes(res.status)) throw new Error(`keycloak ${method} ${path} -> ${res.status}`); // body deliberately not echoed: it may contain user data
    return { status: res.status, data: text ? JSON.parse(text) : null, headers: res.headers };
  }

  async createUser(u: { username: string; email: string | null; fullName: string; mobile: string; tenantId: string }): Promise<{ sub: string }> {
    const found = (await this.call('GET', `/users?username=${encodeURIComponent(u.username)}&exact=true`)).data as Json[];
    if (found[0]) {
      // Idempotent re-delivery: the account must belong to the SAME franchise, otherwise refuse (never adopt another franchise's account).
      if (found[0].attributes?.tenant_id?.[0] !== u.tenantId) throw new Error('keycloak user exists for a different franchise');
      return { sub: found[0].id as string };
    }
    const [first = u.fullName, ...rest] = u.fullName.split(' ');
    const r = await this.call('POST', '/users', {
      username: u.username,
      email: u.email ?? undefined,
      firstName: first,
      lastName: rest.join(' ') || '-',
      enabled: true,
      emailVerified: false,
      requiredActions: ['UPDATE_PASSWORD'],
      attributes: { tenant_id: [u.tenantId], mobile: [u.mobile] },
    });
    const sub = r.headers.get('location')?.split('/').pop();
    if (!sub) throw new Error('keycloak did not return the new user id');
    return { sub };
  }

  async emailExists(email: string): Promise<boolean> {
    const found = (await this.call('GET', `/users?email=${encodeURIComponent(email.toLowerCase())}&exact=true`)).data as Json[];
    return found.length > 0;
  }

  async sendInvite(sub: string): Promise<void> {
    await this.call('PUT', `/users/${sub}/execute-actions-email?lifespan=259200`, ['UPDATE_PASSWORD']); // 72 hours (UC-004 invite validity)
  }
  /** A one-time password: Keycloak makes the person change it at the first sign-in (the password itself is never logged or echoed). */
  async setTemporaryPassword(sub: string, password: string): Promise<void> {
    await this.call('PUT', `/users/${sub}/reset-password`, { type: 'password', value: password, temporary: true });
  }
  async passwordSetAt(sub: string): Promise<Date | null> {
    const creds = (await this.call('GET', `/users/${sub}/credentials`)).data as Json[];
    const pw = (Array.isArray(creds) ? creds : []).find((c) => c.type === 'password');
    return typeof pw?.createdDate === 'number' ? new Date(pw.createdDate) : null;
  }
  async setEnabled(sub: string, enabled: boolean): Promise<void> {
    const cur = (await this.call('GET', `/users/${sub}`)).data as Json;
    if (cur.enabled !== enabled) await this.call('PUT', `/users/${sub}`, { ...cur, enabled });
  }
  async revokeSessions(sub: string): Promise<void> {
    await this.call('POST', `/users/${sub}/logout`);
  }
  async listSessions(sub: string): Promise<IdpSession[]> {
    const s = (await this.call('GET', `/users/${sub}/sessions`)).data as Json[];
    return s.map((x) => ({
      id: x.id,
      ip: x.ipAddress ?? null,
      browser: Object.values((x.clients ?? {}) as Record<string, string>)[0] ?? null,
      startedAt: new Date(x.start).toISOString(),
      lastAccessAt: new Date(x.lastAccess).toISOString(),
    }));
  }
  async revokeSession(sub: string, sessionId: string): Promise<boolean> {
    if (!(await this.listSessions(sub)).some((s) => s.id === sessionId)) return false;
    await this.call('DELETE', `/sessions/${sessionId}`, undefined, [200, 204, 404]);
    return true;
  }
  async unlock(sub: string): Promise<void> {
    await this.call('DELETE', `/attack-detection/brute-force/users/${sub}`);
  }
  async resetMfa(sub: string): Promise<void> {
    const creds = (await this.call('GET', `/users/${sub}/credentials`)).data as Json[];
    for (const c of creds.filter((x) => x.type === 'otp')) await this.call('DELETE', `/users/${sub}/credentials/${c.id}`);
    const cur = (await this.call('GET', `/users/${sub}`)).data as Json;
    const actions = new Set<string>(cur.requiredActions ?? []);
    actions.add('CONFIGURE_TOTP');
    await this.call('PUT', `/users/${sub}`, { ...cur, requiredActions: [...actions] });
  }
}
