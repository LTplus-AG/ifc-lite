/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A refused or broken file opened as the primary model leaves no model behind.
 * The load registers a placeholder row before it knows the file is loadable; a
 * failure used to leave that row in `error`, shown as an "IFC Model" with 0
 * entities. The refusal itself still reaches the error card. Found while testing
 * the glTF splat importer (#12083); the row predates it.
 * Driven through the real mounted `useIfcLoader().loadFile`.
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
  // The point-cloud path fails (this renderer has no point-cloud backend) after the placeholder exists.
  ['an ordinary PLY the point-cloud path fails on', () => new File(['ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0\n'], 'broken.ply'), /broken\.ply/],
  // Refused before the placeholder exists; pins that it stays that way.
  ['a .ifc that is not STEP', () => new File(['this is not an IFC file'], 'broken.ifc'), /invalid or is not in the expected format/],
];

for (const [label, file, reason] of refused) it(`${label} leaves no model and still shows the refusal`, async () => {
  await act(async () => loader!.loadFile(file(), { kind: 'primary', modelId: 'refused' }));
  const state = useViewerStore.getState();
  assert.match(state.error ?? '', reason, 'the refusal reaches the error card');
  assert.equal(state.models.size, 0, `no model row survives the refusal (${[...state.models.values()].map(m => `${m.name}: ${m.loadState} ${m.loadError ?? ''}`).join(', ')})`);
  assert.equal(state.loading, false);
});
