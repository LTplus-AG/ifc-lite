/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createAuthorizationRequest, parseAuthorizationCallback } from '@ifc-lite/oauth-pkce';
import type { SourceIdentity } from '@ifc-lite/plugin-api';
import { CloudError, endpoints, OPERATIONS_PER_ACCOUNT, type AppCredentials, type CloudConfig, type Vendor } from './config.js';
import { readJson } from './bounded.js';
import { downloadStore } from './download-file.js';
import { PrincipalSlots } from './principal-slots.js';
export interface CloudSession {
  id: string; csrf: string; active: boolean; expiresAt: number; lastSeen: number;
  vendor: Vendor; generation: number; identity?: SourceIdentity;
  token?: { access: string; refresh?: string; expires: number };
  refresh?: Promise<string>;
  transaction?: { state: string; verifier: string; expires: number };
  operations: Set<AbortController>;
}
export interface CloudPendingAuthorization {
  vendor: Vendor; csrf: string; state: string; verifier: string; expires: number;
}
const opaque = () => randomBytes(32).toString('base64url');
/** A sign-in refused before its transaction was consumed, so the browser may retry the same callback. */
export class RetryableSignIn extends CloudError {}
const transactionAad = Buffer.from('ifclite-cloud-oauth-v1');
const maxConsumedTransactions = 10_000;
/** Operation-slot bucket shared by all login work before an account is known. */
const unsignedPrincipal = 'unsigned';
export class CloudSessions {
  private readonly entries = new Map<string, CloudSession>();
  private readonly transactionKey = randomBytes(32);
  private readonly consumedTransactions = new Map<string, number>();
  /** Pending sign-ins whose callback is exchanging the code, so cancel and sign-out can still stop them. */
  private readonly exchanging = new Map<string, CloudSession>();
  private closed = false;
  private readonly operations: PrincipalSlots<string>;
  private readonly pending = new Set<Promise<void>>();
  readonly downloads;
  readonly now: () => number;
  readonly fetcher: typeof fetch;
  constructor(readonly config: CloudConfig) {
    const capacity = config.maxOperations ?? 32;
    this.operations = new PrincipalSlots(capacity, Math.max(OPERATIONS_PER_ACCOUNT, Math.floor(capacity / 2)));
    this.now = config.now ?? Date.now; this.fetcher = config.fetch ?? fetch; this.downloads = downloadStore(config.downloadDirectory); }
  private assertOpen(): void {
    if (this.closed) throw new CloudError(503, 'capacity', 'Cloud connections are at capacity.');
  }
  private cookieValue(request: Request, vendor: Vendor): string | undefined {
    const name = `${this.config.insecureLocalhost ? '' : '__Host-'}ifclite-cloud-${vendor}=`;
    return request.headers.get('cookie')?.split(';').map(v => v.trim()).find(v => v.startsWith(name))?.slice(name.length);
  }
  private setCookie(vendor: Vendor, value: string, maxAge: number): string {
    return `${this.config.insecureLocalhost ? '' : '__Host-'}ifclite-cloud-${vendor}=${value}; Path=/; HttpOnly; SameSite=Lax; ${this.config.insecureLocalhost ? '' : 'Secure; '}Max-Age=${maxAge}`;
  }
  cookie(vendor: Vendor, session?: CloudSession): string {
    return this.setCookie(vendor, session?.id ?? '', session ? 28800 : 0);
  }
  bootstrap(request: Request, vendor: Vendor): string | undefined {
    return /^bootstrap\.([A-Za-z0-9_-]{43})$/.exec(this.cookieValue(request, vendor) ?? '')?.[1];
  }
  newBootstrap(): string { return opaque(); }
  bootstrapCookie(vendor: Vendor, csrf: string): string {
    return this.setCookie(vendor, `bootstrap.${csrf}`, 300);
  }
  pendingAuthorization(request: Request, vendor: Vendor): CloudPendingAuthorization | undefined {
    const match = /^oauth\.([A-Za-z0-9_-]{64,1024})$/.exec(this.cookieValue(request, vendor) ?? '');
    if (!match) return undefined;
    try {
      const packed = Buffer.from(match[1], 'base64url');
      if (packed.length < 29) return undefined;
      const decipher = createDecipheriv('aes-256-gcm', this.transactionKey, packed.subarray(0, 12));
      decipher.setAAD(transactionAad); decipher.setAuthTag(packed.subarray(12, 28));
      const value: unknown = JSON.parse(Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString('utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
      const raw = value as Record<string, unknown>;
      if (raw.vendor !== vendor || typeof raw.csrf !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(raw.csrf) ||
          typeof raw.state !== 'string' || !/^[A-Za-z0-9_-]{22,128}$/.test(raw.state) ||
          typeof raw.verifier !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(raw.verifier) ||
          typeof raw.expires !== 'number' || !Number.isSafeInteger(raw.expires) || raw.expires <= this.now()) return undefined;
      return { vendor, csrf: raw.csrf, state: raw.state, verifier: raw.verifier, expires: raw.expires };
    } catch { return undefined; } // swallow-ok: malformed or stale client-held OAuth state is unauthenticated.
  }
  pendingCookie(transaction: CloudPendingAuthorization): string {
    const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', this.transactionKey, iv); cipher.setAAD(transactionAad);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(transaction), 'utf8'), cipher.final()]);
    const value = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
    return this.setCookie(transaction.vendor, `oauth.${value}`, 300);
  }
  get(request: Request, vendor: Vendor): CloudSession | undefined {
    for (const entry of this.entries.values()) if (entry.expiresAt <= this.now() || entry.lastSeen + 30 * 60_000 <= this.now()) this.discard(entry);
    const id = this.cookieValue(request, vendor);
    const session = id ? this.entries.get(id) : undefined;
    if (!session?.active || session.vendor !== vendor) return undefined;
    session.lastSeen = this.now(); return session;
  }
  private makeSession(vendor: Vendor): CloudSession {
    return { id: opaque(), csrf: opaque(), vendor, active: true, generation: 0, expiresAt: this.now() + 8 * 3600_000, lastSeen: this.now(), operations: new Set() };
  }
  create(vendor: Vendor): CloudSession {
    this.assertOpen();
    if (this.entries.size >= (this.config.maxSessions ?? 1000)) throw new CloudError(503, 'capacity', 'Cloud connections are at capacity.');
    const session = this.makeSession(vendor);
    this.entries.set(session.id, session); return session;
  }
  discard(session: CloudSession): void {
    session.active = false; session.generation++; session.token = undefined; session.transaction = undefined;
    for (const controller of session.operations) controller.abort(); this.entries.delete(session.id);
  }
  async close(timeoutMs = 5000): Promise<void> {
    this.closed = true; for (const session of [...this.entries.values(), ...this.exchanging.values()]) this.discard(session);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => { timer = setTimeout(() => { console.warn('Cloud cleanup deadline reached'); resolve(); }, timeoutMs); });
    try { await Promise.race([Promise.all([...this.pending]).then(() => undefined), timeout]); }
    finally { if (timer) clearTimeout(timer); }
  }
  cancel(session: CloudSession): void { session.generation++; session.transaction = undefined; for (const controller of session.operations) controller.abort(); }
  operation(session: CloudSession, timeout = 30_000, external?: AbortSignal): { signal: AbortSignal; done: () => void } {
    if (!session.active) throw new CloudError(401, 'signed-out', 'Sign in again.');
    // Before the callback resolves an account, all login work shares one bucket: per-provider buckets
    // would let fresh cookies across both providers fill the whole pool.
    const principal = session.identity ? `${session.vendor}:${session.identity.id}` : unsignedPrincipal;
    const releaseSlot = this.operations.tryAcquire(principal);
    if (!releaseSlot) throw new CloudError(503, 'busy', 'Cloud service is busy. Try again.');
    const controller = new AbortController(); session.operations.add(controller); let finished = false;
    let settled: (() => void) | undefined; const pending = new Promise<void>(resolve => { settled = resolve; }); this.pending.add(pending);
    const signals = [controller.signal, AbortSignal.timeout(timeout)]; if (external) signals.push(external);
    return { signal: AbortSignal.any(signals), done: () => { if (!finished) {
      finished = true; session.operations.delete(controller); releaseSlot();
      this.pending.delete(pending); settled?.();
    } } };
  }
  private authorizationRequest(vendor: Vendor, app: AppCredentials) {
    const endpoint = endpoints(vendor, app);
    return createAuthorizationRequest({ authorizationEndpoint: endpoint.authorize, clientId: app.clientId,
      redirectUri: `${this.config.origin}/api/cloud/${vendor}/callback`, scope: endpoint.scope,
      extraParams: vendor === 'msgraph' ? { prompt: 'select_account' } : undefined });
  }
  async authorize(session: CloudSession): Promise<{ url: string; state: string }> {
    const app = this.config.apps[session.vendor]; if (!app) throw new CloudError(503, 'unconfigured', 'This cloud source is not configured.');
    this.cancel(session); const generation = session.generation;
    const auth = await this.authorizationRequest(session.vendor, app);
    if (!session.active || generation !== session.generation) throw new CloudError(401, 'cancelled', 'Sign-in cancelled.');
    session.transaction = { state: auth.state, verifier: auth.codeVerifier, expires: this.now() + 5 * 60_000 };
    return { url: auth.url, state: auth.state };
  }
  async authorizeBootstrap(vendor: Vendor, csrf: string, previous?: CloudPendingAuthorization): Promise<{ url: string; state: string; transaction: CloudPendingAuthorization }> {
    this.assertOpen();
    if (previous) this.cancelPending(previous);
    const app = this.config.apps[vendor]; if (!app) throw new CloudError(503, 'unconfigured', 'This cloud source is not configured.');
    const auth = await this.authorizationRequest(vendor, app);
    return { url: auth.url, state: auth.state, transaction: { vendor, csrf, state: auth.state, verifier: auth.codeVerifier, expires: this.now() + 5 * 60_000 } };
  }
  cancelPending(transaction: CloudPendingAuthorization): void {
    this.consumePending(transaction);
    // A cancelled exchange gives its capacity back now, not when the provider answers.
    const exchanging = this.exchanging.get(transaction.state); if (exchanging) { this.cancel(exchanging); this.exchanging.delete(transaction.state); }
  }
  private consumePending(transaction: CloudPendingAuthorization): boolean {
    for (const [state, expires] of this.consumedTransactions) if (expires <= this.now()) this.consumedTransactions.delete(state);
    if (this.consumedTransactions.has(transaction.state)) return false;
    while (this.consumedTransactions.size >= maxConsumedTransactions) {
      const oldest = this.consumedTransactions.keys().next().value as string | undefined;
      if (!oldest) break; this.consumedTransactions.delete(oldest);
    }
    this.consumedTransactions.set(transaction.state, transaction.expires); return true;
  }
  private async grant(session: CloudSession, fields: Record<string, string>): Promise<NonNullable<CloudSession['token']>> {
    const app = this.config.apps[session.vendor]; if (!app) throw new CloudError(503, 'unconfigured', 'This cloud source is not configured.');
    const op = this.operation(session);
    try {
      const response = await this.fetcher(endpoints(session.vendor, app).token, { method: 'POST', redirect: 'error', signal: op.signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...fields, client_id: app.clientId, client_secret: app.clientSecret }) });
      if (!response.ok) { await response.body?.cancel(); throw new CloudError(401, 'authorization-expired', 'Cloud authorization expired. Sign in again.'); }
      const value = await readJson(response, 64 * 1024);
      if (!value || typeof value !== 'object') throw new CloudError(502, 'invalid-token', 'Invalid cloud authorization response.');
      const raw = value as Record<string, unknown>;
      if (typeof raw.access_token !== 'string' || !raw.access_token || typeof raw.expires_in !== 'number' || !Number.isFinite(raw.expires_in) || raw.expires_in <= 0) throw new CloudError(502, 'invalid-token', 'Invalid cloud authorization response.');
      return { access: raw.access_token, expires: this.now() + raw.expires_in * 1000, refresh: session.vendor === 'msgraph' && typeof raw.refresh_token === 'string' ? raw.refresh_token : undefined };
    } finally { op.done(); }
  }
  async access(session: CloudSession): Promise<string> {
    if (!session.active || !session.token) throw new CloudError(401, 'signed-out', 'Sign in again.');
    if (session.token.expires > this.now() + 30_000) return session.token.access;
    if (!session.token.refresh) { this.discard(session); throw new CloudError(401, 'authorization-expired', 'Cloud authorization expired. Sign in again.'); }
    if (session.refresh) return session.refresh;
    const refresh = session.token.refresh; const generation = session.generation;
    session.refresh = (async () => {
      try {
        const next = await this.grant(session, { grant_type: 'refresh_token', refresh_token: refresh });
        if (!session.active || generation !== session.generation) throw new CloudError(401, 'signed-out', 'Sign in again.');
        session.token = { ...next, refresh: next.refresh ?? refresh }; return next.access;
      } catch (error) { if (error instanceof CloudError && error.status === 401) this.discard(session); throw error; }
      finally { session.refresh = undefined; }
    })(); return session.refresh;
  }
  async callback(request: Request, session: CloudSession): Promise<CloudSession> {
    const transaction = session.transaction; const generation = session.generation; session.transaction = undefined;
    if (!transaction || transaction.expires <= this.now()) throw new CloudError(400, 'expired-transaction', 'Sign-in expired.');
    const callback = parseAuthorizationCallback(request.url, { expectedRedirectOrigin: this.config.origin, expectedState: transaction.state });
    const token = await this.grant(session, { grant_type: 'authorization_code', code: callback.code, code_verifier: transaction.verifier, redirect_uri: `${this.config.origin}/api/cloud/${session.vendor}/callback` });
    // A provider may answer after cancel despite the abort; do not spend an identity call on that token.
    if (!session.active || generation !== session.generation) throw new CloudError(401, 'cancelled', 'Sign-in cancelled.');
    const op = this.operation(session);
    let identity: SourceIdentity;
    try {
      const response = await this.fetcher(session.vendor === 'dropbox' ? 'https://api.dropboxapi.com/2/users/get_current_account' : 'https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName', {
        method: session.vendor === 'dropbox' ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token.access}`, 'Content-Type': 'application/json' },
        body: session.vendor === 'dropbox' ? 'null' : undefined, redirect: 'error', signal: op.signal });
      if (!response.ok) { await response.body?.cancel(); throw new CloudError(502, 'identity-failed', 'Cloud account could not be loaded.'); }
      const raw = await readJson(response, 64 * 1024);
      if (!raw || typeof raw !== 'object') throw new CloudError(502, 'identity-failed', 'Cloud account could not be loaded.');
      const value = raw as Record<string, unknown>; const id = session.vendor === 'dropbox' ? value.account_id : value.id;
      if (typeof id !== 'string' || !id) throw new CloudError(502, 'identity-failed', 'Cloud account returned no identity.');
      const name = value.name && typeof value.name === 'object' ? (value.name as Record<string, unknown>).display_name : value.displayName;
      const email = value.email ?? value.mail ?? value.userPrincipalName;
      identity = { id, displayName: typeof name === 'string' ? name : undefined, email: typeof email === 'string' ? email : undefined };
    } finally { op.done(); }
    if (!session.active || generation !== session.generation) throw new CloudError(401, 'cancelled', 'Sign-in cancelled.');
    this.discard(session); const signedIn = this.create(session.vendor); signedIn.token = token; signedIn.identity = identity; return signedIn;
  }
  async callbackPending(request: Request, transaction: CloudPendingAuthorization): Promise<CloudSession> {
    this.assertOpen();
    // Refuse before consuming, so a busy or full service leaves the sign-in usable for a retry. Nothing
    // awaits between this check and grant()'s tryAcquire, so the slot cannot be taken in between.
    if (!this.operations.canAcquire(unsignedPrincipal)) throw new RetryableSignIn(503, 'busy', 'Cloud service is busy. Try again.');
    // Each exchange in flight will need a stored session, so both count against maxSessions.
    if (this.entries.size + this.exchanging.size >= (this.config.maxSessions ?? 1000)) throw new RetryableSignIn(503, 'capacity', 'Cloud connections are at capacity.');
    if (!this.consumePending(transaction)) throw new CloudError(400, 'expired-transaction', 'Sign-in expired.');
    const session = this.makeSession(transaction.vendor);
    session.transaction = { state: transaction.state, verifier: transaction.verifier, expires: transaction.expires };
    this.exchanging.set(transaction.state, session);
    try { return await this.callback(request, session); } finally { this.exchanging.delete(transaction.state); }
  }
}
