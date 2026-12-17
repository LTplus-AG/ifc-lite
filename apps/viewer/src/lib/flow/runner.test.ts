/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `FlowSecretUnavailableError` is the viewer's pre-flight guard for
 * #5167 phase 3.5: the browser's `HostFeatures.secrets` is always empty
 * (`BROWSER_FEATURES`), so a graph referencing `{{secret:NAME}}` must be
 * refused BEFORE `runFlow` starts, not mid-run once some other node has
 * already written to the model.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { fixtureModel } from '@/test/store-fixture';
import { openFlowSample } from '@/test/flow-sample-fixture';
import { useViewerStore } from '@/store';
import { NativeFlowRunner } from './native-runner.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { BimContext } from '@ifc-lite/sdk';
import type { FlowDocument, MemoCache } from '@ifc-lite/flow';
import { FlowSecretUnavailableError, runFlowInViewer } from './runner.js';

function doc(overrides: Partial<FlowDocument>): FlowDocument {
  return { flowVersion: 1, id: 'g', name: 'g', capabilities: [], inputs: [], outputs: [], nodes: [], edges: [], ...overrides };
}

const fakeCache = { invalidate: () => {} } as unknown as MemoCache;

describe('runFlowInViewer — secrets are never available in the browser', () => {
  it('refuses a graph referencing {{secret:NAME}} before running any node', async () => {
    const d = doc({
      capabilities: ['secret.read:API_TOKEN'],
      nodes: [{ id: 'req', type: 'http.request', params: { url: 'https://x/?t={{secret:API_TOKEN}}' } }],
    });
    await assert.rejects(
      () => runFlowInViewer({ doc: d, bim: {} as BimContext, pin: 'p', cache: fakeCache }),
      (err: unknown) => {
        assert.ok(err instanceof FlowSecretUnavailableError);
        assert.deepEqual(err.names, ['API_TOKEN']);
        return true;
      },
    );
  });

  it('de-duplicates a secret referenced by more than one node/param', async () => {
    const d = doc({
      capabilities: ['secret.read:API_TOKEN'],
      nodes: [
        { id: 'a', type: 'http.request', params: { url: 'https://x/?t={{secret:API_TOKEN}}' } },
        { id: 'b', type: 'http.request', params: { body: '{{secret:API_TOKEN}}' } },
      ],
    });
    await assert.rejects(
      () => runFlowInViewer({ doc: d, bim: {} as BimContext, pin: 'p', cache: fakeCache }),
      (err: unknown) => {
        assert.ok(err instanceof FlowSecretUnavailableError);
        assert.deepEqual(err.names, ['API_TOKEN']);
        return true;
      },
    );
  });
});

describe('viewer Flow network approval (#13715)', () => {
  const request = doc({
    capabilities: ['network.fetch:API.3DBAG.NL'],
    nodes: [{ id: 'fetch', type: 'http.request', params: { url: 'https://api.3dbag.nl/data' } }],
  });

  it('refuses self-declared access before opening a mutation batch', async () => {
    await assert.rejects(runFlowInViewer({ doc: request, bim: {} as BimContext, pin: 'p', cache: fakeCache }),
      /Flow capability denied/);
  });

  it('leaves the AI service independent of fetch approval and honors cancellation', async () => {
    const controller = new AbortController();
    const { approveFlowHosts } = await import('./runner.js');
    const ai = doc({ capabilities: ['model.read', 'network.ai'] });
    assert.deepEqual(await approveFlowHosts(ai, controller.signal, async () => assert.fail('unexpected prompt')), []);
    await assert.rejects(approveFlowHosts(request, controller.signal, async () => {
      controller.abort();
      return true;
    }), { name: 'AbortError' });
  });

  it('stops a panel run if the active model changes during host approval', async t => {
    const model = await openFlowSample();
    const { models, activeModelId } = useViewerStore.getState();
    t.after(() => useViewerStore.setState({ models, activeModelId }));
    useViewerStore.setState({ flowDoc: request, models: new Map(models).set('other', fixtureModel('other')) });
    const http = t.mock.method(globalThis, 'fetch', async () => new Response('unexpected'));
    const runner = new NativeFlowRunner(model.bim, async () => assert.fail('no additional models'), async () => {
      useViewerStore.setState({ activeModelId: 'other' });
      return true;
    });
    const outcome = await runner.run();
    assert.equal(outcome.state, 'failed');
    assert.match(outcome.error ?? '', /default model changed during network approval/);
    assert.equal(http.mock.callCount(), 0);
  });

  it('requires a fresh exact host approval on every run and never prompts for wildcards', async t => {
    const model = await openFlowSample();
    const addModel = async () => assert.fail('no additional models');
    useViewerStore.setState({ flowDoc: request });
    const sent: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: URL | string) => {
      sent.push(String(url));
      return new Response('ok');
    });
    const unattended = await new NativeFlowRunner(model.bim, addModel).run();
    assert.equal(unattended.state, 'failed');
    assert.deepEqual(sent, []);
    const prompts: string[] = [];
    const runner = new NativeFlowRunner(model.bim, addModel, async host => {
      prompts.push(host);
      return prompts.length === 1;
    });
    const approved = await runner.run();
    assert.equal(approved.state, 'completed', approved.error ?? 'expected approved run');
    assert.deepEqual(sent, ['https://api.3dbag.nl/data']);
    assert.equal((await runner.run()).state, 'failed');
    assert.deepEqual(prompts, ['api.3dbag.nl', 'api.3dbag.nl']);
    for (const capability of ['network.fetch:*', 'network.fetch:api.*', 'network.fetch:api*', 'network.fetch']) {
      useViewerStore.setState({ flowDoc: { ...request, capabilities: [capability] } });
      assert.equal((await runner.run()).state, 'failed');
    }
    assert.equal(prompts.length, 2);
    assert.equal(sent.length, 1);
  });
});
