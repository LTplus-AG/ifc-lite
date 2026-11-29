/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The federation run's own rules, with the loaders stubbed: the concurrency
 * bound, and the failed slot's Retry on its model row.
 */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { render, click, cleanup } from '@/test/render.js';
import { useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel } from '@/test/store-fixture.js';
import { applySlotPlacement, loadProcessedFederation } from './processedFederationLoad.js';
import { runProcessedModelLoad } from './processedModelLoad.js';
import { clearFederationSlotFailures, federationSlotFailure, setFederationSlotFailure } from '@/lib/federation-slot-status';
import { FederationSlotRetry } from '@/components/viewer/hierarchy/FederationSlotRetry';

const sha = (c: string) => c.repeat(64);
const slot = (id: string, c: string) => ({ slot: id, label: id, sha256: sha(c), bytes: 1, name: `${id}.ifc`, visible: true });

afterEach(() => { cleanup(); clearFederationSlotFailures(); useViewerStore.getState().clearAllModels(); });

for (const concurrency of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
  it(`a concurrency of ${concurrency} falls back to the default instead of starting no slot (#11813 review)`, async () => {
    const added: string[] = [];
    const outcome = await loadProcessedFederation({ kind: 'federation', id: 'w', slots: [slot('arch', 'a'), slot('struct', 'b'), slot('mep', 'c')] }, {
      concurrency,
      openPrimary: async (request, modelId) => {
        // A primary with geometry and properties, as the loader leaves it.
        useViewerStore.getState().upsertModel({ ...fixtureModel(modelId), loadState: 'complete', geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } }, shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } }, hasLargeCoordinates: false } }, processedModel: { sha256: request.sha256, bytes: 1 } } as FederatedModel);
      },
      addSlot: async (_request, options) => { added.push(options.modelId!); return options.modelId!; },
    });
    assert.deepEqual(outcome, { loaded: ['arch', 'struct', 'mep'], failed: [], skipped: [] });
    assert.deepEqual(added, ['struct', 'mep']);
  });
}

it('a failed slot row offers Retry with its reason, and clicking it retries that slot', () => {
  let retried = 0;
  setFederationSlotFailure('struct', { reason: 'The processing server is busy.', retry: () => { retried++; } });
  const ui = render(<><FederationSlotRetry modelId="struct" name="Structure" /><FederationSlotRetry modelId="mep" name="MEP" /></>);
  const buttons = ui.querySelectorAll('button');
  assert.equal(buttons.length, 1, 'only the failed slot shows Retry');
  assert.equal(buttons[0].getAttribute('aria-label'), 'Retry loading Structure');
  const described = buttons[0].getAttribute('aria-describedby');
  assert.equal(described ? ui.ownerDocument.getElementById(described)?.textContent : null, 'The processing server is busy.', 'the reason is the button description');
  click(buttons[0]);
  assert.equal(retried, 1);
  setFederationSlotFailure('struct', null);
  assert.equal(federationSlotFailure('struct'), undefined);
});

const frame = { originShift: { x: 0, y: 0, z: 0 }, originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, hasLargeCoordinates: false };
const withGeometry = (id: string, extra: Partial<FederatedModel> = {}) => ({ ...fixtureModel(id), loadState: 'complete', geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: frame }, ...extra }) as FederatedModel;

it('a slot the viewer placed by its georeference keeps that placement: its transform is not applied (#11813 review)', () => {
  const warns: unknown[] = [];
  const original = console.warn; console.warn = (...args: unknown[]) => { warns.push(args[0]); };
  try {
    useViewerStore.getState().upsertModel(withGeometry('geo', { federationAlignmentStatus: 'same-crs' }));
    useViewerStore.getState().upsertModel(withGeometry('free'));
    const move = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1];
    assert.equal(applySlotPlacement('geo', move), false);
    assert.equal(applySlotPlacement('free', move), true);
    const placements = useViewerStore.getState().modelPlacement.placements;
    assert.equal(placements.has('geo'), false);
    assert.deepEqual(placements.get('free')?.translation, [5, 0, 0]);
    assert.match(String(warns[0]), /placed by its georeference/);
  } finally { console.warn = original; useViewerStore.setState({ modelPlacement: { ...useViewerStore.getState().modelPlacement, placements: new Map() } }); }
});

it('a federated load that fails late never overwrites a model a newer load registered under the same id (#11813 review)', async () => {
  useViewerStore.getState().upsertModel(withGeometry('struct'));
  const before = useViewerStore.getState().models.get('struct');
  const shown: string[] = [];
  await runProcessedModelLoad({
    federated: { name: 'Structure' }, modelId: 'struct', processedModel: { sha256: sha('b'), bytes: 1 }, isStale: () => false,
    load: async () => { throw new Error('the older attempt failed'); }, complete: async () => {},
    showLoadError: message => { shown.push(message); }, settleLoadUi: () => {},
    upsertModel: model => useViewerStore.getState().upsertModel(model), updateModel: () => {},
  });
  assert.equal(useViewerStore.getState().models.get('struct'), before, 'the registered model is untouched');
  assert.equal(shown.length, 1, 'the failure is still reported');
});

it('a newer federation ends the older run\'s hide watch: the older run never hides the newer, shown primary (#11813 review)', async () => {
  // The older run's primary is slow to create its record (an await before its reset); the newer, shown one is not.
  let createOlder: () => void = () => {};
  const record = (visible: boolean) => ({ ...withGeometry('arch'), visible, loadState: 'streaming-geometry', processedModel: { sha256: sha('a'), bytes: 1 } }) as FederatedModel;
  const older = loadProcessedFederation({ kind: 'federation', id: 'older', slots: [{ ...slot('arch', 'a'), visible: false }] }, {
    openPrimary: () => new Promise<void>(resolve => { createOlder = () => resolve(); }),
    addSlot: async () => null,
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  const newer = loadProcessedFederation({ kind: 'federation', id: 'newer', slots: [slot('arch', 'a')] }, {
    openPrimary: async () => { useViewerStore.getState().clearAllModels(); useViewerStore.getState().upsertModel(record(true)); },
    addSlot: async () => null,
  });
  await newer;
  // Any later store change wakes a watch that is still subscribed.
  useViewerStore.getState().updateModel('arch', { loadError: null });
  assert.equal(useViewerStore.getState().models.get('arch')?.visible, true, 'the newer, shown primary stays shown');
  createOlder();
  await older;
});
