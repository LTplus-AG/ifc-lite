/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14899: the embedded viewer answers a host's load that produced no model with an error, never with counts.
 *
 * The real embedded viewer, bridge and loader. Only the network is replaced: the engine file answers 404, and the
 * site says which version is live. It has a file of its own because an engine, once started, stays started.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { EMBED_SOURCE, PROTOCOL_VERSION } from '@ifc-lite/embed-protocol';
import { resolve } from '@/i18n/registry';
import { __resetStaleDeploymentForTests } from '@/lib/stale-deployment';
import { useViewerStore } from '@/store';
import { cleanup, render, settle, waitFor } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { loadPrimaryModel } from '../../../viewer-embed/src/bridge/loadModel.js';
import { EmbedViewer } from '../../../viewer-embed/src/components/EmbedViewer.js';

// The embed is outside this app's tsconfig, so tsx compiles its JSX to React.createElement.
Object.assign(globalThis, { React });

const HOST = 'https://host.example';
const MODEL = 'https://host.example/house.ifc';
const STEP = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCWALL('0000000000000000000001',$,$,$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;";
const MISSING = resolve('viewerShell.missingFile.message');

interface Reply { type: string; responseId?: string; data?: unknown; error?: { code: string; message: string } }

const initial = useViewerStore.getState();
const realFetch = globalThis.fetch;
const realParent = Object.getOwnPropertyDescriptor(window, 'parent');
let posted: Reply[] = [];
const host = { postMessage: (message: Reply) => { posted.push(message); } };
const page = (entry: string) => `<!doctype html><html><head><meta name="ifclite-viewer" content="app"><script type="module" src="${entry}"></script></head></html>`;

beforeEach(() => {
  posted = [];
  Object.defineProperty(window, 'parent', { configurable: true, value: host });
  const entry = document.createElement('script');
  entry.setAttribute('type', 'module');
  entry.setAttribute('src', '/assets/main-aaaa.js');
  document.head.append(entry);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === MODEL) return new Response(STEP);
    if (url.includes('.wasm')) return new Response('', { status: 404, statusText: 'Not Found' });
    return new Response(page('/assets/main-bbbb.js')); // a newer version is live
  }) as typeof fetch;
});
afterEach(async () => {
  await settle();
  cleanup();
  document.head.querySelector('script[src="/assets/main-aaaa.js"]')?.remove();
  globalThis.fetch = realFetch;
  if (realParent) Object.defineProperty(window, 'parent', realParent);
  else Reflect.deleteProperty(window, 'parent');
  __resetStaleDeploymentForTests();
  useViewerStore.setState(initial, true);
});

/** Post a command as the host page does and wait for its answer. */
async function ask(type: string, data: unknown): Promise<Reply> {
  const requestId = `${type}-1`;
  window.dispatchEvent(Object.assign(new Event('message'), {
    data: { source: EMBED_SOURCE, version: PROTOCOL_VERSION, type, requestId, data }, origin: HOST, source: host,
  }));
  await waitFor(() => posted.some((message) => message.responseId === requestId), `${type} is answered`);
  return posted.find((message) => message.responseId === requestId)!;
}

const COMMANDS = {
  LOAD_MODEL: () => ask('LOAD_MODEL', { url: MODEL }),
  LOAD_MODEL_BUFFER: () => ask('LOAD_MODEL_BUFFER', new TextEncoder().encode(STEP).buffer),
  ADD_MODEL: () => ask('ADD_MODEL', { url: MODEL }),
};

for (const [command, run] of Object.entries(COMMANDS)) {
  describe(`#14899 ${command} while an engine file is missing`, () => {
    for (const site of ['a newer version is live', 'the browser is offline'] as const) {
      it(`${site}: the host gets the error, and the viewer shows it`, async (t) => {
        if (site === 'the browser is offline') t.mock.getter(window.navigator, 'onLine', () => false);
        const ui = render(<EmbedViewer />);
        const reply = await run();
        assert.equal(reply.data, undefined, 'no counts');
        assert.deepEqual(reply.error, { code: 'COMMAND_FAILED', message: MISSING });
        await settle();
        assert.ok(ui.textContent?.includes(MISSING));
      });
    }
  });
}

it('#14899 a failed load does not answer with the counts of the model that was open before', async () => {
  render(<EmbedViewer />);
  useViewerStore.setState(fixtureModels(fixtureModel('open')));
  const reply = await COMMANDS.LOAD_MODEL_BUFFER();
  assert.equal(reply.data, undefined);
  assert.equal(reply.error?.message, MISSING);
});

it('#14899 a model whose geometry is there but whose data failed is refused with the reason the loader kept on it', async () => {
  const reason = 'The model data could not be read: out of memory';
  // The end of such a load, as finalizeStreamedModel leaves it: nothing is reported, the model has the reason.
  const load = loadPrimaryModel(async (_file, target) => {
    assert.ok(target?.kind === 'primary' && target.modelId);
    useViewerStore.setState(fixtureModels({ ...fixtureModel(target.modelId), loadState: 'error', loadError: reason }));
  }, new File([STEP], 'house.ifc'));
  await assert.rejects(load, { message: reason });
});

it('#14899 a load that was stopped after its row was made does not answer with the counts of an empty model', async () => {
  // As after a refused memory prompt: the load ends without a report and its row still says it is streaming.
  const load = loadPrimaryModel(async (_file, target) => {
    assert.ok(target?.kind === 'primary' && target.modelId);
    useViewerStore.setState(fixtureModels({ ...fixtureModel(target.modelId), loadState: 'streaming-geometry' }));
  }, new File([STEP], 'house.ifc'));
  await assert.rejects(load, /"house\.ifc" was not loaded: the load ended before the model was complete/);
});
