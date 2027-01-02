/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer binding of the BIMcollab Documents source: it rides on the saved
 * BIMcollab BCF connection, only ever reaches the same-origin relay, and
 * rebinds when the connected account changes.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PluginContext } from '@ifc-lite/plugin-api';
import { createBimcollabRelayHandler } from '../../../../../server/sources/bimcollab-relay.js';
import { SourceHost } from './source-host.js';
import type { BcfServerConfig } from '../bcf-server-config.js';
import {
  BimcollabNotConnectedError, ViewerBimcollabProvider, bimcollabSessionFromConfig, relayOnlyFetch, retryUnauthorized,
} from './bimcollab-source.js';

const SPACE = '728fc6a4-92dc-4724-a4d0-fa0e4085d2ee';

function jwt(payload: Record<string, unknown>): string {
  const b64 = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${b64({ alg: 'RS256' })}.${b64(payload)}.sig`;
}

function config(overrides: Partial<BcfServerConfig> = {}): BcfServerConfig {
  return {
    serverUrl: 'https://busa.bimcollab.com/bcf', userId: 'user@example.com',
    accessToken: jwt({ aud: 'bcf', spaceGuid: SPACE }), refreshToken: '', tokenExpiresAt: 0,
    clientId: '', clientSecret: '', tokenRelay: '', projectId: '', projectName: '', ...overrides,
  };
}

function memoryCtx(): PluginContext {
  const values = new Map<string, string>();
  // The wrapper only uses ctx.storage; its transport carries its own fetch.
  return { storage: {
    get: async (key: string) => values.get(key),
    set: async (key: string, value: string) => { values.set(key, value); },
    delete: async (key: string) => { values.delete(key); },
    keys: async () => [...values.keys()],
  } } as unknown as PluginContext;
}
const ctx = memoryCtx();

describe('relayOnlyFetch', () => {
  it('refuses anything but the same-origin relay path', async () => {
    const guarded = relayOnlyFetch('https://www.ifclite.com');
    for (const url of ['https://api.eu.bimcollab.com/spaces/x', 'https://evil.test/api/bimcollab/docs', '/api/bimcollabX/docs', '/api/other']) {
      await assert.rejects(guarded(url), /may only call \/api\/bimcollab\//);
    }
  });
});

describe('bimcollabSessionFromConfig', () => {
  it('needs a BIMcollab space URL and a spaceGuid claim', () => {
    assert.deepEqual(
      (({ spaceGuid, spaceLabel }) => ({ spaceGuid, spaceLabel }))(bimcollabSessionFromConfig(config())!),
      { spaceGuid: SPACE, spaceLabel: 'busa' },
    );
    assert.equal(bimcollabSessionFromConfig(null), null);
    assert.equal(bimcollabSessionFromConfig(config({ serverUrl: 'https://api.bimdata.io/bcf' })), null);
    assert.equal(bimcollabSessionFromConfig(config({ accessToken: 'opaque-token' })), null);
  });
});

describe('ViewerBimcollabProvider', () => {
  it('is interactive and explains where to connect when there is no BIMcollab session', async () => {
    const provider = new ViewerBimcollabProvider(() => null, relayOnlyFetch('https://www.ifclite.com'));
    assert.equal(provider.manifest.auth, 'interactive');
    assert.equal(await provider.auth.restore(ctx), null);
    await assert.rejects(provider.auth.signIn(ctx), BimcollabNotConnectedError);
    await assert.rejects(provider.listProjects(ctx), BimcollabNotConnectedError);
  });

  it('lists through the relay with the saved bearer token, and rebinds on account change', async () => {
    let current = config();
    const calls: { url: string; auth: string | null }[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') });
      return Response.json({ locationGroups: [], locations: [{ locationId: 'loc', name: 'Default', projects: [
        { projectId: 'p1', name: 'BUSA Herisau', projectPhases: [] },
      ] }] });
    }) as typeof fetch;
    const provider = new ViewerBimcollabProvider(() => current, fetchFn);
    assert.deepEqual(await provider.auth.restore(ctx), {
      id: 'user@example.com', displayName: 'user@example.com', email: 'user@example.com', organization: 'busa',
    });
    const page = await provider.listProjects(ctx);
    assert.deepEqual(page.items.map(p => p.name), ['BUSA Herisau']);
    assert.equal(calls[0].url, `/api/bimcollab/docs/${SPACE}/project-structure`);
    assert.equal(calls[0].auth, `Bearer ${current.accessToken}`);

    const other = '00000000-0000-4000-8000-000000000001';
    current = config({ userId: 'other@example.com', accessToken: jwt({ spaceGuid: other }) });
    await provider.listProjects(ctx);
    assert.equal(calls[1].url, `/api/bimcollab/docs/${other}/project-structure`);
    assert.equal(calls[1].auth, `Bearer ${current.accessToken}`);
  });
});

describe('ViewerBimcollabProvider downloads through SourceHost (#15514)', () => {
  const origin = 'https://viewer.example.test';
  const ref = { projectId: 'p', containerId: 'root', fileId: 'd' };
  const azure = 'https://storage.blob.core.windows.net/file?sig=example';
  const blocked = 'https://storage.blob.core.windows.net.invalid/file?sig=example';
  const version = { documentId: 'd', documentVersionId: 'v', versionNumber: '4', fileName: 'model.ifczip' };

  // Run both the viewer policy and the server relay. Only the upstreams are fake.
  for (const region of ['eu', 'uk']) {
    it(`opens an indexed current model in ${region} without contacting or relaying the blocked link`, async t => {
      const saved = config({ serverUrl: 'https://demo.bimcollab.com/bcf' });
      const provider = new ViewerBimcollabProvider(() => saved, relayOnlyFetch(origin));
      const host = new SourceHost();
      assert.equal(host.register(provider), true);
      const context = host.createContext(provider.manifest, {});
      const downloads: string[] = [];
      const relay = createBimcollabRelayHandler({ allowedOrigins: [origin] }, {
        fetchImpl: async (input, init) => {
          const url = new URL(String(input));
          assert.equal(init?.redirect, 'manual');
          assert.equal(init?.credentials, 'omit');
          assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${saved.accessToken}`);
          assert.ok(!url.href.includes('sig=') && !String(init?.body).includes('sig='));
          if (url.origin === 'https://demo.bimcollab.com') {
            if (url.pathname === '/documents/api/documentapi/getdocuments') {
              const data = JSON.parse(String(init?.body)).locationId === 2 ? [{
                id: 1, documentNumber: 'D1', allowDownload: true,
                attachedToLocation: { id: 2, name: 'Location' }, attachedToProject: { id: 3, name: 'Project' },
                attachedToProjectPhase: null, latestVersion: { id: 42, versionNumber: 4, originalFileName: 'model.ifczip' },
              }] : [];
              return Response.json({ recordsTotal: data.length, data });
            }
            downloads.push(url.pathname);
            return new Response('PK-model');
          }
          if (region === 'uk' && url.hostname === 'api.eu.bimcollab.com') return new Response(null, { status: 404 });
          assert.equal(url.origin, `https://api.${region}.bimcollab.com`);
          const base = `/spaces/${SPACE}/documents/v1/`;
          assert.ok(url.pathname.startsWith(base));
          switch (url.pathname.slice(base.length)) {
            case 'project-structure': return Response.json({ locations: [{ locationId: 'loc', name: 'Location',
              projects: [{ projectId: 'p', name: 'Project' }] }] });
            case 'projects/p/documents': return Response.json([{ documentId: 'd', documentNumber: 'D1', latestVersion: version }]);
            case 'documents/d/document-versions': return Response.json([version, { ...version, documentVersionId: 'old' }]);
            case 'documents/d/download':
            case 'document-versions/v/download':
            case 'document-versions/old/download': return Response.json({ downloadUrl: blocked });
            default: throw new Error('Unexpected Documents route');
          }
        },
      });
      t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        assert.equal(new URL(request.url).origin, origin);
        assert.equal(request.credentials, 'omit');
        assert.equal(request.redirect, 'error');
        assert.ok(!request.url.includes('sig='));
        return relay(request);
      });
      await assert.rejects(context.fetchPublic(blocked), /publicNetwork/);
      await provider.listProjects(context);
      const selected = region === 'eu' ? ref : { ...ref, revisionId: 'v' };
      assert.equal(new TextDecoder().decode(await provider.download(context, selected)), 'PK-model');
      await assert.rejects(provider.download(context, { ...ref, revisionId: 'old' }), /cannot download older versions/);
      assert.deepEqual(downloads, ['/documents/da/location/0/project/0/documentinstance/download/42']);
    });
  }

  it('keeps Azure downloads credential-free and never retries storage errors through the space', async t => {
    const provider = new ViewerBimcollabProvider(() => config(), relayOnlyFetch(origin));
    const context = new SourceHost().createContext(provider.manifest, {});
    let status = 200;
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === azure) {
        assert.equal(init?.credentials, 'omit');
        assert.equal(new Headers(init?.headers).has('authorization'), false);
        return new Response(status === 200 ? 'PK-azure' : 'No download URL available for this document', { status });
      }
      assert.equal(String(input), `${origin}/api/bimcollab/docs/${SPACE}/document-versions/old/download`);
      return Response.json({ downloadUrl: azure });
    });
    const historical = { ...ref, revisionId: 'old' };
    assert.equal(new TextDecoder().decode(await provider.download(context, historical)), 'PK-azure');
    for (status of [403, 404]) await assert.rejects(provider.download(context, historical), { status });
  });

  it('opens a blocked-host current model when the index uses recordsFiltered and download redirects to storage (#15947)', async t => {
    const saved = config({ serverUrl: 'https://demo.bimcollab.com/bcf' });
    const provider = new ViewerBimcollabProvider(() => saved, relayOnlyFetch(origin));
    const host = new SourceHost();
    assert.equal(host.register(provider), true);
    const context = host.createContext(provider.manifest, {});
    const storageTarget = 'https://files.eu.bimcollab.com/models/model.ifczip?sig=signed';
    const seenStorageAuth: Array<string | null> = [];
    const relay = createBimcollabRelayHandler({ allowedOrigins: [origin] }, {
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        assert.equal(init?.redirect, 'manual');
        assert.equal(init?.credentials, 'omit');
        const auth = new Headers(init?.headers).get('authorization');
        if (url.href === storageTarget) {
          seenStorageAuth.push(auth);
          return new Response('PK-redirected-model', { headers: { 'content-type': 'application/octet-stream' } });
        }
        assert.equal(auth, `Bearer ${saved.accessToken}`);
        if (url.origin === 'https://demo.bimcollab.com') {
          if (url.pathname === '/documents/api/documentapi/getdocuments') {
            const locationId = JSON.parse(String(init?.body)).locationId as number;
            if (locationId === 1) return Response.json({ recordsTotal: 25, recordsFiltered: 0, data: [] });
            if (locationId === 2) {
              return Response.json({
                recordsTotal: 40,
                recordsFiltered: 1,
                data: [{
                  id: 1, documentNumber: 'D1', allowDownload: true,
                  attachedToLocation: { id: 2, name: 'Location' }, attachedToProject: { id: 3, name: 'Project' },
                  attachedToProjectPhase: null, latestVersion: { id: 42, versionNumber: 4, originalFileName: 'model.ifczip' },
                }],
              });
            }
            return Response.json({ recordsTotal: 0, recordsFiltered: 0, data: [] });
          }
          if (url.pathname === '/documents/da/location/0/project/0/documentinstance/download/42') {
            return new Response(null, { status: 302, headers: { location: storageTarget } });
          }
        }
        assert.equal(url.origin, 'https://api.eu.bimcollab.com');
        const base = `/spaces/${SPACE}/documents/v1/`;
        switch (url.pathname.slice(base.length)) {
          case 'project-structure': return Response.json({ locations: [{ locationId: 'loc', name: 'Location',
            projects: [{ projectId: 'p', name: 'Project' }] }] });
          case 'projects/p/documents': return Response.json([{ documentId: 'd', documentNumber: 'D1', latestVersion: version }]);
          case 'documents/d/document-versions': return Response.json([version]);
          case 'document-versions/v/download': return Response.json({ downloadUrl: blocked });
          default: throw new Error(`Unexpected Documents route: ${url.pathname}`);
        }
      },
    });
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => relay(new Request(input, init)));
    const bytes = await provider.download(context, { ...ref, revisionId: 'v' });
    assert.equal(new TextDecoder().decode(bytes), 'PK-redirected-model');
    assert.deepEqual(seenStorageAuth, [null]);
  });
});

