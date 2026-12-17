/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The queue bot's only door to GitHub (build plan D-1).
 *
 * - GitHub App JWT -> installation token, cached and refreshed before 50 min.
 * - Conditional GETs through an ETag store (a 304 is free of primary quota).
 * - Primary and secondary rate-limit backoff, bounded per call.
 * - A per-tick request budget, so one tick can never drain the hourly quota.
 * - Retry rules that never resend an ambiguous write: only GETs retry on
 *   5xx or transport failures. Writes retry only when GitHub rejected them
 *   outright (rate limit, expired token), and not at all with `retry: false`.
 *
 * Runs on `fetch` and Web Crypto only (Cloudflare Workers, Node 22+). It does
 * not log; callers get structured errors and an optional `onEvent` hook whose
 * payloads never carry credentials.
 */

import { importAppPrivateKey, signAppJwt } from './app-jwt.js';
import type { ClientEvent, ClientStats, GitHubAuth, GitHubClientOptions, GitHubResponse, HttpMethod, RequestOptions } from './client-types.js';
import { BudgetExceededError, GitHubApiError, GitHubGraphQLError, GitHubTransportError, RateLimitError } from './errors.js';
import { MemoryEtagStore, type EtagStore } from './etag-store.js';
import { backoffMs, isRecord, messageOf, nextLink, parseJson, rateLimitSignal } from './http-util.js';

export type { ClientEvent, ClientStats, GitHubAuth, GitHubClientOptions, GitHubResponse, HttpMethod, RequestOptions } from './client-types.js';

const TOKEN_MAX_AGE_MS = 50 * 60 * 1000;
const TOKEN_EXPIRY_MARGIN_MS = 5 * 60 * 1000;
const API_VERSION = '2022-11-28';

interface CachedToken {
  token: string;
  refreshAt: number;
}

export class GitHubClient {
  private readonly auth: GitHubAuth;
  private readonly fetchImpl: typeof fetch;
  private readonly apiBase: string;
  private readonly userAgent: string;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly etags: EtagStore;
  private readonly maxRateLimitWaitMs: number;
  private readonly maxRetries: number;
  private readonly onEvent: ((event: ClientEvent) => void) | undefined;

  private budget: number;
  private spent = 0;
  private keyPromise: Promise<CryptoKey> | undefined;
  private cachedToken: CachedToken | undefined;
  private tokenPromise: Promise<string> | undefined;
  /** Epoch ms before which the primary quota is known to be empty. */
  private primaryBlockedUntil = 0;
  private readonly counters: ClientStats = { sent: 0, notModified: 0, tokenRequests: 0, rateLimitWaits: 0 };

  constructor(options: GitHubClientOptions) {
    this.auth = options.auth;
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.apiBase = (options.apiBase ?? 'https://api.github.com').replace(/\/+$/, '');
    this.userAgent = options.userAgent ?? 'ifc-lite-queue-bot';
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.etags = options.etagStore ?? new MemoryEtagStore();
    this.budget = options.requestBudget ?? 200;
    this.maxRateLimitWaitMs = options.maxRateLimitWaitMs ?? 60_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.onEvent = options.onEvent;
  }

  /** Starts a new tick: resets the request budget (optionally to a new size). */
  beginTick(budget?: number): void {
    if (budget !== undefined) this.budget = budget;
    this.spent = 0;
  }

  /**
   * Runs `fn` on a request budget of its own, then restores the tick's budget
   * and spend. For operator commands between ticks: a tick that used its
   * whole budget must not refuse them, and they must not refill the tick's.
   * The caller keeps `fn` from overlapping a tick (the queue's lock does).
   */
  async withBudget<T>(budget: number, fn: () => Promise<T>): Promise<T> {
    const saved = { budget: this.budget, spent: this.spent };
    this.budget = budget;
    this.spent = 0;
    try {
      return await fn();
    } finally {
      this.budget = saved.budget;
      this.spent = saved.spent;
    }
  }

  /** The API origin `Link` headers are validated against (`linkRel`). */
  get baseUrl(): string {
    return this.apiBase;
  }

  /** Most requests one GET can send: the first try, `maxRetries` retries and one token-refresh resend (App auth only, so an upper bound for token auth). */
  get maxSendsPerGet(): number {
    return this.maxRetries + 2;
  }

