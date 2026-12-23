/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The BIMcollab provider through the REAL relay to a fake EU and UK upstream.
 * The provider picks the region and the relay picks the host; tested apart,
 * they could still disagree about the route between them.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { PluginContext } from '@ifc-lite/plugin-api';
import { BimcollabProvider, RelayBimcollabTransport } from '../../packages/source-bimcollab/src/index.js';
import { createBimcollabRelayHandler, loadBimcollabRelayConfig } from '../../server/sources/bimcollab-relay.js';

const APP = 'https://www.ifclite.com';
const SPACE = '12345678-1234-1234-abcd-123456789abc';
const EU = `https://api.eu.bimcollab.com/spaces/${SPACE}/documents/v1`;
const UK = `https://api.uk.bimcollab.com/spaces/${SPACE}/documents/v1`;
// The transport carries its own fetch, so the provider never touches the context here.
const ctx = {} as PluginContext;

function open(upstream: (url: string) => Response) {
  const urls: string[] = [];
  const relay = createBimcollabRelayHandler(loadBimcollabRelayConfig({}), { fetchImpl: async (url, init) => {
    urls.push(String(url));
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fake-token');
    return upstream(String(url));
  } });
  const fetchFn = ((path: string, init?: RequestInit) => relay(new Request(new URL(path, APP), init))) as typeof fetch;
  return { urls, provider: new BimcollabProvider({
    session: { spaceGuid: SPACE, spaceLabel: 'demo', getAccessToken: async () => 'fake-token' },
    transport: new RelayBimcollabTransport('/api/bimcollab', fetchFn),
  }) };
}
const structure = () => Response.json({ locations: [{ locationId: 'l', name: 'L', projects: [{ projectId: 'p', name: 'P' }] }] });

test('BIMcollab provider through the relay: an EU space never reaches the UK host', async () => {
  const { provider, urls } = open(url => url.endsWith('/project-structure') ? structure() : Response.json([]));
  assert.equal((await provider.listProjects(ctx)).items.length, 1);
  await provider.listFiles(ctx, 'p', 'root');
  assert.deepEqual(urls, [`${EU}/project-structure`, `${EU}/projects/p/documents?limit=100&offset=0`]);
});

test('BIMcollab provider through the relay: a space EU does not have is opened from UK, for every later call', async () => {
  const { provider, urls } = open(url => !url.startsWith(UK) ? new Response(null, { status: 404 })
    : url.endsWith('/project-structure') ? structure() : Response.json([]));
  assert.equal((await provider.listProjects(ctx)).items.length, 1);
  await provider.listFiles(ctx, 'p', 'root');
  assert.deepEqual(urls, [`${EU}/project-structure`, `${UK}/project-structure`, `${UK}/projects/p/documents?limit=100&offset=0`]);
});

test('BIMcollab provider through the relay: no document access in EU asks UK once and shows the EU answer', async () => {
  const { provider, urls } = open(url => new Response(null, { status: url.startsWith(UK) ? 404 : 403 }));
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(provider.listProjects(ctx), { name: 'BimcollabHttpError', status: 403 });
  }
  assert.deepEqual(urls, [`${EU}/project-structure`, `${UK}/project-structure`, `${EU}/project-structure`]);
});

test('BIMcollab provider through the relay: a 401 or server error from EU never reaches UK', async () => {
  for (const status of [401, 500]) {
    const { provider, urls } = open(() => new Response(null, { status }));
    await assert.rejects(provider.listProjects(ctx), { name: 'BimcollabHttpError', status });
    assert.deepEqual(urls, [`${EU}/project-structure`]);
  }
});