describe('ViewerBimcollabProvider region', () => {
  it('keeps the UK region through a token refresh and starts over with EU for another space', async () => {
    let current = config();
    const calls: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      const path = String(input).replace('/api/bimcollab/docs/', '');
      calls.push(path);
      return path.startsWith('uk/') ? Response.json({ locations: [] }) : new Response(null, { status: 404 });
    }) as typeof fetch;
    const provider = new ViewerBimcollabProvider(() => current, fetchFn);
    await provider.listProjects(memoryCtx());
    current = config({ accessToken: jwt({ aud: 'bcf', spaceGuid: SPACE, refreshed: true }) });
    await provider.listProjects(memoryCtx());
    assert.deepEqual(calls, [`${SPACE}/project-structure`, `uk/${SPACE}/project-structure`, `uk/${SPACE}/project-structure`]);

    const other = '00000000-0000-4000-8000-000000000001';
    current = config({ accessToken: jwt({ spaceGuid: other }) });
    await provider.listProjects(memoryCtx());
    assert.deepEqual(calls.slice(3), [`${other}/project-structure`, `uk/${other}/project-structure`]);
  });
});

describe('ViewerBimcollabProvider parallel first requests', () => {
  it('share one transport, so UK is asked once', async () => {
    const calls: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      calls.push(String(input).replace('/api/bimcollab/docs/', ''));
      return new Response(null, { status: 403 });
    }) as typeof fetch;
    const provider = new ViewerBimcollabProvider(() => config(), fetchFn);
    const results = await Promise.allSettled([1, 2, 3].map(() => provider.listProjects(memoryCtx())));
    assert.deepEqual(results.map(result => result.status === 'rejected' && (result.reason as { status?: number }).status), [403, 403, 403]);
    assert.deepEqual(calls.filter(call => call.startsWith('uk/')), [`uk/${SPACE}/project-structure`]);
  });
});

