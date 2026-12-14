/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { createAutodeskHandler } from '../src/handler.js';
import type { AutodeskServiceConfig } from '../src/config.js';
export const origin = 'https://viewer.example';
type HarnessOptions = Pick<AutodeskServiceConfig, 'now' | 'adapters' | 'maxConcurrentImports' | 'maxConcurrentStorageStreams' | 'maxArtifactBytes' | 'maxSessions'> & {
  identities?: readonly string[];
  /** How many identity lookups fail with a 500 before they succeed. */
  identityFailures?: number;
  /** Signed-URL download response; defaults to a small IFC body. */
  storageResponse?: () => Response;
};
export function harness({ identities = ['autodesk-user'], identityFailures = 0, storageResponse, ...options }: HarnessOptions = {}) {
  const calls: { url: string; auth: string | null; form: URLSearchParams; abortedAtCall: boolean }[] = [];
  let identityCall = 0;
  const handler = createAutodeskHandler({ ...options, origin, clientId: 'app', clientSecret: 'secret', fetch: async (input, init) => {
    const url = String(input); calls.push({ url, abortedAtCall: init?.signal?.aborted === true, auth: new Headers(init?.headers).get('authorization'), form: new URLSearchParams(typeof init?.body === 'string' || init?.body instanceof URLSearchParams ? init.body : undefined) });
    if (url.endsWith('/token')) return Response.json({ access_token: 'PRIVATE_ACCESS_TOKEN', refresh_token: 'PRIVATE_REFRESH_TOKEN', expires_in: 3600 });
    if (url === 'https://api.userprofile.autodesk.com/userinfo') {
      if (identityFailures > 0) { identityFailures--; return new Response('unavailable', { status: 500 }); }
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
/** Bootstraps an anonymous viewer and posts authorize, returning the raw authorize response. */
export async function authorize(handler: ReturnType<typeof createAutodeskHandler>) {
  const session = await bootstrap(handler);
  const response = await handler(new Request(`${origin}/api/autodesk/authorize`, { method: 'POST', headers: { cookie: session.cookie, origin, 'x-ifclite-csrf': session.csrf } }));
  return { csrf: session.csrf, response };
}
/** Starts an anonymous sign-in: its pending cookie, CSRF token and a factory for the provider callback. */
export async function pendingSignIn(handler: ReturnType<typeof createAutodeskHandler>) {
  const { csrf, response } = await authorize(handler);
  const transaction = await response.json() as { url: string; state: string };
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  return { csrf, cookie, transaction, callback: (sent = cookie) => new Request(`${origin}/api/autodesk/callback?code=code&state=${transaction.state}`, { headers: { cookie: sent } }) };
}
/** Starts a signed-in session's re-authorize and returns its provider callback request. */
export async function reauthorize(handler: ReturnType<typeof createAutodeskHandler>, cookie: string) {
  const { csrf } = await (await handler(new Request(`${origin}/api/autodesk/session`, { headers: { cookie } }))).json() as { csrf: string };
  const authorized = await handler(new Request(`${origin}/api/autodesk/authorize`, { method: 'POST', headers: { cookie, origin, 'x-ifclite-csrf': csrf } }));
  if (!authorized.ok) throw new Error(`re-authorize refused with ${authorized.status}`);
  const { state } = await authorized.json() as { state: string };
  return new Request(`${origin}/api/autodesk/callback?code=code&state=${state}`, { headers: { cookie } });
}
export async function login(handler: ReturnType<typeof createAutodeskHandler>) {
  const signIn = await pendingSignIn(handler);
  const callback = await handler(signIn.callback());
  return { csrf: signIn.csrf, transaction: signIn.transaction, callback, cookie: callback.headers.get('set-cookie')!.split(';')[0] };
}
/** A handler whose Autodesk token exchanges (or, with `gate: 'identity'`, identity lookups) wait until the test calls `release()`. */
export function gatedHarness(options: Pick<AutodeskServiceConfig, 'maxSessions'> = {}, { gate: gated = 'token' as 'token' | 'identity' } = {}) {
  // `release()` lets held and later exchanges through; `hold()` makes exchanges started after it wait again.
  let open!: () => void; let gate!: Promise<void>;
  const hold = () => { gate = new Promise<void>(resolve => { open = resolve; }); }; hold();
  const release = () => open();
  const counts = { token: 0, userinfo: 0 }; const waiters: { n: number; resolve: () => void }[] = [];
  const handler = createAutodeskHandler({ ...options, origin, clientId: 'app', clientSecret: 'secret', fetch: async input => {
    const call = String(input).endsWith('/token') ? 'token' : 'userinfo'; counts[call]++;
    if (call === (gated === 'token' ? 'token' : 'userinfo')) {
      for (const waiter of waiters) if (counts[call] >= waiter.n) waiter.resolve();
      await gate;
    }
    return call === 'token' ? Response.json({ access_token: 'PRIVATE_ACCESS_TOKEN', expires_in: 3600 }) : Response.json({ sub: 'autodesk-user' });
  } });
  /** Resolves once `n` gated calls have started. */
  const exchanges = (n: number) => new Promise<void>(resolve => { if (counts[gated === 'token' ? 'token' : 'userinfo'] >= n) resolve(); else waiters.push({ n, resolve }); });
  /** The callback's redirect, or a marker if exchange `n` starts first, so a missing refusal fails instead of hanging. */
  const beforeExchange = (n: number, callback: Request) => Promise.race([handler(callback).then(redirect), exchanges(n).then(() => `exchange ${n} started`)]);
  return { handler, counts, hold, release, exchanges, beforeExchange, pendingSignIn: () => pendingSignIn(handler) };
}
/** The redirect's query parameters and whether it set a live session cookie. */
export function redirect(response: Response) {
  const params = new URL(response.headers.get('location') ?? '').searchParams;
  const cookie = response.headers.get('set-cookie');
  return { connected: params.get('connected'), error: params.get('error'), session: Boolean(cookie && !cookie.includes('Max-Age=0') && !/=(oauth|bootstrap)\./.test(cookie)),
    /** The cookie pair the browser would now send. */ cookie: cookie?.split(';')[0] };
}
