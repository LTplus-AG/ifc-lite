/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it } from 'vitest';
import { createCloudHandler } from '../src/handler.js';
import { CloudSessions } from '../src/sessions.js';
import { graphUrl, approvedDownload, requestJson, downloadBytes } from '../src/upstream.js';
import { readBytes, stripDownloadUrls } from '../src/bounded.js';
import { OPERATIONS_PER_ACCOUNT, validateConfig, validTenant, type CloudConfig } from '../src/config.js';
const origin = 'https://viewer.example';
const config: CloudConfig = { origin, apps: { dropbox: { clientId: 'dropbox-app', clientSecret: 'private-secret' }, msgraph: { clientId: 'microsoft-app', clientSecret: 'private-secret' } } };
/** A Dropbox handler whose token exchanges wait until the test calls `release()` or the exchange is aborted. */
function gatedCloud(extra: Partial<CloudConfig> = {}, { ignoreAbort = false, gate: gated = 'token' as 'token' | 'identity' } = {}) {
  // `release()` lets held and later exchanges through; `hold()` makes exchanges started after it wait again.
  let open!: () => void; let gate!: Promise<void>;
  const hold = () => { gate = new Promise<void>(resolve => { open = resolve; }); }; hold();
  const release = () => open();
  const counts = { token: 0, identity: 0 }; const signals: (AbortSignal | undefined)[] = []; const waiters: { n: number; resolve: () => void }[] = [];
  const app = createCloudHandler({ ...config, ...extra, fetch: async (input, init) => {
    const call = String(input).endsWith('/oauth2/token') ? 'token' : 'identity'; counts[call]++;
    if (call === gated) {
      signals.push(init?.signal ?? undefined); for (const waiter of waiters) if (counts[call] >= waiter.n) waiter.resolve();
      await new Promise<void>((resolve, reject) => { void gate.then(resolve); if (!ignoreAbort) init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }); });
    }
    return call === 'token' ? Response.json({ access_token: 'fixture-token', expires_in: 3600 }) : Response.json({ account_id: 'fixture-user' });
  } });
  const handle = (path: string, init?: RequestInit) => app.handle(new Request(`${origin}/api/cloud/dropbox/${path}`, init));
  /** Resolves once `n` gated calls have started. */
  const exchanges = (n: number) => new Promise<void>(resolve => { if (counts[gated] >= n) resolve(); else waiters.push({ n, resolve }); });
  /** Discovers an anonymous session and posts authorize, returning the raw authorize response. */
  /** Reads the CSRF token for `cookie` (a fresh anonymous one when omitted) and posts authorize with it. */
  const authorize = async (cookie?: string) => {
    const discovery = await handle('session', cookie ? { headers: { cookie } } : undefined); const { csrf } = await discovery.json() as { csrf: string };
    return { csrf, response: await handle('authorize', { method: 'POST', headers: { cookie: cookie ?? discovery.headers.get('set-cookie')?.split(';')[0] ?? '', Origin: origin, 'x-ifclite-csrf': csrf } }) };
  };
  /** Starts an anonymous sign-in: its pending cookie, CSRF token and a starter for the provider callback. */
  const pendingSignIn = async () => {
    const { csrf, response } = await authorize(); const { state } = await response.json() as { state: string };
    const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
    return { cookie, csrf, callback: (sent = cookie) => handle(`callback?code=fixture&state=${state}`, { headers: { cookie: sent } }) };
  };
  /** The callback's redirect, or a marker if exchange `n` starts first, so a missing refusal fails instead of hanging. */
  const beforeExchange = (n: number, callback: Promise<Response>) => Promise.race([callback.then(redirect), exchanges(n).then(() => `exchange ${n} started`)]);
  return { app, handle, counts, signals, hold, release, exchanges, beforeExchange, authorize, pendingSignIn };
}
/** The redirect's query parameters and whether it set a live session cookie. */
function redirect(response: Response) {
  const params = new URL(response.headers.get('location') ?? '').searchParams;
  const cookie = response.headers.get('set-cookie');
  return { connected: params.get('connected'), error: params.get('error'), session: Boolean(cookie && !cookie.includes('Max-Age=0') && !/=(oauth|bootstrap)\./.test(cookie)),
    /** The cookie pair the browser would now send. */ cookie: cookie?.split(';')[0] };
}
describe('hosted cloud security invariants (#6840)', () => {
  it('rejects foreign request origins and cross-site metadata while allowing the vendor callback', async () => {
    const app = createCloudHandler(config);
    expect((await app.handle(new Request('https://other.example/api/cloud/dropbox/session'))).status).toBe(404);
    expect((await app.handle(new Request(`${origin}/api/cloud/dropbox/session`, { headers: { 'sec-fetch-site': 'cross-site' } }))).status).toBe(403);
    const callback = await app.handle(new Request(`${origin}/api/cloud/dropbox/callback?state=invalid`, { headers: { 'sec-fetch-site': 'cross-site' } }));
    expect(callback.status).toBe(303); expect(new URL(callback.headers.get('location') ?? '').origin).toBe(origin); app.close();
  });
  it('accepts only reserved tenants, GUIDs or well-formed domains', () => {
    for (const tenant of ['common', 'organizations', 'consumers', '12345678-1234-1234-1234-123456789abc', 'company.onmicrosoft.com']) expect(validTenant(tenant)).toBe(true);
    for (const tenant of ['', '..', '.example.com', 'example.com.', '-company.com', 'company-.com', 'company..com', 'company.com/evil', 'company.com?x=y', '127.0.0.1', 'singlelabel']) expect(validTenant(tenant)).toBe(false);
  });
  it('keeps unconfigured sources explicit and vendor sessions isolated', async () => {
    const app = createCloudHandler({ origin, apps: {} });
    const response = await app.handle(new Request(`${origin}/api/cloud/dropbox/session`));
    const data = await response.json() as { configured: boolean; identity: unknown; csrf: string };
    expect(data.configured).toBe(false); expect(data.identity).toBeNull(); expect(data.csrf.length).toBeGreaterThan(32);
    expect(response.headers.get('set-cookie')).toContain('__Host-ifclite-cloud-dropbox=');
    expect(response.headers.get('set-cookie')).toContain('HttpOnly; SameSite=Lax; Secure;');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const foreign = await app.handle(new Request(`${origin}/api/cloud/msgraph/authorize`, { method: 'POST', headers: { cookie: response.headers.get('set-cookie') ?? '', Origin: origin, 'x-ifclite-csrf': data.csrf } }));
    expect(foreign.status).toBe(403); app.close();
  });
  it('rejects missing Origin before authorization and scopes Dropbox to interactive access', async () => {
    const app = createCloudHandler(config);
    const session = await app.handle(new Request(`${origin}/api/cloud/dropbox/session`));
    const data = await session.json() as { csrf: string }; const cookie = session.headers.get('set-cookie') ?? '';
    const denied = await app.handle(new Request(`${origin}/api/cloud/dropbox/authorize`, { method: 'POST', headers: { cookie, 'x-ifclite-csrf': data.csrf } })); expect(denied.status).toBe(403);
    const response = await app.handle(new Request(`${origin}/api/cloud/dropbox/authorize`, { method: 'POST', headers: { cookie, Origin: origin, 'x-ifclite-csrf': data.csrf } }));
    const auth = await response.json() as { url: string; state: string }; const url = new URL(auth.url);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256'); expect(url.searchParams.get('token_access_type')).toBeNull();
    expect(url.searchParams.get('redirect_uri')).toBe(`${origin}/api/cloud/dropbox/callback`); expect(auth.url).not.toContain('private-secret'); app.close();
  });
  it.each(['dropbox', 'msgraph'] as const)('rejects missing and incorrect CSRF with a valid %s session and Origin (#6848)', async (vendor) => {
    const app = createCloudHandler(config);
    try {
      const session = await app.handle(new Request(`${origin}/api/cloud/${vendor}/session`));
      const { csrf } = await session.json() as { csrf: string };
      const cookie = session.headers.get('set-cookie') ?? '';
      for (const invalid of [undefined, 'incorrect-csrf']) {
        const headers = new Headers({ cookie, Origin: origin });
        if (invalid !== undefined) headers.set('x-ifclite-csrf', invalid);
        const denied = await app.handle(new Request(`${origin}/api/cloud/${vendor}/authorize`, { method: 'POST', headers }));
        expect(denied.status).toBe(403);
        expect(await denied.json()).toMatchObject({ error: 'csrf' });
      }
      const allowed = await app.handle(new Request(`${origin}/api/cloud/${vendor}/authorize`, {
        method: 'POST', headers: { cookie, Origin: origin, 'x-ifclite-csrf': csrf },
      }));
      expect(allowed.status).toBe(200);
      const { url } = await allowed.json() as { url: string };
      expect(new URL(url).searchParams.get('code_challenge_method')).toBe('S256');
    } finally { await app.close(); }
  });
  it('keeps anonymous OAuth bootstrap outside session capacity (acf_ed97db23b0c9b5a7c12ab953824fda99)', async () => {
    const app = createCloudHandler({ ...config, maxSessions: 1, fetch: async input => String(input).endsWith('/oauth2/token')
      ? Response.json({ access_token: 'fixture-token', expires_in: 3600 })
      : Response.json({ account_id: 'fixture-user' }) });
    try {
      const discoveries = await Promise.all(Array.from({ length: 3 }, () => app.handle(new Request(`${origin}/api/cloud/dropbox/session`))));
      expect(discoveries.every(response => response.status === 200)).toBe(true);
      const authorizations = await Promise.all(discoveries.map(async discovery => {
        const csrf = (await discovery.json() as { csrf: string }).csrf;
        return app.handle(new Request(`${origin}/api/cloud/dropbox/authorize`, { method: 'POST', headers: {
          cookie: discovery.headers.get('set-cookie') ?? '', Origin: origin, 'x-ifclite-csrf': csrf,
        } }));
      }));
      expect(authorizations.every(response => response.status === 200)).toBe(true);
      expect(authorizations.every(response => response.headers.get('set-cookie')?.includes('oauth.'))).toBe(true);
      const first = await authorizations[0].json() as { state: string };
      const callback = await app.handle(new Request(`${origin}/api/cloud/dropbox/callback?code=fixture&state=${first.state}`, { headers: {
        cookie: authorizations[0].headers.get('set-cookie') ?? '',
      } }));
      expect(new URL(callback.headers.get('location') ?? '').searchParams.get('connected')).toBe('1');
    } finally { await app.close(); }
  });
  it.each(['cancel-signin', 'signout'])('%s stops a pending sign-in whose callback is mid-exchange (#13665)', async (action) => {
    const h = gatedCloud({ maxSessions: 1 });
    try {
      const signIn = await h.pendingSignIn(); const callback = signIn.callback(); await h.exchanges(1);
      expect((await h.handle(action, { method: 'POST', headers: { cookie: signIn.cookie, Origin: origin, 'x-ifclite-csrf': signIn.csrf } })).status).toBe(200);
      h.release();
      const ended = redirect(await callback);
      expect(ended).toMatchObject({ connected: null, error: 'access_denied', session: false, cookie: expect.stringContaining('=bootstrap.') });
      // The callback's late response keeps the viewer's CSRF token usable for starting again.
      expect((await h.handle('authorize', { method: 'POST', headers: { cookie: ended.cookie ?? '', Origin: origin, 'x-ifclite-csrf': signIn.csrf } })).status).toBe(200);
      // The account was never loaded, and no session holds the one slot: a fresh sign-in still fits.
      expect(h.counts.identity).toBe(0);
      expect(redirect(await (await h.pendingSignIn()).callback())).toMatchObject({ connected: '1', session: true });
    } finally { h.release(); await h.app.close(); }
  });
  it('creates no session when cancel lands during the identity lookup (#13665)', async () => {
    const h = gatedCloud({ maxSessions: 1 }, { gate: 'identity', ignoreAbort: true });
    try {
      const signIn = await h.pendingSignIn(); const callback = signIn.callback(); await h.exchanges(1);
      expect((await h.handle('cancel-signin', { method: 'POST', headers: { cookie: signIn.cookie, Origin: origin, 'x-ifclite-csrf': signIn.csrf } })).status).toBe(200);
      expect(h.signals[0]?.aborted).toBe(true);
      h.release();
      expect(redirect(await callback)).toMatchObject({ connected: null, error: 'access_denied', session: false });
      expect(redirect(await (await h.pendingSignIn()).callback())).toMatchObject({ connected: '1', session: true });
    } finally { h.release(); await h.app.close(); }
  });
  it('creates no session when the provider answers a cancelled exchange anyway (#13665)', async () => {
    const h = gatedCloud({ maxSessions: 1 }, { ignoreAbort: true });
    try {
      const signIn = await h.pendingSignIn(); const callback = signIn.callback(); await h.exchanges(1);
      expect((await h.handle('cancel-signin', { method: 'POST', headers: { cookie: signIn.cookie, Origin: origin, 'x-ifclite-csrf': signIn.csrf } })).status).toBe(200);
      h.release();
      expect(redirect(await callback)).toMatchObject({ connected: null, error: 'access_denied', session: false });
      expect(h.counts.identity).toBe(0);
      // No session holds the one slot, so a fresh sign-in still fits.
      expect(redirect(await (await h.pendingSignIn()).callback())).toMatchObject({ connected: '1', session: true });
    } finally { h.release(); await h.app.close(); }
  });
  it('exchanges a pending sign-in once when its callback arrives twice (#13665)', async () => {
    const h = gatedCloud();
    try {
      const signIn = await h.pendingSignIn(); const first = signIn.callback(); await h.exchanges(1);
      expect(await h.beforeExchange(2, signIn.callback())).toMatchObject({ connected: null, error: 'access_denied', session: false });
      h.release();
      expect(redirect(await first)).toMatchObject({ connected: '1', session: true });
      expect(h.counts.token).toBe(1);
    } finally { h.release(); await h.app.close(); }
  });
  it('keeps a pending sign-in usable when its callback finds the service busy (#13665)', async () => {
    // The smallest pool gives sign-ins before an account is known OPERATIONS_PER_ACCOUNT slots; hold all of them.
    const h = gatedCloud({ maxOperations: 2 * OPERATIONS_PER_ACCOUNT });
    try {
      const holders = []; for (let i = 0; i < OPERATIONS_PER_ACCOUNT; i++) holders.push(await h.pendingSignIn());
      const retried = await h.pendingSignIn();
      const holding = holders.map(holder => holder.callback()); await h.exchanges(OPERATIONS_PER_ACCOUNT);
      const refused = redirect(await retried.callback());
      expect(refused).toMatchObject({ connected: null, error: 'access_denied', session: false });
      expect(refused.cookie).toContain('=oauth.');
      h.release(); for (const response of await Promise.all(holding)) expect(redirect(response).connected).toBe('1');
      // Retry with the cookie the refusal left in the browser.
      expect(redirect(await retried.callback(refused.cookie))).toMatchObject({ connected: '1', session: true });
    } finally { h.release(); await h.app.close(); }
  });
  it('refuses a callback while the session store is full before spending its code (#13665)', async () => {
    const h = gatedCloud({ maxSessions: 1 }); h.release();
    try {
      expect(redirect(await (await h.pendingSignIn()).callback()).connected).toBe('1');
      const refused = await h.beforeExchange(2, (await h.pendingSignIn()).callback());
      expect(refused).toMatchObject({ connected: null, error: 'access_denied', session: false, cookie: expect.stringContaining('=oauth.') });
      expect(h.counts.token).toBe(1);
    } finally { await h.app.close(); }
  });
  it('counts exchanges in flight and stored sessions together against maxSessions (#13665)', async () => {
    const h = gatedCloud({ maxSessions: 2 }); h.release();
    try {
      expect(redirect(await (await h.pendingSignIn()).callback()).connected).toBe('1');
      h.hold(); const [held, refused] = [await h.pendingSignIn(), await h.pendingSignIn()];
      const heldCallback = held.callback(); await h.exchanges(2);
      const outcome = await h.beforeExchange(3, refused.callback());
      expect(outcome).toMatchObject({ connected: null, error: 'access_denied', session: false, cookie: expect.stringContaining('=oauth.') });
      h.release(); expect(redirect(await heldCallback).connected).toBe('1');
    } finally { h.release(); await h.app.close(); }
  });
  it('gives a cancelled exchange\'s capacity back before the provider answers (#13665)', async () => {
    const h = gatedCloud({ maxSessions: 1 });
    try {
      const [cancelled, next] = [await h.pendingSignIn(), await h.pendingSignIn()];
      void cancelled.callback(); await h.exchanges(1);
      expect((await h.handle('cancel-signin', { method: 'POST', headers: { cookie: cancelled.cookie, Origin: origin, 'x-ifclite-csrf': cancelled.csrf } })).status).toBe(200);
      const nextCallback = next.callback();
      expect(await Promise.race([h.exchanges(2).then(() => 'exchange started'), nextCallback.then(response => redirect(response).error)])).toBe('exchange started');
      h.release(); expect(redirect(await nextCallback).connected).toBe('1');
    } finally { h.release(); await h.app.close(); }
  });
  it('lets an anonymous viewer start sign-in again after cancelling, with the same CSRF token (#13665)', async () => {
    const h = gatedCloud(); h.release();
    try {
      const signIn = await h.pendingSignIn();
      const cancel = await h.handle('cancel-signin', { method: 'POST', headers: { cookie: signIn.cookie, Origin: origin, 'x-ifclite-csrf': signIn.csrf } });
      expect(cancel.status).toBe(200);
      const cookie = cancel.headers.get('set-cookie')?.split(';')[0] ?? '';
      expect((await h.handle('authorize', { method: 'POST', headers: { cookie, Origin: origin, 'x-ifclite-csrf': signIn.csrf } })).status).toBe(200);
      expect(redirect(await signIn.callback())).toMatchObject({ connected: null, error: 'access_denied' });
    } finally { await h.app.close(); }
  });
  it('lets a signed-in viewer re-authorize at full capacity, since rotation needs no new slot (#13665)', async () => {
    const h = gatedCloud({ maxSessions: 2 }); h.release();
    try {
      const cookie = redirect(await (await h.pendingSignIn()).callback()).cookie ?? '';
      h.hold(); const anonymous = (await h.pendingSignIn()).callback(); await h.exchanges(2);
      const { state } = await (await h.authorize(cookie)).response.json() as { state: string };
      const rotation = h.handle(`callback?code=fixture&state=${state}`, { headers: { cookie } }); await h.exchanges(3);
      h.release();
      const rotated = redirect(await rotation);
      expect(rotated).toMatchObject({ connected: '1', session: true });
      expect(redirect(await anonymous)).toMatchObject({ connected: '1', session: true });
      // The replacement session is the signed-in one now; the session it replaced is gone.
      const identity = async (sent: string) => (await (await h.handle('session', { headers: { cookie: sent } })).json() as { identity: unknown }).identity;
      expect(cookie).toBeTruthy(); expect(rotated.cookie).not.toBe(cookie);
      expect(await identity(rotated.cookie ?? '')).not.toBeNull();
      expect(await identity(cookie)).toBeNull();
    } finally { h.release(); await h.app.close(); }
  });
  it('shutdown aborts an anonymous exchange, leaves no session and refuses later sign-ins (#13665)', async () => {
    const h = gatedCloud();
    const [inFlight, later] = [await h.pendingSignIn(), await h.pendingSignIn()];
    const callback = inFlight.callback(); await h.exchanges(1);
    const closing = h.app.close();
    expect(h.signals[0]?.aborted).toBe(true);
    await closing;
    expect(redirect(await callback)).toMatchObject({ connected: null, session: false });
    expect(h.counts.identity).toBe(0);
    expect(await h.beforeExchange(2, later.callback())).toMatchObject({ connected: null, error: 'access_denied', session: false });
    expect(h.counts.token).toBe(1);
    expect((await h.authorize()).response.status).toBe(503);
  });
  it('bounds sessions and makes cancellation invalidate an outstanding callback', async () => {
    const sessions = new CloudSessions({ ...config, maxSessions: 1 }); const session = sessions.create('dropbox');
    expect(() => sessions.create('msgraph')).toThrow('capacity');
    const auth = await sessions.authorize(session); sessions.cancel(session);
    await expect(sessions.callback(new Request(`${origin}/api/cloud/dropbox/callback?code=x&state=${auth.state}`), session)).rejects.toThrow('expired'); sessions.close();
  });
  it('rejects mismatched state once, without contacting token endpoints', async () => {
    let calls = 0; const sessions = new CloudSessions({ ...config, fetch: async () => { calls++; throw new Error('Unexpected request'); } });
    const session = sessions.create('dropbox'); await sessions.authorize(session);
    await expect(sessions.callback(new Request(`${origin}/api/cloud/dropbox/callback?code=x&state=wrong`), session)).rejects.toThrow();
    expect(calls).toBe(0); expect(session.transaction).toBeUndefined(); sessions.close();
  });
  it('allows only own-drive Graph endpoints and prevents cursor-host and encoded-path escapes', () => {
    expect(graphUrl('/me/drive/root/children').hostname).toBe('graph.microsoft.com');
    expect(graphUrl('https://graph.microsoft.com/v1.0/me/drive/root/delta?$deltatoken=abc').pathname).toContain('/me/drive/root/delta');
    for (const path of ['https://evil.example/v1.0/me/drive', '/sites', '/users/alice/drive', '/me/drive/items/a%2fb', '/me/drive/items/../../users', '/me/drive?$expand=permissions']) expect(() => graphUrl(path)).toThrow();
    expect(approvedDownload(new URL('https://tenant.sharepoint.com/file'))).toBe(true);
    for (const host of ['https://sharepoint.com.evil.example/file', 'http://tenant.sharepoint.com/file', 'https://tenant.sharepoint.com:8443/file', 'https://127.0.0.1/file']) expect(approvedDownload(new URL(host))).toBe(false);
  });
  it('removes preauthenticated download links deeply and bounds unknown-length bodies', async () => {
    const value = { value: [{ '@microsoft.graph.downloadUrl': 'secret-link', nested: { '@microsoft.graph.downloadUrl': 'secret-link', name: 'model' } }] };
    expect(JSON.stringify(stripDownloadUrls(value))).not.toContain('secret-link');
    const response = new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(8)); controller.enqueue(new Uint8Array(8)); controller.close(); } }));
    await expect(readBytes(response, 10)).rejects.toThrow('size limit');
  });
  it('does not proxy Dropbox writes or arbitrary download URLs', async () => {
    const sessions = new CloudSessions(config); const session = sessions.create('dropbox');
    await expect(requestJson(sessions, session, { path: '/files/delete_v2' }, AbortSignal.timeout(1000))).rejects.toThrow('Unsupported');
    await expect(downloadBytes(sessions, session, { path: 'https://evil.example/file' }, AbortSignal.timeout(1000))).rejects.toThrow('reference'); sessions.close();
  });
  it('requires HTTPS and rejects partial credentials', () => {
    expect(() => validateConfig({ origin: 'http://viewer.example', apps: {} })).toThrow('HTTPS');
    expect(() => validateConfig({ origin, apps: { dropbox: { clientId: 'id', clientSecret: '' } } })).toThrow('both');
    expect(() => validateConfig({ origin, apps: {}, maxOperations: 5 })).toThrow('reserve space');
    expect(() => validateConfig({ origin, apps: {}, maxOperations: 6 })).not.toThrow();
  });
  it('reserves operation capacity by provider account and holds cancelled work until settlement (#13608)', () => {
    const sessions = new CloudSessions({ ...config, maxOperations: 6 });
    const session = sessions.create('dropbox'); session.identity = { id: 'account-a' };
    const samePrincipal = sessions.create('dropbox'); samePrincipal.identity = { id: 'account-a' };
    const other = sessions.create('msgraph'); other.identity = { id: 'account-b' };
    const waiting = sessions.create('dropbox'); waiting.identity = { id: 'account-c' };
    // Three per account: a retained download, a request, and the token refresh nested inside it.
    const operation = sessions.operation(session);
    const held = [sessions.operation(samePrincipal), sessions.operation(samePrincipal)];
    expect(() => sessions.operation(samePrincipal)).toThrow('busy');
    const otherOperations = [sessions.operation(other), sessions.operation(other), sessions.operation(other)];
    expect(() => sessions.operation(waiting)).toThrow('busy');
    sessions.discard(session); expect(operation.signal.aborted).toBe(true);
    expect(() => sessions.operation(waiting)).toThrow('busy');
    operation.done(); const next = sessions.operation(waiting);
    for (const op of [...held, ...otherOperations]) op.done(); next.done(); sessions.close();
  });
  it('shares one reservation across providers for login work before an account is known (#13608)', () => {
    const sessions = new CloudSessions({ ...config, maxOperations: 6 });
    const dropbox = sessions.operation(sessions.create('dropbox'));
    const microsoft = sessions.operation(sessions.create('msgraph'));
    const another = sessions.operation(sessions.create('msgraph'));
    expect(() => sessions.operation(sessions.create('dropbox'))).toThrow('busy');
    const signed = sessions.create('dropbox'); signed.identity = { id: 'account-a' };
    const owned = sessions.operation(signed);
    dropbox.done(); microsoft.done(); another.done(); owned.done(); sessions.close();
  });
});
