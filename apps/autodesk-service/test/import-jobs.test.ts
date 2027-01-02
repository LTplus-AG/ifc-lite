/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it, vi } from 'vitest';
import { harness, login, origin } from './handler-fixture.js';
import type { NativeArtifactAdapter } from '../src/config.js';

const ref = { projectId: 'project', containerId: 'folder', fileId: 'file', revisionId: 'version' };
type Auth = Awaited<ReturnType<typeof login>>;
function request(path: string, auth: Auth, method: 'GET' | 'POST' = 'GET', body?: unknown): Request {
  const headers = { cookie: auth.cookie, origin, 'x-ifclite-csrf': auth.csrf };
  const url = `${origin}/api/autodesk/${path}`;
  if (method === 'GET') return new Request(url, { headers });
  return new Request(url, { method: 'POST', headers, body: body ? JSON.stringify(body) : undefined });
}
async function sessionCsrf(handler: ReturnType<typeof harness>['handler'], auth: Auth): Promise<Auth> {
  const response = await handler(request('session', auth));
  return { ...auth, csrf: ((await response.json()) as { csrf: string }).csrf };
}
function deferred() {
  let complete!: (value: Awaited<ReturnType<NativeArtifactAdapter['convert']>>) => void;
  let aborted!: () => void;
  const abort = new Promise<void>((resolve) => { aborted = resolve; });
  const result = new Promise<Awaited<ReturnType<NativeArtifactAdapter['convert']>>>((resolve) => { complete = resolve; });
  const adapter: NativeArtifactAdapter = { kind: 'proposal', convert: async ({ signal }) => {
    signal.addEventListener('abort', aborted, { once: true });
    return result;
  } };
  return { adapter, complete, abort };
}
describe('session-owned asynchronous native imports', () => {
  it('refreshes before starting SDK work when the old token cannot cover the job deadline (#6827)', async () => {
    let now = Date.now(); let started = false;
    const adapter: NativeArtifactAdapter = { kind: 'exchange', convert: async () => {
      started = true; return { revisionId: 'version', format: 'ifc', bytes: new TextEncoder().encode('ISO-10303-21;') };
    } };
    const h = harness({ now: () => now, adapters: [adapter] });
    let auth = await sessionCsrf(h.handler, await login(h.handler));
    for (let step = 0; step < 2; step++) { now += 20 * 60_000; auth = await sessionCsrf(h.handler, auth); }
    expect(h.calls.filter(call => call.form.get('grant_type') === 'refresh_token')).toHaveLength(0);
    now += 5 * 60_000; // Fifteen minutes remain: insufficient for a full SDK job plus setup.
    const accepted = await h.handler(request('import', auth, 'POST', { kind: 'exchange', ref, region: 'EMEA' }));
    expect(accepted.status).toBe(202);
    expect(h.calls.filter(call => call.form.get('grant_type') === 'refresh_token')).toHaveLength(1);
    await new Promise(resolve => setImmediate(resolve)); expect(started).toBe(true);
    const { id } = await accepted.json() as { id: string };
    await h.handler(request(`imports/${id}/cancel`, auth, 'POST'));
  });
  it('returns 202 before conversion, hides another session, pins artifact and consumes it once', async () => {
    const d = deferred(); const h = harness({ adapters: [d.adapter], maxConcurrentImports: 2 });
    const a = await sessionCsrf(h.handler, await login(h.handler));
    const b = await sessionCsrf(h.handler, await login(h.handler));
    const accepted = await h.handler(request('import', a, 'POST', { kind: 'proposal', ref, region: 'EMEA' }));
    expect(accepted.status).toBe(202);
    const { id } = await accepted.json() as { id: string };
    expect((await h.handler(request(`imports/${id}`, a))).status).toBe(200);
    expect((await h.handler(request(`imports/${id}`, b))).status).toBe(404);
    expect((await h.handler(request(`imports/${id}/artifact`, a))).status).toBe(409);
    d.complete({ revisionId: 'version', format: 'ifcx', bytes: new TextEncoder().encode('{"fixture":true}') });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await (await h.handler(request(`imports/${id}`, a))).json()).toEqual({ state: 'ready' });
    const artifact = await h.handler(request(`imports/${id}/artifact`, a));
    expect(artifact.headers.get('x-ifclite-revision')).toBe('version');
    expect(artifact.headers.get('x-ifclite-format')).toBe('ifcx');
    const busy = await h.handler(request('import', a, 'POST', { kind: 'proposal', ref, region: 'EMEA' }));
    expect(busy.status).toBe(429);
    await artifact.arrayBuffer();
    expect((await h.handler(request(`imports/${id}/artifact`, a))).status).toBe(404);
  });
  it.each(['ordinary', 'shared'])('snapshots only the artifact window with %s backing (#15259)', async (backing) => {
    const buffer = backing === 'shared' ? new SharedArrayBuffer(8) : new ArrayBuffer(8);
    const bytes = Buffer.from(buffer, 2, 3);
    new Uint8Array(buffer).fill(255);
    bytes.set([3, 1, 4]);
    const adapter: NativeArtifactAdapter = { kind: 'proposal', convert: async () => ({
      revisionId: ref.revisionId, format: 'ifcx', bytes,
    }) };
    const { handler } = harness({ adapters: [adapter] });
    try {
      const auth = await sessionCsrf(handler, await login(handler));
      const accepted = await handler(request('import', auth, 'POST', { kind: 'proposal', ref, region: 'EMEA' }));
      expect(accepted.status).toBe(202);
      const { id } = await accepted.json() as { id: string };
      expect(await (await handler(request(`imports/${id}`, auth))).json()).toEqual({ state: 'ready' });

      // Observe the backing store going into the real Response, which still copies its input.
      let responseBytes: Uint8Array | undefined;
      vi.stubGlobal('Response', new Proxy(Response, {
        construct(target, args) {
          if (args[0] instanceof Uint8Array) responseBytes = args[0];
          return Reflect.construct(target, args);
        },
      }));
      let claimed: Response;
      try {
        claimed = await handler(request(`imports/${id}/artifact`, auth));
      } finally {
        vi.unstubAllGlobals();
      }
      bytes.fill(0);
      expect(claimed.status).toBe(200);
      expect(new Uint8Array(await claimed.arrayBuffer())).toEqual(new Uint8Array([3, 1, 4]));
      expect(responseBytes?.byteLength).toBe(bytes.byteLength);
      if (backing === 'shared') {
        expect(responseBytes?.buffer).toBeInstanceOf(ArrayBuffer);
      } else {
        expect(responseBytes?.buffer).toBe(buffer);
        expect(responseBytes?.byteOffset).toBe(bytes.byteOffset);
      }
      expect((await handler(request(`imports/${id}/artifact`, auth))).status).toBe(404);
    } finally {
      await handler.close();
    }
  });
  it('bounds preparing jobs and retained artifacts until cancelled work settles', async () => {
    const d = deferred(); const h = harness({ adapters: [d.adapter], maxConcurrentImports: 2 });
    const a = await sessionCsrf(h.handler, await login(h.handler));
    const start = () => h.handler(request('import', a, 'POST', { kind: 'proposal', ref, region: 'US' }));
    const { id } = await (await start()).json() as { id: string };
    expect((await start()).status).toBe(429);
    const cancelled = await h.handler(request(`imports/${id}/cancel`, a, 'POST'));
    expect(cancelled.status).toBe(200); await d.abort;
    expect((await h.handler(request(`imports/${id}`, a))).status).toBe(404);
    expect((await start()).status).toBe(429);
    d.complete({ revisionId: 'version', format: 'ifcx', bytes: new Uint8Array([1]) });
    await new Promise(resolve => setImmediate(resolve));
    const second = await start(); expect(second.status).toBe(202);
    const next = (await second.json() as { id: string }).id;
    d.complete({ revisionId: 'version', format: 'ifcx', bytes: new Uint8Array([1]) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await start()).status).toBe(429);
    await h.handler(request(`imports/${next}/cancel`, a, 'POST'));
  });
  it('reserves import capacity across sessions belonging to the same Autodesk account (#13608)', async () => {
    const d = deferred();
    const h = harness({ adapters: [d.adapter], maxConcurrentImports: 2,
      identities: ['account-a', 'account-a', 'account-a', 'account-a', 'account-b', 'account-b'] });
    const a = await sessionCsrf(h.handler, await login(h.handler));
    const samePrincipal = await sessionCsrf(h.handler, await login(h.handler));
    const otherPrincipal = await sessionCsrf(h.handler, await login(h.handler));
    const start = (auth: Auth) => h.handler(request('import', auth, 'POST', { kind: 'proposal', ref, region: 'US' }));
    const first = await start(a); expect(first.status).toBe(202);
    const blocked = await start(samePrincipal); expect(blocked.status).toBe(429);
    const second = await start(otherPrincipal); expect(second.status).toBe(202);
    d.complete({ revisionId: 'version', format: 'ifcx', bytes: new Uint8Array([1]) });
    await new Promise(resolve => setImmediate(resolve));
    const firstId = (await first.json() as { id: string }).id;
    const secondId = (await second.json() as { id: string }).id;
    await h.handler(request(`imports/${firstId}/cancel`, a, 'POST'));
    await h.handler(request(`imports/${secondId}/cancel`, otherPrincipal, 'POST'));
  });
  it('sign-out aborts conversion and mismatched revisions cannot become downloadable artifacts', async () => {
    const d = deferred(); const h = harness({ adapters: [d.adapter] });
    const a = await sessionCsrf(h.handler, await login(h.handler));
    const first = await h.handler(request('import', a, 'POST', { kind: 'proposal', ref, region: 'US' }));
    const { id } = await first.json() as { id: string };
    d.complete({ revisionId: 'different', format: 'ifcx', bytes: new Uint8Array([1]) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const failed = await h.handler(request(`imports/${id}`, a));
    expect(failed.status).toBe(502);
    expect((await failed.json() as { code: string }).code).toBe('revision-mismatch');
    const waiting = deferred(); const other = harness({ adapters: [waiting.adapter] });
    const user = await sessionCsrf(other.handler, await login(other.handler));
    await other.handler(request('import', user, 'POST', { kind: 'proposal', ref, region: 'US' }));
    expect((await other.handler(request('signout', user, 'POST'))).status).toBe(200);
    await waiting.abort;
  });
  it('health checks do not allocate sessions or call Autodesk', async () => {
    const h = harness();
    const health = await h.handler(new Request('https://healthcheck.railway.app/healthz'));
    expect(health.status).toBe(200); expect(health.headers.has('set-cookie')).toBe(false);
    expect(h.calls).toHaveLength(0);
  });
});
