/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it } from 'vitest';
import { harness, bootstrap, login, origin } from './handler-fixture.js';
import { createAutodeskHandler } from '../src/handler.js';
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
  it.each(['cancel-signin', 'signout'])('%s stops a pending sign-in whose callback is mid-exchange', async (action) => {
    let releaseToken!: () => void; const tokenGate = new Promise<void>(resolve => { releaseToken = resolve; });
    let tokenRequested!: () => void; const tokenStarted = new Promise<void>(resolve => { tokenRequested = resolve; });
    const handler = createAutodeskHandler({ origin, clientId: 'app', clientSecret: 'secret', fetch: async input => {
      if (String(input).endsWith('/token')) { tokenRequested(); await tokenGate; return Response.json({ access_token: 'PRIVATE_ACCESS_TOKEN', expires_in: 3600 }); }
      return Response.json({ sub: 'autodesk-user' });
    } });
    const session = await bootstrap(handler);
    const authorize = await handler(new Request(`${origin}/api/autodesk/authorize`, { method: 'POST', headers: { cookie: session.cookie, origin, 'x-ifclite-csrf': session.csrf } }));
    const { state } = await authorize.json() as { state: string };
    const pendingCookie = authorize.headers.get('set-cookie')!.split(';')[0];
    const callback = handler(new Request(`${origin}/api/autodesk/callback?code=code&state=${state}`, { headers: { cookie: pendingCookie } }));
    await tokenStarted;
    expect((await handler(new Request(`${origin}/api/autodesk/${action}`, { method: 'POST', headers: { cookie: pendingCookie, origin, 'x-ifclite-csrf': session.csrf } }))).status).toBe(200);
    releaseToken();
    const location = new URL((await callback).headers.get('location') ?? '');
    expect(location.searchParams.get('connected')).toBeNull();
    expect(location.searchParams.get('error')).toBe('signed-out');
  });
  it('bounds concurrent anonymous code exchanges by maxSessions', async () => {
    let releaseToken!: () => void; const tokenGate = new Promise<void>(resolve => { releaseToken = resolve; });
    let tokenRequested!: () => void; const tokenStarted = new Promise<void>(resolve => { tokenRequested = resolve; });
    const handler = createAutodeskHandler({ origin, clientId: 'app', clientSecret: 'secret', maxSessions: 1, fetch: async input => {
      if (String(input).endsWith('/token')) { tokenRequested(); await tokenGate; return Response.json({ access_token: 'PRIVATE_ACCESS_TOKEN', expires_in: 3600 }); }
      return Response.json({ sub: 'autodesk-user' });
    } });
    const pending = async () => {
      const session = await bootstrap(handler);
      const authorize = await handler(new Request(`${origin}/api/autodesk/authorize`, { method: 'POST', headers: { cookie: session.cookie, origin, 'x-ifclite-csrf': session.csrf } }));
      const { state } = await authorize.json() as { state: string };
      return new Request(`${origin}/api/autodesk/callback?code=code&state=${state}`, { headers: { cookie: authorize.headers.get('set-cookie')!.split(';')[0] } });
    };
    const [first, second] = [await pending(), await pending()];
    const firstCallback = handler(first); await tokenStarted;
    expect(new URL((await handler(second)).headers.get('location') ?? '').searchParams.get('error')).toBe('session-capacity');
    releaseToken();
    expect(new URL((await firstCallback).headers.get('location') ?? '').searchParams.get('connected')).toBe('1');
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
