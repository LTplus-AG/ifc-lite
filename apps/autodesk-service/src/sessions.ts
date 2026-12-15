/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { TokenManager, createAuthorizationRequest, parseAuthorizationCallback } from '@ifc-lite/oauth-pkce';
import type { SourceIdentity } from '@ifc-lite/plugin-api';
import type { AutodeskServiceConfig } from './config.js';
import { apsResponse, ServiceError } from './upstream.js';

const APS = 'https://developer.api.autodesk.com';
export interface Session {
  id: string;
  csrf: string;
  expiresAt: number;
  lastSeen: number;
  active: boolean;
  signInGeneration: number;
  tokens: TokenManager;
  identity?: SourceIdentity;
  transaction?: { state: string; verifier: string; expiresAt: number };
  operations: Set<AbortController>;
}
export interface PendingAuthorization {
  csrf: string; state: string; verifier: string; expiresAt: number;
}
/** A sign-in refused before its transaction was consumed, so the browser may retry the same callback. */
export class RetryableSignIn extends ServiceError {}
const transactionAad = Buffer.from('ifclite-autodesk-oauth-v1');
const maxConsumedTransactions = 10_000;
/** Bounded single-process store. Restart signs users out; never persists tokens to disk. */
export class Sessions {
  private closed = false;
  private readonly sessions = new Map<string, Session>();
  private readonly transactionKey = randomBytes(32);
  private readonly consumedTransactions = new Map<string, number>();
  /** Pending sign-ins whose callback is exchanging the code, so cancel and sign-out can still stop them. */
  private readonly exchanging = new Map<string, Session>();
  /** Stored-session slots held for admitted exchanges until each creates its session or fails. */
  private reservedForExchanges = 0;
  readonly cookieName: string;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  constructor(private readonly config: AutodeskServiceConfig) {
    this.cookieName = config.insecureLocalhost ? 'ifclite-autodesk' : '__Host-ifclite-autodesk';
    this.now = config.now ?? Date.now;
    const original = config.fetch ?? fetch;
    this.fetcher = async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('Authorization', `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`);
      if (typeof init?.body !== 'string' && !(init?.body instanceof URLSearchParams)) throw new Error('Expected an encoded Autodesk token request.');
      const body = new URLSearchParams(init.body);
      // APS rejects client_id in the form when confidential-client Basic auth is present.
      // TokenManager emits public-client forms, so normalize refresh grants here too.
      body.delete('client_id');
      return original(input, { ...init, body, headers, redirect: 'error', signal: AbortSignal.timeout(30_000) });
    };
  }
  close(): void {
    this.closed = true;
    for (const session of [...this.sessions.values(), ...this.exchanging.values()]) this.discard(session);
  }
  private assertOpen(): void {
    if (this.closed) throw new ServiceError(503, 'service-stopping', 'The Autodesk service is stopping.');
  }
  private cookieValue(request: Request): string | undefined {
    return (request.headers.get('cookie') ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${this.cookieName}=`))?.slice(this.cookieName.length + 1);
  }
  private setCookie(value: string, maxAge: number): string {
    return `${this.cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; ${this.config.insecureLocalhost ? '' : 'Secure; '}Max-Age=${maxAge}`;
  }
  cookie(session?: Session): string {
    return this.setCookie(session?.id ?? '', session ? 8 * 3600 : 0);
  }
  bootstrap(request: Request): string | undefined {
    return /^bootstrap\.([A-Za-z0-9_-]{43})$/.exec(this.cookieValue(request) ?? '')?.[1];
  }
  newBootstrap(): string { return randomBytes(32).toString('base64url'); }
  bootstrapCookie(csrf: string): string {
    return this.setCookie(`bootstrap.${csrf}`, 300);
  }
  pendingAuthorization(request: Request): PendingAuthorization | undefined {
    const match = /^oauth\.([A-Za-z0-9_-]{64,1024})$/.exec(this.cookieValue(request) ?? '');
    if (!match) return undefined;
    try {
      const packed = Buffer.from(match[1], 'base64url');
      if (packed.length < 29) return undefined;
      const decipher = createDecipheriv('aes-256-gcm', this.transactionKey, packed.subarray(0, 12));
      decipher.setAAD(transactionAad); decipher.setAuthTag(packed.subarray(12, 28));
      const value: unknown = JSON.parse(Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString('utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
      const raw = value as Record<string, unknown>;
      if (typeof raw.csrf !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(raw.csrf) ||
          typeof raw.state !== 'string' || !/^[A-Za-z0-9_-]{22,128}$/.test(raw.state) ||
          typeof raw.verifier !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(raw.verifier) ||
          typeof raw.expiresAt !== 'number' || !Number.isSafeInteger(raw.expiresAt) || raw.expiresAt <= this.now()) return undefined;
      return { csrf: raw.csrf, state: raw.state, verifier: raw.verifier, expiresAt: raw.expiresAt };
    } catch { return undefined; } // swallow-ok: malformed or stale client-held OAuth state is unauthenticated.
  }
  pendingCookie(transaction: PendingAuthorization): string {
    const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', this.transactionKey, iv); cipher.setAAD(transactionAad);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(transaction), 'utf8'), cipher.final()]);
    const value = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
    return this.setCookie(`oauth.${value}`, 300);
  }
  get(request: Request): Session | undefined {
    this.prune();
    const id = this.cookieValue(request);
    const session = id ? this.sessions.get(id) : undefined;
    if (session?.active) session.lastSeen = this.now();
    return session?.active ? session : undefined;
  }
  private makeSession(): Session {
    let raw: string | undefined;
    return {
      id: randomBytes(32).toString('base64url'), csrf: randomBytes(32).toString('base64url'),
      expiresAt: this.now() + 8 * 3600_000, lastSeen: this.now(), active: true, signInGeneration: 0, operations: new Set(),
      tokens: new TokenManager({
        clientId: this.config.clientId, tokenEndpoint: `${APS}/authentication/v2/token`, fetch: this.fetcher,
        storageKey: 'tokens', storage: {
          get: async () => raw,
          set: async (_key, value) => { raw = value; },
          delete: async () => { raw = undefined; },
        }, now: this.now,
        // Native SDK work can hold this token for the entire 15-minute job.
        refreshSkewMs: 16 * 60_000,
      }),
    };
  }
  private create(): Session {
    this.assertOpen();
    this.prune();
    if (this.sessions.size + this.reservedForExchanges >= (this.config.maxSessions ?? 1000)) throw new ServiceError(503, 'session-capacity', 'Autodesk connections are at capacity. Try again later.');
    const session = this.makeSession();
    this.sessions.set(session.id, session);
    return session;
  }
  private prune(): void {
    for (const session of this.sessions.values()) {
      if (session.expiresAt <= this.now() || session.lastSeen + 30 * 60_000 <= this.now()) this.discard(session);
    }
  }
  discard(session: Session): void {
    session.active = false;
    session.transaction = undefined;
    for (const controller of session.operations) controller.abort();
    this.sessions.delete(session.id);
    void session.tokens.clear();
  }
  cancelSignIn(session: Session): void {
    session.signInGeneration++;
    session.transaction = undefined;
  }
  private authorizationRequest() {
    return createAuthorizationRequest({
      authorizationEndpoint: `${APS}/authentication/v2/authorize`, clientId: this.config.clientId,
      redirectUri: `${this.config.origin}/api/autodesk/callback`, scope: 'data:read user-profile:read',
    });
  }
  async authorize(session: Session): Promise<{ url: string; state: string }> {
    const generation = session.signInGeneration;
    const request = await this.authorizationRequest();
    if (!session.active || generation !== session.signInGeneration) throw new ServiceError(401, 'signed-out', 'Sign in with Autodesk again.');
    session.signInGeneration++;
    session.transaction = { state: request.state, verifier: request.codeVerifier, expiresAt: this.now() + 5 * 60_000 };
    return { url: request.url, state: request.state };
  }
  async authorizeBootstrap(csrf: string, previous?: PendingAuthorization): Promise<{ url: string; state: string; transaction: PendingAuthorization }> {
    this.assertOpen();
    if (previous) this.cancelPending(previous);
    const request = await this.authorizationRequest();
    return { url: request.url, state: request.state, transaction: { csrf, state: request.state, verifier: request.codeVerifier, expiresAt: this.now() + 5 * 60_000 } };
  }
  cancelPending(transaction: PendingAuthorization): void {
    this.consumePending(transaction);
    // The cancelled exchange keeps its slot until its token request settles: that request cannot be aborted.
    const exchanging = this.exchanging.get(transaction.state); if (exchanging) this.cancelSignIn(exchanging);
  }
  private consumePending(transaction: PendingAuthorization): boolean {
    for (const [state, expires] of this.consumedTransactions) if (expires <= this.now()) this.consumedTransactions.delete(state);
    if (this.consumedTransactions.has(transaction.state)) return false;
    while (this.consumedTransactions.size >= maxConsumedTransactions) {
      const oldest = this.consumedTransactions.keys().next().value as string | undefined;
      if (!oldest) break; this.consumedTransactions.delete(oldest);
    }
    this.consumedTransactions.set(transaction.state, transaction.expiresAt); return true;
  }
  async callback(request: Request, session: Session, beforeCreate?: () => void): Promise<Session> {
    const generation = session.signInGeneration;
    const transaction = session.transaction;
    session.transaction = undefined; // Single-use, even on denial or failed exchange.
    if (!transaction || transaction.expiresAt < this.now()) throw new ServiceError(400, 'expired-transaction', 'Autodesk sign-in expired. Try again.');
    const callback = parseAuthorizationCallback(request.url, { expectedRedirectOrigin: this.config.origin, expectedState: transaction.state });
    const response = await this.fetcher(`${APS}/authentication/v2/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: callback.code,
        redirect_uri: `${this.config.origin}/api/autodesk/callback`, code_verifier: transaction.verifier }),
    });
    if (!response.ok) {
      console.warn('Autodesk token exchange rejected', response.status);
      throw new ServiceError(401, 'exchange-failed', 'Autodesk sign-in could not be completed.');
    }
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== 'object') throw new ServiceError(502, 'invalid-token', 'Invalid Autodesk token response.');
    const value = payload as Record<string, unknown>;
    if (typeof value.access_token !== 'string' || typeof value.expires_in !== 'number' || value.expires_in <= 0) throw new ServiceError(502, 'invalid-token', 'Invalid Autodesk token response.');
    if (!session.active || generation !== session.signInGeneration) throw new ServiceError(401, 'signed-out', 'Autodesk sign-in was cancelled.');
    // Rotate the opaque session at login; tokens never enter browser cookies. A signed-in re-authorize replaces
    // its own stored session, so it needs no new slot: the new session joins the store only when it takes over.
    const rotating = this.sessions.get(session.id) === session;
    beforeCreate?.(); const signedIn = rotating ? this.makeSession() : this.create();
    await signedIn.tokens.setTokens({ accessToken: value.access_token, expiresAt: this.now() + value.expires_in * 1000,
      refreshToken: typeof value.refresh_token === 'string' ? value.refresh_token : undefined });
    try {
      signedIn.identity = await this.identity(signedIn);
      if (!session.active || generation !== session.signInGeneration) throw new ServiceError(401, 'signed-out', 'Autodesk sign-in was cancelled.');
      this.discard(session);
      if (rotating) this.sessions.set(signedIn.id, signedIn);
      return signedIn;
    } catch (error) {
      this.discard(signedIn);
      throw error;
    }
  }
  async callbackPending(request: Request, transaction: PendingAuthorization): Promise<Session> {
    this.assertOpen();
    // Each admitted exchange reserves the stored session it will create, as pending sign-ins did when they were
    // stored sessions, so a full store refuses here with the code unspent rather than failing in create().
    this.prune();
    if (this.reservedForExchanges + this.sessions.size >= (this.config.maxSessions ?? 1000)) throw new RetryableSignIn(503, 'session-capacity', 'Autodesk connections are at capacity. Try again later.');
    if (!this.consumePending(transaction)) throw new ServiceError(400, 'expired-transaction', 'Autodesk sign-in expired. Try again.');
    const session = this.makeSession();
    session.transaction = { state: transaction.state, verifier: transaction.verifier, expiresAt: transaction.expiresAt };
    this.exchanging.set(transaction.state, session); this.reservedForExchanges++;
    let reserved = true; const unreserve = () => { if (reserved) { reserved = false; this.reservedForExchanges--; } };
    // The reservation hands over to create(), so the sign-in never counts twice while its identity loads.
    try { return await this.callback(request, session, unreserve); } finally { unreserve(); this.exchanging.delete(transaction.state); }
  }
  async identity(session: Session): Promise<SourceIdentity> {
    const response = await apsResponse(this.config.fetch ?? fetch, 'https://api.userprofile.autodesk.com/userinfo', await session.tokens.getValidAccessToken(), 'US');
    const value: unknown = await response.json();
    if (!value || typeof value !== 'object' || !('sub' in value) || typeof value.sub !== 'string' || !value.sub) throw new ServiceError(502, 'invalid-identity', 'Autodesk returned no user identity.');
    return { id: value.sub, displayName: 'name' in value && typeof value.name === 'string' ? value.name : undefined,
      email: 'email' in value && typeof value.email === 'string' ? value.email : undefined };
  }
}
