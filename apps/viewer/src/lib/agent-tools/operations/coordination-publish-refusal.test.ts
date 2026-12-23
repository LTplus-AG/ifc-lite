/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14632: `layers.publishLocalDraft` tells an agent why it cannot publish now, instead of reporting a viewer fault.
 *  #14706: also when the layer is already written, where it says so. */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { ToolErrorCode } from '@ifc-lite/mcp/browser';
import { useViewerStore, type FederatedModel } from '@/store';
import { getBrowserLayerStore } from '@/lib/layers/browser-store';
import { CompositionBusy } from '@/hooks/ingest/federatedIfcxActions';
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

const edit = { id: 'edit', type: 'UPDATE_PROPERTY', timestamp: 1, modelId: 'a', entityId: 7, psetName: 'Pset_FireSafety', propName: 'FireRating', newValue: 'REI90' };
for (const [what, failure, code, text] of [
  ['a load that is refused', new CompositionBusy('Another load in progress'), ToolErrorCode.UNSUPPORTED_OPERATION, /but not loaded, .* already in that layer; publishing them again adds a second layer/],
  ['a load that breaks', new Error('broken'), ToolErrorCode.INTERNAL_ERROR, /^broken$/],
] as const) {
  it(`reports ${what} after the layer is stored`, async () => {
    const load = async () => { throw failure; };
    detach = attachCoordinationComposition({ addIfcxOverlays: load, loadFederatedIfcx: load });
    const file = { header: { id: 'base', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 't', timestamp: '' }, imports: [], schemas: {}, data: [] };
    const ifcDataStore = { schemaVersion: 'IFC5' } as never;
    useViewerStore.setState({
      ifcDataStore, models: new Map([['a', { ...model('a')[1], ifcDataStore }]]), layerStackModelId: 'a', layerStackPathToId: new Map([['wall', 7]]),
      layerStack: [{ id: 'base', file } as never], undoStacks: new Map([['a', [edit as never]]]),
    });
    const layers = (await getBrowserLayerStore()).listLayers().length;
    const result = await dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute', {
      operation_id: 'layers.publishLocalDraft',
      input: { mode: 'viewer', intent: what, author: 'author', expected_mutation_version: useViewerStore.getState().mutationVersion, expected_layer_ids: ['base'] },
    }, { canEdit: () => true });
    assert.equal(result.errorCode, code, result.text);
    assert.match(result.text, text);
    assert.equal((await getBrowserLayerStore()).listLayers().length, layers + 1, 'the layer is stored');
    assert.equal(useViewerStore.getState().undoStacks.get('a')?.length, 1, 'the edit is still pending');
  });
}
