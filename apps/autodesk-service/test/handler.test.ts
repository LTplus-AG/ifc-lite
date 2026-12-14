/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it, vi } from 'vitest';
import { createAutodeskHandler } from '../src/handler.js';
import { harness, authorize, bootstrap, gatedHarness, login, origin, pendingSignIn, reauthorize, redirect } from './handler-fixture.js';
import { boundedResponse, apsUrl, signedUrl } from '../src/upstream.js';
describe('Autodesk session gateway', () => {
  it('keeps tokens server-side and rotates the opaque session after PKCE login', async () => {
    const h = harness(); const signed = await login(h.handler);
    expect(signed.callback.status).toBe(303);
    const response = await h.handler(new Request(`${origin}/api/autodesk/session`, { headers: { cookie: signed.cookie } }));
    const body = await response.text(); expect(body).toContain('autodesk-user'); expect(body).not.toContain('PRIVATE_');
    expect(signed.callback.headers.get('set-cookie')).toContain('HttpOnly'); expect(signed.callback.headers.get('set-cookie')).toContain('Secure');
    // #6827: the real OIDC profile lives outside the APS authentication path.
    expect(h.calls.find((call) => call.url === 'https://api.userprofile.autodesk.com/userinfo')?.auth).toBe('Bearer PRIVATE_ACCESS_TOKEN');
    const tokenCall = h.calls.find((call) => call.url.endsWith('/token'))!;
    expect(tokenCall.auth).toBe(`Basic ${Buffer.from('app:secret').toString('base64')}`);
    expect(tokenCall.form.has('client_id')).toBe(false);
    expect(tokenCall.form.get('grant_type')).toBe('authorization_code');
    expect(tokenCall.form.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    const replay = await h.handler(new Request(`${origin}/api/autodesk/callback?code=code&state=${signed.transaction.state}`, { headers: { cookie: signed.cookie } }));
    expect(replay.headers.get('location')).toContain('error=');
    expect(h.calls.filter((call) => call.url.endsWith('/token'))).toHaveLength(1);
  });
  // #6827: confidential-client auth must normalize shared public-client refresh forms too.
  it('refreshes with Basic authentication without duplicate client credentials in the form', async () => {
    let now = Date.now();
    const h = harness({ now: () => now }); const signed = await login(h.handler);
    // Keep the session active while moving past the access token's lifetime.
    for (let step = 0; step < 4; step++) {
      now += 16 * 60_000;
      const response = await h.handler(new Request(`${origin}/api/autodesk/session`, { headers: { cookie: signed.cookie } }));
      expect(response.status).toBe(200);
      expect((await response.json() as { identity: { id: string } }).identity.id).toBe('autodesk-user');
    }
    const refresh = h.calls.find((call) => call.form.get('grant_type') === 'refresh_token')!;
    expect(refresh).toBeDefined();
    expect(refresh.auth).toBe(`Basic ${Buffer.from('app:secret').toString('base64')}`);
    expect(refresh.form.has('client_id')).toBe(false);
    expect(refresh.form.get('refresh_token')).toBe('PRIVATE_REFRESH_TOKEN');
  });
  it('rejects mutations from another origin or without CSRF proof', async () => {
    const h = harness(); const session = await bootstrap(h.handler);
    const cases: Record<string, string>[] = [{ cookie: session.cookie, origin: 'https://evil.example', 'x-ifclite-csrf': session.csrf }, { cookie: session.cookie, origin }];
    for (const headers of cases) {
      expect((await h.handler(new Request(`${origin}/api/autodesk/authorize`, { method: 'POST', headers }))).status).toBe(403);
    }
    expect(h.calls).toEqual([]);
  });
  it('keeps anonymous OAuth bootstrap outside session capacity (acf_ed97db23b0c9b5a7c12ab953824fda99)', async () => {
    const h = harness({ maxSessions: 1 });
    const discoveries = await Promise.all(Array.from({ length: 3 }, () => h.handler(new Request(`${origin}/api/autodesk/session`))));
    expect(discoveries.every(response => response.status === 200)).toBe(true);
    const authorizations = await Promise.all(discoveries.map(async discovery => {
      const csrf = (await discovery.json() as { csrf: string }).csrf;
      return h.handler(new Request(`${origin}/api/autodesk/authorize`, { method: 'POST', headers: {
        cookie: discovery.headers.get('set-cookie') ?? '', origin, 'x-ifclite-csrf': csrf,
      } }));
    }));
    expect(authorizations.every(response => response.status === 200)).toBe(true);
    expect(authorizations.every(response => response.headers.get('set-cookie')?.includes('oauth.'))).toBe(true);
    const first = await authorizations[0].json() as { state: string };
    const callback = await h.handler(new Request(`${origin}/api/autodesk/callback?code=fixture&state=${first.state}`, { headers: {
      cookie: authorizations[0].headers.get('set-cookie')?.split(';')[0] ?? '',
    } }));
    expect(new URL(callback.headers.get('location') ?? '').searchParams.get('connected')).toBe('1');
  });
  it.each(['cancel-signin', 'signout'])('%s stops a pending sign-in whose callback is mid-exchange (#13665)', async (action) => {
    const h = gatedHarness({ maxSessions: 1 }); const signIn = await h.pendingSignIn();
    const callback = h.handler(signIn.callback()); await h.exchanges(1);
    expect((await h.handler(new Request(`${origin}/api/autodesk/${action}`, { method: 'POST', headers: { cookie: signIn.cookie, origin, 'x-ifclite-csrf': signIn.csrf } }))).status).toBe(200);
    h.release();
    const ended = redirect(await callback);
    expect(ended).toMatchObject({ connected: null, error: 'signed-out', session: false, cookie: expect.stringContaining('=bootstrap.') });
    // The callback's late response keeps the viewer's CSRF token usable for starting again.
    expect((await h.handler(new Request(`${origin}/api/autodesk/authorize`, { method: 'POST', headers: { cookie: ended.cookie ?? '', origin, 'x-ifclite-csrf': signIn.csrf } }))).status).toBe(200);
    // The exchanged token was never used, and no session holds the one slot: a fresh sign-in still fits.
    expect(h.counts.identity).toBe(0);
    expect(redirect(await h.handler((await h.pendingSignIn()).callback()))).toMatchObject({ connected: '1', session: true });
  });
  it('creates no session when cancel lands during the identity lookup (#13665)', async () => {
    const h = gatedHarness({ maxSessions: 1 }, { gate: 'identity' });
    try {
      const signIn = await h.pendingSignIn(); const callback = h.handler(signIn.callback()); await h.exchanges(1);
      expect((await h.handler(new Request(`${origin}/api/autodesk/cancel-signin`, { method: 'POST', headers: { cookie: signIn.cookie, origin, 'x-ifclite-csrf': signIn.csrf } }))).status).toBe(200);
      h.release();
      expect(redirect(await callback)).toMatchObject({ connected: null, error: 'signed-out', session: false });
      expect(redirect(await h.handler((await h.pendingSignIn()).callback()))).toMatchObject({ connected: '1', session: true });
    } finally { h.release(); }
  });
  it('exchanges a pending sign-in once when its callback arrives twice (#13665)', async () => {
    const h = gatedHarness(); const signIn = await h.pendingSignIn();
    const first = h.handler(signIn.callback()); await h.exchanges(1);
    expect(await h.beforeExchange(2, signIn.callback())).toMatchObject({ connected: null, error: 'expired-transaction', session: false });
    h.release();
    expect(redirect(await first)).toMatchObject({ connected: '1', session: true });
    expect(h.counts.token).toBe(1);
  });
  it('bounds concurrent anonymous code exchanges by maxSessions (#13665)', async () => {
    const h = gatedHarness({ maxSessions: 1 }); const [first, second] = [await h.pendingSignIn(), await h.pendingSignIn()];
    const firstCallback = h.handler(first.callback()); await h.exchanges(1);
    const refused = await h.beforeExchange(2, second.callback());
    expect(refused).toMatchObject({ connected: null, error: 'session-capacity', session: false });
    h.release();
    const signedIn = redirect(await firstCallback); expect(signedIn.connected).toBe('1');
    const csrf = (await (await h.handler(new Request(`${origin}/api/autodesk/session`, { headers: { cookie: signedIn.cookie ?? '' } }))).json() as { csrf: string }).csrf;
    expect((await h.handler(new Request(`${origin}/api/autodesk/signout`, { method: 'POST', headers: { cookie: signedIn.cookie ?? '', origin, 'x-ifclite-csrf': csrf } }))).status).toBe(200);
    // The refusal kept the sign-in's cookie, so the browser can retry the same callback once a slot is free.
    expect(redirect(await h.handler(second.callback(typeof refused === 'string' ? '' : refused.cookie)))).toMatchObject({ connected: '1', session: true });
  });
  it('refuses a callback while the session store is full before spending its code (#13665)', async () => {
    const h = gatedHarness({ maxSessions: 1 }); h.release();
    const signedIn = redirect(await h.handler((await h.pendingSignIn()).callback())); expect(signedIn.connected).toBe('1');
    const waiting = await h.pendingSignIn();
    const refused = await h.beforeExchange(2, waiting.callback());
    expect(refused).toMatchObject({ connected: null, error: 'session-capacity', session: false, cookie: expect.stringContaining('=oauth.') });
    expect(h.counts.token).toBe(1);
  });
  it('counts exchanges in flight and stored sessions together against maxSessions (#13665)', async () => {
    const h = gatedHarness({ maxSessions: 2 }); h.release();
    try {
      expect(redirect(await h.handler((await h.pendingSignIn()).callback())).connected).toBe('1');
      h.hold(); const [held, refused] = [await h.pendingSignIn(), await h.pendingSignIn()];
      const heldCallback = h.handler(held.callback()); await h.exchanges(2);
      const outcome = await h.beforeExchange(3, refused.callback());
      expect(outcome).toMatchObject({ connected: null, error: 'session-capacity', session: false, cookie: expect.stringContaining('=oauth.') });
      h.release(); expect(redirect(await heldCallback).connected).toBe('1');
    } finally { h.release(); }
  });
  it('counts a sign-in once while its identity loads (#13665)', async () => {
    let releaseIdentity!: () => void; const identityGate = new Promise<void>(resolve => { releaseIdentity = resolve; });
    let identityRequested!: () => void; const identityStarted = new Promise<void>(resolve => { identityRequested = resolve; });
    let tokens = 0;
    const handler = createAutodeskHandler({ origin, clientId: 'app', clientSecret: 'secret', maxSessions: 2, fetch: async input => {
      if (String(input).endsWith('/token')) { tokens++; return Response.json({ access_token: 'PRIVATE_ACCESS_TOKEN', expires_in: 3600 }); }
      identityRequested(); await identityGate; return Response.json({ sub: 'autodesk-user' });
    } });
    try {
      const first = handler((await pendingSignIn(handler)).callback()); await identityStarted;
      // One sign-in is mid identity lookup with maxSessions 2, so a second still fits and reaches its exchange.
      void handler((await pendingSignIn(handler)).callback());
      await vi.waitFor(() => expect(tokens).toBe(2));
      releaseIdentity(); expect(redirect(await first).connected).toBe('1');
    } finally { releaseIdentity(); }
  });
  it('lets an anonymous viewer start sign-in again after cancelling, with the same CSRF token (#13665)', async () => {
    const h = harness(); const signIn = await pendingSignIn(h.handler);
    const cancel = await h.handler(new Request(`${origin}/api/autodesk/cancel-signin`, { method: 'POST', headers: { cookie: signIn.cookie, origin, 'x-ifclite-csrf': signIn.csrf } }));
    expect(cancel.status).toBe(200);
    const cookie = cancel.headers.get('set-cookie')!.split(';')[0];
    expect((await h.handler(new Request(`${origin}/api/autodesk/authorize`, { method: 'POST', headers: { cookie, origin, 'x-ifclite-csrf': signIn.csrf } }))).status).toBe(200);
    expect(redirect(await h.handler(signIn.callback()))).toMatchObject({ connected: null, error: 'expired-transaction' });
  });
  it('lets a signed-in viewer re-authorize at full capacity, since rotation needs no new slot (#13665)', async () => {
    const h = gatedHarness({ maxSessions: 2 }); h.release();
    try {
      const signedIn = redirect(await h.handler((await h.pendingSignIn()).callback()));
      h.hold(); const anonymous = h.handler((await h.pendingSignIn()).callback()); await h.exchanges(2);
      const rotation = h.handler(await reauthorize(h.handler, signedIn.cookie ?? '')); await h.exchanges(3);
      h.release();
      const rotated = redirect(await rotation);
      expect(rotated).toMatchObject({ connected: '1', session: true });
      expect(redirect(await anonymous)).toMatchObject({ connected: '1', session: true });
      // The replacement session is the signed-in one now; the session it replaced is gone.
      const identity = async (cookie: string) => (await (await h.handler(new Request(`${origin}/api/autodesk/session`, { headers: { cookie } }))).json() as { identity: unknown }).identity;
      expect(signedIn.cookie).toBeTruthy(); expect(rotated.cookie).not.toBe(signedIn.cookie);
      expect(await identity(rotated.cookie ?? '')).not.toBeNull();
      expect(await identity(signedIn.cookie ?? '')).toBeNull();
    } finally { h.release(); }
  });
  it('frees the slot of a sign-in whose identity lookup fails (#13665)', async () => {
    const h = harness({ maxSessions: 1, identityFailures: 1 });
    expect(redirect(await h.handler((await pendingSignIn(h.handler)).callback()))).toMatchObject({ connected: null, session: false });
    expect(redirect(await h.handler((await pendingSignIn(h.handler)).callback()))).toMatchObject({ connected: '1', session: true });
  });
  it('shutdown during an anonymous exchange leaves no session and refuses later sign-ins (#13665)', async () => {
    const h = gatedHarness(); const [inFlight, later] = [await h.pendingSignIn(), await h.pendingSignIn()];
    const callback = h.handler(inFlight.callback()); await h.exchanges(1);
    await h.handler.close(); h.release();
    // Shutdown ended the exchange itself (signed-out), rather than leaving it to be refused later by create().
    expect(redirect(await callback)).toMatchObject({ connected: null, error: 'signed-out', session: false });
    expect(h.counts.identity).toBe(0);
    expect(await h.beforeExchange(2, later.callback())).toMatchObject({ connected: null, error: 'service-stopping', session: false });
    expect(h.counts.token).toBe(1);
    expect((await authorize(h.handler)).response.status).toBe(503);
  });
  it('rejects the callback after a cancelled server transaction', async () => {
    const h = harness(); const session = await bootstrap(h.handler);
    const headers = { cookie: session.cookie, origin, 'x-ifclite-csrf': session.csrf };
    const authorize = await h.handler(new Request(`${origin}/api/autodesk/authorize`, { method: 'POST', headers }));
    const transaction = await authorize.json() as { state: string };
    const pendingHeaders = { ...headers, cookie: authorize.headers.get('set-cookie')?.split(';')[0] ?? '' };
    expect((await h.handler(new Request(`${origin}/api/autodesk/cancel-signin`, { method: 'POST', headers: pendingHeaders }))).status).toBe(200);
    const callback = await h.handler(new Request(`${origin}/api/autodesk/callback?code=code&state=${transaction.state}`, { headers: pendingHeaders }));
    expect(callback.headers.get('location')).toContain('error=expired-transaction');
    expect(h.calls).toEqual([]);
  });
  it('ends authenticated access and clears the cookie on sign-out', async () => {
    const h = harness(); const signed = await login(h.handler);
    const session = await h.handler(new Request(`${origin}/api/autodesk/session`, { headers: { cookie: signed.cookie } }));
    const value = await session.json() as { csrf: string };
    const signout = await h.handler(new Request(`${origin}/api/autodesk/signout`, { method: 'POST', headers: { cookie: signed.cookie, origin, 'x-ifclite-csrf': value.csrf } }));
    expect(signout.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await h.handler(new Request(`${origin}/api/autodesk/request?path=/project/v1/hubs&region=US`, { headers: { cookie: signed.cookie } }))).status).toBe(401);
  });
  it('expires an idle session before another authenticated request', async () => {
    let now = Date.now();
    const h = harness({ now: () => now }); const signed = await login(h.handler);
    now += 30 * 60_000 + 1;
    expect((await h.handler(new Request(`${origin}/api/autodesk/request?path=/project/v1/hubs&region=US`, { headers: { cookie: signed.cookie } }))).status).toBe(401);
    const session = await h.handler(new Request(`${origin}/api/autodesk/session`, { headers: { cookie: signed.cookie } }));
    expect((await session.json() as { identity: unknown }).identity).toBeNull();
    expect(session.headers.get('set-cookie')!.split(';')[0]).not.toBe(signed.cookie);
  });
  it('bounds downloads without trusting Content-Length', async () => {
    const controller = new AbortController();
    const source = new Response(new ReadableStream<Uint8Array>({ start(output) { output.enqueue(new Uint8Array(4)); output.enqueue(new Uint8Array(4)); output.close(); } }));
    await expect(boundedResponse(source, 6, controller).arrayBuffer()).rejects.toThrow('download limit');
    expect(controller.signal.aborted).toBe(true);
  });
  it('never follows an arbitrary upstream URL with user credentials', () => {
    expect(() => apsUrl('https://evil.example/data/v1/projects/p/items/i')).toThrow();
    expect(() => apsUrl('/authentication/v2/token')).toThrow();
    expect(() => apsUrl('https://api.userprofile.autodesk.com/userinfo?other=1')).toThrow();
    expect(() => apsUrl('https://api.userprofile.autodesk.com.evil.example/userinfo')).toThrow();
    expect(() => apsUrl('/authentication/v2/userinfo')).toThrow();
    expect(() => apsUrl('/data/v1/projects/p/storage')).toThrow();
    expect(() => signedUrl('http://127.0.0.1/private')).toThrow();
    expect(() => signedUrl('https://bucket.s3.amazonaws.com.evil.example/private')).toThrow();
  });
  it('streams signed model bytes without forwarding the Autodesk bearer token', async () => {
    const h = harness(); const signed = await login(h.handler);
    const response = await h.handler(new Request(`${origin}/api/autodesk/storage?${new URLSearchParams({ id: 'urn:adsk.objects:os.object:bucket/file', region: 'EMEA' })}`, { headers: { cookie: signed.cookie } }));
    expect(await response.text()).toBe('ISO-10303-21;');
    expect(h.calls.find((call) => call.url.includes('amazonaws.com'))?.auth).toBeNull();
  });
  it('reserves storage stream capacity across sessions belonging to the same Autodesk account (#13608)', async () => {
    const h = harness({ maxConcurrentStorageStreams: 2, identities: ['account-a', 'account-a', 'account-b'] });
    const a = await login(h.handler); const samePrincipal = await login(h.handler); const otherPrincipal = await login(h.handler);
    const storage = `storage?${new URLSearchParams({ id: 'urn:adsk.objects:os.object:bucket/file', region: 'EMEA' })}`;
    const first = await h.handler(new Request(`${origin}/api/autodesk/${storage}`, { headers: { cookie: a.cookie } }));
    expect(first.status).toBe(200);
    const blocked = await h.handler(new Request(`${origin}/api/autodesk/${storage}`, { headers: { cookie: samePrincipal.cookie } }));
    expect(blocked.status).toBe(429); expect(await blocked.json()).toMatchObject({ code: 'storage-busy' });
    const reserved = await h.handler(new Request(`${origin}/api/autodesk/${storage}`, { headers: { cookie: otherPrincipal.cookie } }));
    expect(reserved.status).toBe(200);
    await Promise.all([first.text(), reserved.text()]);
  });
  it('holds a storage slot only until completion, cancellation, disconnect, sign-out or failed setup (#13608)', async () => {
    let failNext = false;
    const h = harness({ maxConcurrentStorageStreams: 2, storageResponse: () => {
      if (!failNext) return new Response('ISO-10303-21;');
      failNext = false; return new Response(null, { status: 500 });
    } });
    let signed = await login(h.handler);
    const get = (signal?: AbortSignal, region = 'EMEA') => h.handler(new Request(
      `${origin}/api/autodesk/storage?${new URLSearchParams({ id: 'urn:adsk.objects:os.object:bucket/file', region })}`,
      { headers: { cookie: signed.cookie }, signal }));
    const held = async () => {
      const blocked = await get(); expect(blocked.status).toBe(429);
      expect(await blocked.json()).toMatchObject({ code: 'storage-busy' });
    };
    // Rejected input never occupies a slot.
    expect((await get(undefined, 'MARS')).status).toBe(400);
    const completed = await get(); expect(completed.status).toBe(200); await held();
    expect(await completed.text()).toBe('ISO-10303-21;');
    const cancelled = await get(); expect(cancelled.status).toBe(200); await held();
    await cancelled.body!.cancel();
    const disconnect = new AbortController();
    const dropped = await get(disconnect.signal); expect(dropped.status).toBe(200); await held();
    disconnect.abort();
    const unread = await get(); expect(unread.status).toBe(200); await held();
    const { csrf } = await (await h.handler(new Request(`${origin}/api/autodesk/session`, { headers: { cookie: signed.cookie } }))).json() as { csrf: string };
    expect((await h.handler(new Request(`${origin}/api/autodesk/signout`, { method: 'POST', headers: { cookie: signed.cookie, origin, 'x-ifclite-csrf': csrf } }))).status).toBe(200);
    signed = await login(h.handler);
    failNext = true;
    expect((await get()).status).toBe(502);
    const last = await get(); expect(last.status).toBe(200);
    expect(await last.text()).toBe('ISO-10303-21;');
  });
  it('aborts storage setup for a request already gone and never ends an abandoned body as complete (#13608)', async () => {
    const h = harness({ maxConcurrentStorageStreams: 2 });
    const signed = await login(h.handler);
    const url = `${origin}/api/autodesk/storage?${new URLSearchParams({ id: 'urn:adsk.objects:os.object:bucket/file', region: 'EMEA' })}`;
    const gone = new AbortController(); gone.abort();
    await h.handler(new Request(url, { headers: { cookie: signed.cookie }, signal: gone.signal }));
    expect(h.calls.find(call => call.url.includes('signeds3download'))?.abortedAtCall).toBe(true);
    const unread = await h.handler(new Request(url, { headers: { cookie: signed.cookie } }));
    expect(unread.status).toBe(200);
    const { csrf } = await (await h.handler(new Request(`${origin}/api/autodesk/session`, { headers: { cookie: signed.cookie } }))).json() as { csrf: string };
    await h.handler(new Request(`${origin}/api/autodesk/signout`, { method: 'POST', headers: { cookie: signed.cookie, origin, 'x-ifclite-csrf': csrf } }));
    // Sign-out drops the source; the client sees an error, not a truncated body that looks whole.
    await expect(unread.text()).rejects.toThrow();
  });
  it('reports the size limit, not a sign-out, when a storage body grows past it mid-stream (#13608)', async () => {
    // No Content-Length, so only the streaming bound can catch the oversize body.
    const h = harness({ maxArtifactBytes: 4, storageResponse: () => new Response(new ReadableStream<Uint8Array>({
      start(output) { output.enqueue(new Uint8Array(8)); output.close(); },
    })) });
    const signed = await login(h.handler);
    const response = await h.handler(new Request(`${origin}/api/autodesk/storage?${new URLSearchParams({ id: 'urn:adsk.objects:os.object:bucket/file', region: 'EMEA' })}`, { headers: { cookie: signed.cookie } }));
    expect(response.status).toBe(200);
    await expect(response.arrayBuffer()).rejects.toMatchObject({ code: 'artifact-limit' });
  });
  it('does not advertise or run missing native conversion adapters', async () => {
    const h = harness(); const signed = await login(h.handler);
    const response = await h.handler(new Request(`${origin}/api/autodesk/session`, { headers: { cookie: signed.cookie } }));
    const session = await response.json() as { csrf: string; imports: unknown[] };
    expect(session.imports).toEqual([]);
    const conversion = await h.handler(new Request(`${origin}/api/autodesk/import`, { method: 'POST', headers: { cookie: signed.cookie, origin, 'x-ifclite-csrf': session.csrf }, body: JSON.stringify({ kind: 'exchange', ref: {} }) }));
    expect(conversion.status).toBe(503);
  });
});