  get remainingBudget(): number {
    return Math.max(0, this.budget - this.spent);
  }

  get stats(): Readonly<ClientStats> {
    return { ...this.counters };
  }

  get<T>(path: string, options: Omit<RequestOptions, 'body'> = {}): Promise<GitHubResponse<T>> {
    return this.request<T>('GET', path, options);
  }

  post<T>(path: string, body: unknown, options: Omit<RequestOptions, 'body'> = {}): Promise<GitHubResponse<T>> {
    return this.request<T>('POST', path, { ...options, body });
  }

  patch<T>(path: string, body: unknown, options: Omit<RequestOptions, 'body'> = {}): Promise<GitHubResponse<T>> {
    return this.request<T>('PATCH', path, { ...options, body });
  }

  put<T>(path: string, body: unknown, options: Omit<RequestOptions, 'body'> = {}): Promise<GitHubResponse<T>> {
    return this.request<T>('PUT', path, { ...options, body });
  }

  delete<T = unknown>(path: string, options: Omit<RequestOptions, 'body'> = {}): Promise<GitHubResponse<T>> {
    return this.request<T>('DELETE', path, options);
  }

  /** GET every page of a list endpoint, following `Link: rel="next"`. */
  async paginate<T>(path: string, options: Omit<RequestOptions, 'body'> = {}, maxPages = 10): Promise<T[]> {
    const pages = await this.paginatePages<T[]>(path, options, maxPages);
    return pages.flat();
  }

  /** GET every page of a response-wrapped endpoint (e.g. `{ workflow_runs }`), following `Link: rel="next"`. */
  async paginatePages<P>(path: string, options: Omit<RequestOptions, 'body'> = {}, maxPages = 10): Promise<P[]> {
    return (await this.paginateChecked<P>(path, options, maxPages)).pages;
  }

  /** `paginatePages`, saying whether a `next` page was left unread after `maxPages`. */
  async paginateChecked<P>(path: string, options: Omit<RequestOptions, 'body'>, maxPages: number): Promise<{ pages: P[]; truncated: boolean }> {
    const out: P[] = [];
    let next: string | undefined = path;
    let query: RequestOptions['query'] = { per_page: 100, ...options.query };
    for (let page = 0; next && page < maxPages; page++) {
      const res: GitHubResponse<P> = await this.request<P>('GET', next, { ...options, query });
      out.push(res.data);
      next = nextLink(res.headers.get('link'), this.apiBase);
      query = undefined; // the next link carries its own query
    }
    return { pages: out, truncated: next !== undefined };
  }

  /** POST /graphql, returning data and the HTTP `Date` header (ms) when present. */
  async graphqlWithDate<T>(query: string, variables: Record<string, unknown> = {}): Promise<{ data: T; date: number | null }> {
    const res = await this.request<{ data?: T; errors?: GitHubGraphQLError['errors'] }>('POST', '/graphql', {
      body: { query, variables },
    });
    if (res.data.errors && res.data.errors.length > 0) {
      throw new GitHubGraphQLError(res.data.errors, res.data.data);
    }
    if (res.data.data === undefined) throw new GitHubGraphQLError([{ message: 'response had no data' }], undefined);
    const parsed = Date.parse(res.headers.get('date') ?? '');
    return { data: res.data.data, date: Number.isFinite(parsed) ? parsed : null };
  }