describe('ViewerBimcollabProvider sign-out', () => {
  it('stays signed out for that account across restore until signed in again; another account is unaffected', async () => {
    let current = config();
    const fetchFn = (async () => Response.json({ locationGroups: [], locations: [] })) as typeof fetch;
    const provider = new ViewerBimcollabProvider(() => current, fetchFn);
    const sourceCtx = memoryCtx();
    assert.ok(await provider.auth.restore(sourceCtx));
    await provider.auth.signOut(sourceCtx);
    assert.equal(await provider.auth.restore(sourceCtx), null);
    assert.equal(await provider.auth.getIdentity(sourceCtx), null);
    await assert.rejects(provider.listProjects(sourceCtx), BimcollabNotConnectedError);
    // A different account in the BCF connection is not covered by that sign-out.
    const signedOutAccount = current;
    current = config({ userId: 'other@example.com' });
    assert.ok(await provider.auth.restore(sourceCtx));
    current = signedOutAccount;
    assert.equal(await provider.auth.restore(sourceCtx), null);
    assert.ok(await provider.auth.signIn(sourceCtx));
    assert.ok(await provider.auth.restore(sourceCtx));
    assert.deepEqual((await provider.listProjects(sourceCtx)).items, []);
  });

  it('keeps a sign-out across fresh contexts when storage does not persist (blocked localStorage)', async () => {
    const provider = new ViewerBimcollabProvider(() => config(), (async () => Response.json({ locations: [] })) as typeof fetch);
    const now = Date.now;
    try {
      Date.now = () => 1_000;
      await provider.auth.signOut(memoryCtx());
      // Every operation gets a new context whose fallback storage is empty.
      assert.equal(await provider.auth.restore(memoryCtx()), null);
      await assert.rejects(provider.listProjects(memoryCtx()), BimcollabNotConnectedError);
      Date.now = () => 2_000;
      await provider.auth.signIn(memoryCtx());
      assert.ok(await provider.auth.restore(memoryCtx()));
    } finally { Date.now = now; }
  });

  it('an explicit sign-in outranks a stale sign-out marker left in another context', async () => {
    const provider = new ViewerBimcollabProvider(() => config(), (async () => Response.json({ locations: [] })) as typeof fetch);
    const ctxA = memoryCtx();
    const now = Date.now;
    try {
      Date.now = () => 1_000;
      await provider.auth.signOut(ctxA);
      Date.now = () => 2_000;
      await provider.auth.signIn(memoryCtx());
      // ctxA still holds the older marker; the later explicit sign-in wins.
      assert.ok(await provider.auth.restore(ctxA));
      assert.deepEqual((await provider.listProjects(ctxA)).items, []);
      // Signing out again applies everywhere.
      Date.now = () => 3_000;
      await provider.auth.signOut(memoryCtx());
      assert.equal(await provider.auth.restore(ctxA), null);
    } finally { Date.now = now; }
  });

  it('honours a sign-out written in another tab AFTER this session signed in', async () => {
    const provider = new ViewerBimcollabProvider(() => config(), (async () => Response.json({ locations: [] })) as typeof fetch);
    const shared = memoryCtx();
    const now = Date.now;
    try {
      Date.now = () => 1_000;
      await provider.auth.signIn(shared);
      assert.ok(await provider.auth.restore(shared));
      // Tab B (its own provider instance, same shared storage) signs out later.
      const otherTab = new ViewerBimcollabProvider(() => config(), (async () => Response.json({ locations: [] })) as typeof fetch);
      Date.now = () => 2_000;
      await otherTab.auth.signOut(shared);
      assert.equal(await provider.auth.restore(shared), null);
      await assert.rejects(provider.listProjects(shared), BimcollabNotConnectedError);
    } finally { Date.now = now; }
  });

  it('the action taken last wins even within the same millisecond', async () => {
    const provider = new ViewerBimcollabProvider(() => config(), (async () => Response.json({ locations: [] })) as typeof fetch);
    const shared = memoryCtx();
    const now = Date.now;
    try {
      Date.now = () => 5_000;
      await provider.auth.signOut(shared);
      await provider.auth.signIn(shared);
      assert.ok(await provider.auth.restore(shared));
      await provider.auth.signOut(shared);
      assert.equal(await provider.auth.restore(shared), null);
    } finally { Date.now = now; }
  });

  it('a stale in-memory copy in one tab never undoes a newer sign-in made in another tab', async () => {
    const shared = memoryCtx();
    const accountA = config();
    const accountB = config({ userId: 'b@example.com' });
    let tabAConnection = accountA;
    const tabA = new ViewerBimcollabProvider(() => tabAConnection, (async () => Response.json({ locations: [] })) as typeof fetch);
    const tabB = new ViewerBimcollabProvider(() => accountA, (async () => Response.json({ locations: [] })) as typeof fetch);
    const now = Date.now;
    try {
      Date.now = () => 1_000;
      await tabA.auth.signOut(shared);              // A signed out (tab A keeps a copy)
      Date.now = () => 2_000;
      await tabB.auth.signIn(shared);               // tab B signs A back in
      tabAConnection = accountB;
      Date.now = () => 3_000;
      await tabA.auth.signOut(shared);              // tab A signs out B, merging its stale copy
      assert.ok(await tabB.auth.restore(shared));   // A is still signed in
      tabAConnection = accountA;
      assert.ok(await tabA.auth.restore(shared));
      tabAConnection = accountB;
      assert.equal(await tabA.auth.restore(shared), null);
    } finally { Date.now = now; }
  });

  it('remembers every signed-out account: signing out of B does not sign A back in', async () => {
    const a = config();
    const b = config({ userId: 'b@example.com' });
    let current = a;
    const provider = new ViewerBimcollabProvider(() => current, (async () => Response.json({ locations: [] })) as typeof fetch);
    const sourceCtx = memoryCtx();
    await provider.auth.signOut(sourceCtx);
    current = b;
    await provider.auth.signOut(sourceCtx);
    current = a;
    assert.equal(await provider.auth.restore(sourceCtx), null);
    current = b;
    assert.equal(await provider.auth.restore(sourceCtx), null);
    await provider.auth.signIn(sourceCtx);
    current = a;
    assert.equal(await provider.auth.restore(sourceCtx), null);
  });
});

