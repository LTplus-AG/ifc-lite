/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12217: a federated IFCX composition loads through the canonical
 * `loadFile`, so it registers an id range like any model. Before, it
 * published one model per layer with `idOffset: 0` and never registered, so
 * the next added model also got offset 0 and its ids collided with the
 * composition's: a selection in either resolved to whichever model came first.
 *
 * Real loader, real buildingSMART layers (hello-wall + a fire-rating overlay),
 * a real federated add. Checked at `models.size` 1 and 2.
 */

import '@/test/setup-dom.js';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { resolveEntityRef, useViewerStore } from '@/store';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { useIfcFederation } from './useIfcFederation.js';
import { useIfcLoader } from './useIfcLoader.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const BASE_PATH = resolve(REPO_ROOT, 'tests/models/ifc5/Hello_Wall_hello-wall.ifcx');
const OVERLAY_PATH = resolve(REPO_ROOT, 'tests/models/ifc5/Hello_Wall_hello-wall-add-fire-rating-60.ifcx');
const FIXTURES_AVAILABLE = existsSync(BASE_PATH) && existsSync(OVERLAY_PATH);

const ifcx = (path: string, name: string) => new File([readFileSync(path)], name, { type: 'application/json' });

let hookApi: ReturnType<typeof useIfcFederation> | null = null;
let loaderApi: ReturnType<typeof useIfcLoader> | null = null;
function Probe(): null {
  loaderApi = useIfcLoader();
  hookApi = useIfcFederation(loaderApi.loadFile);
  return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(async () => {
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<Probe />));
  assert.ok(hookApi);
});

afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  container = null;
});

describe('federated IFCX composition id range (#12217)', { skip: !FIXTURES_AVAILABLE && 'tests/models/ifc5 fixtures missing - run `pnpm fixtures`' }, () => {
  it('a two-layer stack is one registered model, and a model added after it gets a disjoint id range', async () => {
    await act(async () => hookApi!.loadFederatedIfcx([ifcx(BASE_PATH, 'hello-wall.ifcx'), ifcx(OVERLAY_PATH, 'fire-rating.ifcx')]));

    let state = useViewerStore.getState();
    assert.equal(state.error, null);
    assert.equal(state.models.size, 1, 'the stack is one model, not one per layer');
    const [composed] = [...state.models.values()];
    assert.equal(state.layerStack.length, 2, 'the Layers panel still lists both layers');
    assert.equal(state.layerStackModelId, composed.id, 'the stack belongs to the composed model');
    assert.equal(composed.sourceFile, undefined, 'the base file alone is not the composition\'s source');
    assert.equal(composed.sourceFingerprint, undefined, 'nor its identity: stacks on one base reassign expressIds');
    assert.equal(composed.idOffset, 0);
    assert.ok(composed.maxExpressId > 0, 'the composition owns a parse range');
    const mesh = composed.geometryResult?.meshes[0];
    assert.ok(mesh, 'the composed stack renders the base layer geometry');

    // models.size 1: a rendered id and a path-map id resolve to the composition.
    assert.deepEqual(resolveEntityRef(mesh.expressId), { modelId: composed.id, expressId: mesh.expressId });
    const [, pathId] = [...(state.layerStackPathToId ?? [])].find(([, id]) => id === mesh.expressId) ?? [];
    assert.equal(pathId, mesh.expressId, 'the Layers panel path map points at the rendered entity');

    const localGlbId = 1;
    const glbId = await hookApi!.addModel(new File([buildTriangleGlb(localGlbId)], 'site.glb', { type: 'model/gltf-binary' }));
    state = useViewerStore.getState();
    assert.ok(glbId, 'the second model registered');
    assert.equal(state.models.size, 2);
    const glb = state.models.get(glbId)!;
    assert.ok(glb.idOffset > composed.maxExpressId,
      `the added model's offset (${glb.idOffset}) must clear the composition's range (0..${composed.maxExpressId})`);

    // models.size 2: each global id resolves to its own model.
    const glbGlobal = glb.geometryResult!.meshes[0].expressId;
    assert.deepEqual(resolveEntityRef(glbGlobal), { modelId: glbId, expressId: localGlbId });
    assert.deepEqual(resolveEntityRef(mesh.expressId), { modelId: composed.id, expressId: mesh.expressId });
    act(() => state.setSelectedEntityIds([mesh.expressId]));
    assert.equal(useViewerStore.getState().resolveGlobalIdFromModels(useViewerStore.getState().selectedEntityId!)?.modelId, composed.id,
      'selecting a composed entity resolves to the composition, not the added model');
  });

  it('an overlay added to a single loaded IFCX recomposes it as one model with no single-file source', async () => {
    const base = ifcx(BASE_PATH, 'hello-wall.ifcx');
    await act(async () => loaderApi!.loadFile(base));
    await act(async () => hookApi!.addIfcxOverlays([ifcx(OVERLAY_PATH, 'fire-rating.ifcx')]));

    const state = useViewerStore.getState();
    assert.equal(state.error, null);
    assert.equal(state.models.size, 1);
    const [composed] = [...state.models.values()];
    assert.deepEqual(state.layerStack.map((layer) => layer.name), ['hello-wall.ifcx', 'fire-rating.ifcx']);
    assert.equal(composed.sourceFile, undefined, 'the base file alone is not the composition\'s source: a reload of it would drop the overlay');
    assert.ok(composed.maxExpressId > 0);
  });
});