  /** POST /graphql. Rate limits stop the tick. Other errors throw `GitHubGraphQLError`. */
  async graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    return (await this.graphqlWithDate<T>(query, variables)).data;
  }

  async request<T>(method: HttpMethod, path: string, options: RequestOptions = {}): Promise<GitHubResponse<T>> {
    const url = this.buildUrl(path, options.query);
    const displayPath = url.startsWith(this.apiBase) ? url.slice(this.apiBase.length) : url;
    const retry = options.retry !== false;
    const useCache = method === 'GET' && options.cache !== false;
    let tokenRefreshed = false;

    for (let attempt = 0; ; attempt++) {
      await this.waitForPrimaryQuota(method, displayPath, retry);
      if (this.spent >= this.budget) throw new BudgetExceededError(this.budget, method, displayPath);

      const token = await this.accessToken();
      const cached = useCache ? this.etags.get(url) : undefined;
      const headers: Record<string, string> = {
        accept: options.accept ?? 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'user-agent': this.userAgent,
        'x-github-api-version': API_VERSION,
      };
      if (cached) headers['if-none-match'] = cached.etag;
      const init: RequestInit = { method, headers };
      if (options.body !== undefined) {
        headers['content-type'] = 'application/json';
        init.body = JSON.stringify(options.body);
      }

      this.spent++;
      this.counters.sent++;
      let res: Response;
      let text: string;
      // A failed body read is a transport failure too: for a merge it means "outcome unknown".
      try {
        res = await this.fetchImpl(url, init);
        this.recordQuota(res.headers);
        if (res.status === 304 && cached) {
          this.counters.notModified++;
          const headers = new Headers(res.headers);
          const link = headers.get('link');
          // A 304 carrying `Link` refreshes the stored one, so a later bare 304 never restores a stale link (#13196).
          if (link !== null && link !== cached.link) this.etags.set(url, { ...cached, etag: headers.get('etag') ?? cached.etag, link });
          else if (link === null && cached.link !== undefined) headers.set('link', cached.link);
          return { status: cached.status, data: cached.data as T, headers, notModified: true };
        }
        text = await res.text();
      } catch (error) {
        if (method === 'GET' && retry && attempt < this.maxRetries) {
          this.emit({ type: 'retry', reason: 'transport', attempt, method, path: displayPath });
          await this.sleep(backoffMs(attempt));
          continue;
        }
        throw new GitHubTransportError(method, displayPath, error);
      }
      const body = parseJson(text);

      if (res.status === 401 && this.auth.kind === 'app') {
        // The token was revoked or expired early; GitHub did not act on it.
        // Drop it either way; resend only when the caller allows retries.
        this.cachedToken = undefined;
      }
      if (res.status === 401 && this.auth.kind === 'app' && retry && !tokenRefreshed) {
        tokenRefreshed = true;
        this.emit({ type: 'retry', reason: 'token-rejected', attempt, method, path: displayPath });
        continue;
      }

      const limit = rateLimitSignal(res, body, this.now(), attempt, path);
      if (limit) {
        if (limit.kind === 'primary') this.primaryBlockedUntil = Math.max(this.primaryBlockedUntil, this.now() + limit.waitMs);
        // A partial GraphQL response can include successful mutations. Never replay it.
        if (res.ok || !retry || attempt >= this.maxRetries || limit.waitMs > this.maxRateLimitWaitMs) {
          throw new RateLimitError({ kind: limit.kind, retryAfterMs: limit.waitMs, method, path: displayPath });
        }
        this.counters.rateLimitWaits++;
        this.emit({ type: 'rate-limit-wait', kind: limit.kind, waitMs: limit.waitMs, method, path: displayPath });
        await this.sleep(limit.waitMs);
        continue;
      }

      if (res.status >= 500 && method === 'GET' && retry && attempt < this.maxRetries) {
        this.emit({ type: 'retry', reason: `status ${res.status}`, attempt, method, path: displayPath });
        await this.sleep(backoffMs(attempt));
        continue;
      }

      if (!res.ok) {
        throw new GitHubApiError({ status: res.status, method, path: displayPath, githubMessage: messageOf(body), body });
      }

      const etag = res.headers.get('etag');
      const link = res.headers.get('link');
      if (useCache && etag) this.etags.set(url, { etag, status: res.status, data: body, ...(link !== null ? { link } : {}) });
      return { status: res.status, data: body as T, headers: res.headers, notModified: false };
    }
  }

  /**
   * One GET that does not follow redirects and does not read the body, for
   * downloads that answer 302 to signed storage (job logs). It spends one
   * request of the tick budget and honours the primary-quota block, but is
   * never cached or retried: a failed download is reported, not repeated.
   * The caller owns the body. A rate-limit answer still throws.
   */
  async getManualRedirect(path: string): Promise<Response> {
    const url = this.buildUrl(path, undefined);
    const displayPath = url.startsWith(this.apiBase) ? url.slice(this.apiBase.length) : url;
    await this.waitForPrimaryQuota('GET', displayPath, false);
    if (this.spent >= this.budget) throw new BudgetExceededError(this.budget, 'GET', displayPath);
    const token = await this.accessToken();
    this.spent++;
    this.counters.sent++;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'user-agent': this.userAgent,
          'x-github-api-version': API_VERSION,
        },
      });
    } catch (error) {
      throw new GitHubTransportError('GET', displayPath, error);
    }
    this.recordQuota(res.headers);
    if (res.status === 401 && this.auth.kind === 'app') this.cachedToken = undefined;
    if (res.status === 403 || res.status === 429) {
      const text = await res.clone().text();
      const limit = rateLimitSignal(res, parseJson(text), this.now(), 0);
      if (limit) {
        if (limit.kind === 'primary') this.primaryBlockedUntil = Math.max(this.primaryBlockedUntil, this.now() + limit.waitMs);
        throw new RateLimitError({ kind: limit.kind, retryAfterMs: limit.waitMs, method: 'GET', path: displayPath });
      }
    }
    return res;
  }

  /** The injected fetch, for signed download links that must go out with no credentials (job-logs.ts). */
  get rawFetch(): typeof fetch {
    return this.fetchImpl;
  }

  private async waitForPrimaryQuota(method: string, path: string, retry: boolean): Promise<void> {
    const waitMs = this.primaryBlockedUntil - this.now();
    if (waitMs <= 0) return;
    if (!retry || waitMs > this.maxRateLimitWaitMs) {
      throw new RateLimitError({ kind: 'primary', retryAfterMs: waitMs, method, path });
    }
    this.counters.rateLimitWaits++;
    this.emit({ type: 'rate-limit-wait', kind: 'primary', waitMs, method, path });
    await this.sleep(waitMs);
  }

  private recordQuota(headers: Headers): void {
    if (headers.get('x-ratelimit-remaining') !== '0') return;
    const reset = Number(headers.get('x-ratelimit-reset'));
    if (Number.isFinite(reset) && reset > 0) {
      this.primaryBlockedUntil = Math.max(this.primaryBlockedUntil, reset * 1000 + 1000);
    }
  }

  private async accessToken(): Promise<string> {
    if (this.auth.kind === 'token') return this.auth.token;
    if (this.cachedToken && this.now() < this.cachedToken.refreshAt) return this.cachedToken.token;
    if (!this.tokenPromise) {
      this.tokenPromise = this.fetchInstallationToken().finally(() => {
        this.tokenPromise = undefined;
      });
    }
    return this.tokenPromise;
  }

  private async fetchInstallationToken(): Promise<string> {
    if (this.auth.kind !== 'app') throw new Error('installation tokens need App auth');
    const { appId, privateKeyPem, installationId } = this.auth;
    this.keyPromise ??= importAppPrivateKey(privateKeyPem);
    const fetchedAt = this.now();
    const jwt = await signAppJwt(await this.keyPromise, appId, fetchedAt);
    const path = `/app/installations/${installationId}/access_tokens`;
    this.counters.tokenRequests++;
    let res: Response, text: string;
    try {
      res = await this.fetchImpl(`${this.apiBase}${path}`, {
        method: 'POST',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${jwt}`,
          'user-agent': this.userAgent,
          'x-github-api-version': API_VERSION,
        },
      });
      text = await res.text();
    } catch (error) {
      throw new GitHubTransportError('POST', path, error);
    }
    const body = parseJson(text);
    if (!res.ok) throw new GitHubApiError({ status: res.status, method: 'POST', path, githubMessage: messageOf(body) });
    const token = isRecord(body) && typeof body.token === 'string' ? body.token : undefined;
    if (!token) throw new GitHubApiError({ status: res.status, method: 'POST', path, githubMessage: 'response carried no token' });
    const expiresAt = isRecord(body) && typeof body.expires_at === 'string' ? Date.parse(body.expires_at) : Number.NaN;
    let refreshAt = fetchedAt + TOKEN_MAX_AGE_MS;
    if (Number.isFinite(expiresAt)) refreshAt = Math.min(refreshAt, expiresAt - TOKEN_EXPIRY_MARGIN_MS);
    this.cachedToken = { token, refreshAt };
    this.emit({ type: 'token-refreshed', expiresAt: Number.isFinite(expiresAt) ? expiresAt : refreshAt });
    return token;
  }

  private buildUrl(path: string, query: RequestOptions['query']): string {
    const url = new URL(path.startsWith('http') ? path : `${this.apiBase}${path.startsWith('/') ? '' : '/'}${path}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  private emit(event: ClientEvent): void {
    this.onEvent?.(event);
  }
}