describe('retryUnauthorized', () => {
  it('refreshes once on 401 and retries with the new bearer', async () => {
    const seen: (string | null)[] = [];
    const fetchFn = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get('authorization');
      seen.push(auth);
      return new Response(null, { status: auth === 'Bearer fresh' ? 200 : 401 });
    }) as typeof fetch;
    let refreshes = 0;
    const response = await retryUnauthorized(fetchFn, async () => { refreshes++; return 'fresh'; })('/api/bimcollab/docs/x', { headers: { Authorization: 'Bearer stale' } });
    assert.equal(response.status, 200);
    assert.deepEqual(seen, ['Bearer stale', 'Bearer fresh']);
    assert.equal(refreshes, 1);
  });

  it('returns the 401 untouched when no refresh is possible, and passes other statuses through', async () => {
    let calls = 0;
    const unauthorized = (async () => { calls++; return new Response(null, { status: 401 }); }) as typeof fetch;
    assert.equal((await retryUnauthorized(unauthorized, async () => null)('/api/bimcollab/x')).status, 401);
    assert.equal(calls, 1);
    const forbidden = (async () => new Response(null, { status: 403 })) as typeof fetch;
    let refreshed = false;
    assert.equal((await retryUnauthorized(forbidden, async () => { refreshed = true; return 'x'; })('/api/bimcollab/x')).status, 403);
    assert.equal(refreshed, false);
  });
});
