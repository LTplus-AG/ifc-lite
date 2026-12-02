/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A primary Gaussian capture the loader refuses leaves the open model alone.
 * The loader used to reset the viewer before Gaussian admission ran, so a
 * refused capture closed whatever was open and left an empty viewer behind the
 * error card. Found with the refused-import phantom-row fix (#12207).
 * Both loads run through the real mounted `useIfcLoader().loadFile`.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { gaussianPly, gaussianTestRenderer, installInThreadGaussianWorker, setGaussianBuild } from '@/test/gaussian-loader-harness';
import { gltfSplatGlb, splatRows } from '@/test/gltf-splat-fixture';
import { GAUSSIAN_LAUNCH_LIMITS } from './ingest/gaussianLaunchLimits.js';
import { reserveSceneSplats } from './ingest/gaussianSceneBudget.js';
import { useIfcLoader } from './useIfcLoader.js';
import { setGlobalRendererRef } from './useBCF.js';

let loader: ReturnType<typeof useIfcLoader> | null = null;
let root: Root | null = null;
let host: HTMLDivElement | null = null;
let worker: ReturnType<typeof installInThreadGaussianWorker>;
let restoreBuild: () => void = () => {};

function Probe() { loader = useIfcLoader(); return null; }

beforeEach(async () => {
  restoreBuild = setGaussianBuild(undefined);
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  modelIndices(new Map());
  setGlobalRendererRef({ current: gaussianTestRenderer().renderer as Renderer });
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

const gaussianHeader = (count: number) => 'ply\nformat binary_little_endian 1.0\n'
  + `element vertex ${count}\n`
  + ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'].map(n => `property float ${n}\n`).join('')
  + 'end_header\n';

const refused: Array<[string, () => File, RegExp]> = [
  ['a glTF splat with SPZ compression', () => new File([gltfSplatGlb(splatRows(4, 1), {
    mutate: json => { json.meshes[0].primitives[0].extensions.KHR_gaussian_splatting.extensions = { KHR_gaussian_splatting_compression_spz: {} }; },
  }) as BlobPart], 'compressed.glb'), /SPZ/],
  // Declares 4 splats, carries the bytes of one.
  ['a truncated Gaussian PLY', () => new File([gaussianHeader(4), new Uint8Array(56)], 'truncated.ply'), /Truncated Gaussian PLY/],
  // Another load holds the whole scene budget, so this valid capture is refused on it.
  ['a capture over the scene budget', () => gaussianPly('over.ply', [[0, 0, 0]]), /would bring the scene to .* over the .* limit/],
];

for (const [label, file, reason] of refused) it(`${label} refused as the primary keeps the open model`, async () => {
  await act(async () => loader!.loadFile(gaussianPly('open.ply', [[0, 0, 0], [1, 1, 1]]), { kind: 'primary', modelId: 'open' }));
  const before = useViewerStore.getState();
  const open = before.models.get('open');
  assert.equal(open?.loadState, 'complete', 'the first model loaded');
  const { geometryResult, ifcDataStore } = before;

  const hold = label.includes('budget') ? reserveSceneSplats(GAUSSIAN_LAUNCH_LIMITS.maxSceneSplats, new Map()) : null;
  try {
    await act(async () => loader!.loadFile(file(), { kind: 'primary', modelId: 'refused' }));
  } finally {
    if (hold?.ok) hold.release();
  }
  const state = useViewerStore.getState();
  assert.match(state.error ?? '', reason, 'the refusal reaches the error card');
  assert.deepEqual([...state.models.keys()], ['open'], 'the open model is still the only model');
  assert.equal(state.models.get('open'), open, 'its record is untouched');
  assert.equal(state.activeModelId, 'open');
  assert.equal(state.geometryResult, geometryResult, 'its geometry is still the displayed geometry');
  assert.equal(state.ifcDataStore, ifcDataStore);
  assert.equal(state.loading, false);
});

// #12218 review: a primary that reuses the open model's id and fails before the reset (here the
// admission probe's read) must not mark that still-open model as errored.
it('a failure before the reset leaves an open model with the same id loaded, not errored', async () => {
  await act(async () => loader!.loadFile(gaussianPly('open.ply', [[0, 0, 0], [1, 1, 1]]), { kind: 'primary', modelId: 'open' }));
  const open = useViewerStore.getState().models.get('open');
  const file = new File([gltfSplatGlb(splatRows(4, 1)) as BlobPart], 'unreadable.glb');
  const slice = file.slice.bind(file);
  let refusedReads = 0;
  file.slice = ((start?: number, end?: number) => start === 20 // the admission probe's JSON chunk read
    ? { arrayBuffer: () => { refusedReads++; return Promise.reject(new Error('the file could not be read')); } } as Blob
    : slice(start, end)) as typeof file.slice;
  await act(async () => loader!.loadFile(file, { kind: 'primary', modelId: 'open' }));
  assert.equal(refusedReads, 1, 'the load failed at the admission probe, before the reset');
  const state = useViewerStore.getState();
  assert.match(state.error ?? '', /./, 'the failure reaches the error card');
  assert.equal(state.models.get('open'), open, 'the open model is untouched');
  assert.equal(state.models.get('open')?.loadState, 'complete');
});
