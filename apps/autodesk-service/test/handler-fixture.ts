/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { createAutodeskHandler } from '../src/handler.js';
import type { AutodeskServiceConfig } from '../src/config.js';
export const origin = 'https://viewer.example';
type HarnessOptions = Pick<AutodeskServiceConfig, 'now' | 'adapters' | 'maxConcurrentImports' | 'maxConcurrentStorageStreams' | 'maxArtifactBytes' | 'maxSessions'> & {
  identities?: readonly string[];
  /** Signed-URL download response; defaults to a small IFC body. */
  storageResponse?: () => Response;
};
export function harness({ identities = ['autodesk-user'], storageResponse, ...options }: HarnessOptions = {}) {
  const calls: { url: string; auth: string | null; form: URLSearchParams; abortedAtCall: boolean }[] = [];
  let identityCall = 0;
  const handler = createAutodeskHandler({ ...options, origin, clientId: 'app', clientSecret: 'secret', fetch: async (input, init) => {
    const url = String(input); calls.push({ url, abortedAtCall: init?.signal?.aborted === true, auth: new Headers(init?.headers).get('authorization'), form: new URLSearchParams(typeof init?.body === 'string' || init?.body instanceof URLSearchParams ? init.body : undefined) });
    if (url.endsWith('/token')) return Response.json({ access_token: 'PRIVATE_ACCESS_TOKEN', refresh_token: 'PRIVATE_REFRESH_TOKEN', expires_in: 3600 });
    if (url === 'https://api.userprofile.autodesk.com/userinfo') {
      const sub = identities[Math.min(identityCall++, identities.length - 1)] ?? 'autodesk-user';
      return Response.json({ sub, name: 'Test user' });
    }
    if (url.includes('signeds3download')) return Response.json({ url: 'https://bucket.s3.eu-west-1.amazonaws.com/file?sig=private' });
    if (url.includes('amazonaws.com')) return storageResponse?.() ?? new Response('ISO-10303-21;');
    return Response.json({ data: [] });
  } });
  return { handler, calls };
}
export async function bootstrap(handler: ReturnType<typeof createAutodeskHandler>) {
  const response = await handler(new Request(`${origin}/api/autodesk/session`));
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  const body = await response.json() as { csrf: string; identity: unknown };
  return { cookie, csrf: body.csrf };
}
export async function login(handler: ReturnType<typeof createAutodeskHandler>) {
  const session = await bootstrap(handler);
  const authorize = await handler(new Request(`${origin}/api/autodesk/authorize`, { method: 'POST', headers: { cookie: session.cookie, origin, 'x-ifclite-csrf': session.csrf } }));
  const transaction = await authorize.json() as { url: string; state: string };
  const pendingCookie = authorize.headers.get('set-cookie')!.split(';')[0];
  const callback = await handler(new Request(`${origin}/api/autodesk/callback?code=code&state=${transaction.state}`, { headers: { cookie: pendingCookie } }));
  return { ...session, transaction, callback, cookie: callback.headers.get('set-cookie')!.split(';')[0] };
}
/** A handler whose Autodesk token exchanges wait until the test calls `release()`. */
export function gatedHarness(options: Pick<AutodeskServiceConfig, 'maxSessions'> = {}) {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const counts = { token: 0, userinfo: 0 }; const waiters: { n: number; resolve: () => void }[] = [];
  const handler = createAutodeskHandler({ ...options, origin, clientId: 'app', clientSecret: 'secret', fetch: async input => {
    if (String(input).endsWith('/token')) {
      counts.token++; for (const waiter of waiters) if (counts.token >= waiter.n) waiter.resolve();
      await gate; return Response.json({ access_token: 'PRIVATE_ACCESS_TOKEN', expires_in: 3600 });
    }
    counts.userinfo++; return Response.json({ sub: 'autodesk-user' });
  } });
  /** Resolves once `n` token exchanges have started. */
  const exchanges = (n: number) => new Promise<void>(resolve => { if (counts.token >= n) resolve(); else waiters.push({ n, resolve }); });
  /** Starts an anonymous sign-in and returns its callback request plus the pending cookie and CSRF token. */
  const pendingSignIn = async () => {
    const session = await bootstrap(handler);
    const authorize = await handler(new Request(`${origin}/api/autodesk/authorize`, { method: 'POST', headers: { cookie: session.cookie, origin, 'x-ifclite-csrf': session.csrf } }));
    const { state } = await authorize.json() as { state: string };
    const cookie = authorize.headers.get('set-cookie')!.split(';')[0];
    return { cookie, csrf: session.csrf, callback: () => new Request(`${origin}/api/autodesk/callback?code=code&state=${state}`, { headers: { cookie } }) };
  };
  return { handler, counts, release, exchanges, pendingSignIn };
}
/** The redirect's query parameters and whether it set a live session cookie. */
export function redirect(response: Response) {
  const params = new URL(response.headers.get('location') ?? '').searchParams;
  const cookie = response.headers.get('set-cookie');
  return { connected: params.get('connected'), error: params.get('error'), session: Boolean(cookie && !cookie.includes('Max-Age=0')) };
}
