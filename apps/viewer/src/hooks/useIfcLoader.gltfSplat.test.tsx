/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * KHR_gaussian_splatting GLBs through the real mounted `useIfcLoader().loadFile`
 * (harness: `test/gaussian-loader-harness.ts`): admission ahead of the generic GLB
 * branch, the worker stream, the real renderer layer, node transform as placement.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { gaussianTestRenderer, installInThreadGaussianWorker, setGaussianBuild } from '@/test/gaussian-loader-harness';
import { gltfSplatGlb, splatRows } from '@/test/gltf-splat-fixture';
import { useIfcLoader } from './useIfcLoader.js';
import { setGlobalRendererRef } from './useBCF.js';

let loader: ReturnType<typeof useIfcLoader> | null = null;
let root: Root | null = null;
let host: HTMLDivElement | null = null;
let worker: ReturnType<typeof installInThreadGaussianWorker>;
let gpu: ReturnType<typeof gaussianTestRenderer>;
let restoreBuild: () => void = () => {};

function Probe() { loader = useIfcLoader(); return null; }
const load = (file: File, modelId: string) => act(async () => { await loader!.loadFile(file, { kind: 'federated', modelId }); });
const error = () => String(useViewerStore.getState().error);
const glbFile = (node?: Record<string, unknown>) => new File([gltfSplatGlb(splatRows(4, 1), { node }) as BlobPart], 'capture.glb');

beforeEach(async () => {
  restoreBuild = setGaussianBuild(undefined);
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  modelIndices(new Map());
  gpu = gaussianTestRenderer();
  setGlobalRendererRef({ current: gpu.renderer as Renderer });
  worker = installInThreadGaussianWorker();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<Probe />); });
});

afterEach(async () => {
  restoreBuild();
  worker.restore();
  setGlobalRendererRef({ current: null });
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  host?.remove();
  host = null;
  useViewerStore.getState().clearAllModels();
  modelIndices(new Map());
});

it('opens a KHR_gaussian_splatting GLB as a Y-up capture placed by its node transform', async () => {
  const node = { translation: [1, 2, 3], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [2, 2, 2] };
  await load(glbFile(node), 'splats');
  const capture = useViewerStore.getState().models.get('splats')?.gaussianSplat;
  assert.ok(capture, error());
  assert.equal(capture.format, 'gltf-splat');
  assert.equal(capture.count, 4);
  assert.equal(capture.shDegree, 1);
  assert.equal(capture.upAxis, 'y');
  assert.ok(capture.sourceTransform);
  [0, 0, -2, 0, 0, 2, 0, 0, 2, 0, 0, 0, 1, 2, 3, 1].forEach((v, i) => assert.ok(Math.abs(capture.sourceTransform![i] - v) < 1e-12));
  assert.equal(gpu.renderer.gaussianSplats.getStats().assets, 1);
  // The renderer placed the rows by the node's rotation and scale: compare a centre difference.
  const placed = gpu.backend.sources.at(-1)!.positions;
  const rows = splatRows(4, 1).positions;
  const local = [0, 1, 2].map(axis => rows[1][axis] - rows[0][axis]);
  const expected = [2 * local[2], 2 * local[1], -2 * local[0]];
  const actual = [0, 1, 2].map(axis => placed[3 + axis] - placed[axis]);
  expected.forEach((v, axis) => assert.ok(Math.abs(actual[axis] - v) < 1e-5, `axis ${axis}: ${actual[axis]} vs ${v}`));
});

it('refuses a node transform the renderer cannot place, before decoding', async () => {
  await load(glbFile({ scale: [1, 2, 1] }), 'sheared');
  assert.match(error(), /shear or non-uniform scale/);
  assert.equal(worker.stats.created, 0);
  assert.equal(useViewerStore.getState().models.has('sheared'), false);
});

it('the kill switch refuses a splat GLB like any capture', async () => {
  restoreBuild();
  restoreBuild = setGaussianBuild('disabled');
  await load(glbFile(), 'disabled');
  assert.equal(worker.stats.created, 0);
  assert.equal(useViewerStore.getState().models.has('disabled'), false);
  assert.equal(gpu.renderer.gaussianSplats.getStats().assets, 0);
});
