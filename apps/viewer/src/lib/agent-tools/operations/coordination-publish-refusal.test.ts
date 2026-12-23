/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14632: `layers.publishLocalDraft` tells an agent why it cannot publish now, instead of reporting a viewer fault. */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { ToolErrorCode } from '@ifc-lite/mcp/browser';
import { useViewerStore, type FederatedModel } from '@/store';
import { getBrowserLayerStore } from '@/lib/layers/browser-store';
import { attachCoordinationComposition } from '@/services/coordination-loader';
import { viewerHost } from '@/test/agent-tools-fixture';
import { dispatchMainViewerTool } from '../main-viewer-dispatch';

const before = useViewerStore.getState();
let detach = () => {};
afterEach(() => { detach(); useViewerStore.setState(before, true); });

const model = (id: string) => [id, { id, name: `${id}.ifcx`, loadedAt: 1, visible: true, collapsed: false } as unknown as FederatedModel] as const;

for (const [why, patch, text] of [
  ['another model is open', { models: new Map([model('a'), model('b')]) }, /would close the other open models/],
  ['a model is still loading', { models: new Map([model('a')]), loading: true }, /still loading/],
] as const) {
  it(`refuses while ${why}, says so, and writes no layer`, async () => {
    let composed = 0;
    const load = async () => { composed += 1; return 'loaded' as const; };
    detach = attachCoordinationComposition({ addIfcxOverlays: load, loadFederatedIfcx: load });
    useViewerStore.setState({ ...patch, layerStack: [{ id: 'base' } as never] });
    const layers = (await getBrowserLayerStore()).listLayers();
    const result = await dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute', {
      operation_id: 'layers.publishLocalDraft',
      input: { mode: 'viewer', intent: 'intent', author: 'author', expected_mutation_version: useViewerStore.getState().mutationVersion, expected_layer_ids: ['base'] },
    }, { canEdit: () => true });
    assert.equal(result.errorCode, ToolErrorCode.UNSUPPORTED_OPERATION, result.text);
    assert.match(result.text, text);
    assert.equal(composed, 0);
    assert.deepEqual((await getBrowserLayerStore()).listLayers(), layers);
  });
}
