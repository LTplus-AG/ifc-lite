/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ExtensionRuntime, type Bundle, type InstalledExtensionRecord } from '@ifc-lite/extensions';
import { createBimContext } from '@ifc-lite/sdk';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { runExtensionCommand } from './host-commands.js';
import { createBimSandboxFactory } from './sandbox-factory.js';

// The reporter's original command from #12415.
const repro = `// Repro 2. Expected: the granted network.fetch host can be reached.
// Today: no fetch function exists, so no request is sent.
async function run(ctx) {
  const url = 'https://api3.geo.admin.ch/rest/services/height?easting=2600000&northing=1200000&sr=2056';
  const net = ctx.bim.network;
  const f = typeof fetch === 'function' ? fetch : typeof ctx.fetch === 'function' ? ctx.fetch
    : net && typeof net.fetch === 'function' ? net.fetch : null;
  let request = 'not sent (no fetch function)';
  if (f) {
    try {
      request = 'sent, status ' + (await f(url)).status;
    } catch (e) {
      request = 'sent, failed: ' + (e && e.message ? e.message : e);
    }
  }
  throw new Error('RESULT 2: fetch = ' + typeof fetch + ' | ctx.fetch = ' + typeof ctx.fetch + ' | ctx.network = ' + typeof ctx.network
    + ' | bim.network = ' + typeof net + ' | request = ' + request);
}`;
const extensionId = 'local.example.repro-network';
const commandId = 'local.example.gaps.network';
const path = 'src/network.js';
const host = 'api3.geo.admin.ch';
const grant = `network.fetch:${host}`;
const expectedUrl = `https://${host}/rest/services/height?easting=2600000&northing=1200000&sr=2056`;

test('#12415 extension commands send requests only through their installed host grants', async (t) => {
  const requests: Array<{ url: string; credentials?: RequestCredentials; redirect?: RequestRedirect }> = [];
  let response = new Response('{"height":540}', { status: 200 });
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    requests.push({ url: url.href, credentials: init.credentials, redirect: init.redirect });
    return response;
  });
  const sdk = createBimContext({ backend: new LocalBackend(useViewerStore) });
  const runtime = new ExtensionRuntime({ sdk, factory: createBimSandboxFactory({ sdk }) });
  t.after(() => runtime.disposeAll());

  const record: InstalledExtensionRecord = {
    id: extensionId, version: '0.0.1', installedAt: '2026-12-02T00:00:00.000Z',
    source: 'local', bundleHash: 'fixture', enabled: true, grantedCapabilities: ['model.read'],
  };
  const bundle: Bundle = {
    manifest: {
      manifestVersion: 1, id: extensionId, name: 'Repro 2 network', description: 'Minimal reproduction',
      version: '0.0.1', license: 'MPL-2.0', engines: { ifcLiteSdk: '>=0.0.0' },
      capabilities: ['model.read', grant], activation: [`onCommand:${commandId}`],
      contributes: {
        commands: [{ id: commandId, title: 'Repro 2 network', icon: 'globe' }],
        toolbar: [{ command: commandId, slot: 'toolbar.right' }],
      },
      entry: { commands: { [commandId]: path } },
    },
    files: new Map(),
  };
  const invoke = (source: string) => {
    bundle.files.set(path, { path, bytes: new TextEncoder().encode(source), text: source });
    return runExtensionCommand({
      sdk, runtime, storage: { listExtensions: async () => [record] },
      loader: { getBundle: () => bundle }, dispatcher: { fire: async () => [] },
    }, commandId, extensionId);
  };

  await assert.rejects(invoke(repro), /bim\.network = undefined \| request = not sent/);
  assert.deepEqual(requests, []);
  await runtime.deactivate(extensionId);
  record.grantedCapabilities = ['model.read', grant];

  await assert.rejects(invoke(repro), /fetch = undefined \| ctx\.fetch = undefined \| ctx\.network = undefined \| bim\.network = object \| request = sent, status 200/);
  const allowedRequest = { url: expectedUrl, credentials: 'omit', redirect: 'manual' };
  assert.deepEqual(requests, [allowedRequest]);

  await assert.rejects(invoke(repro.replace(host, 'ungranted.example')), /host "ungranted\.example" is not covered/);
  assert.deepEqual(requests, [allowedRequest]);

  response = new Response(null, { status: 302, headers: { Location: 'https://ungranted.example/' } });
  await assert.rejects(invoke(repro), /server responded with a redirect/);
  assert.deepEqual(requests, [allowedRequest, allowedRequest]);
});
