/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the playground's 3D panel says when its model is replaced or closed: the
 * mesh count, the phase and the meshes belong to one load and must not outlive it.
 *
 * The scene is real three.js over an inert WebGL context, because the panel
 * only loads geometry once a scene exists. No frame is ever drawn.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { PlaygroundViewer } from './PlaygroundViewer.js';
import type { ViewerController } from './playground-viewer-types.js';
import { parsePlaygroundModel, type LoadedPlaygroundModel } from './playground-dispatcher.js';
import { resetThreeWebglSupportForTests } from './three-webgl-support.js';

/** Answers every call three.js makes while it builds a renderer, and draws nothing. */
function inertWebgl(): object {
  const answers: Record<string, unknown> = {
    getParameter: (name: string) => {
      if (name === 'VERSION') return 'WebGL 2.0';
      if (name === 'VIEWPORT' || name === 'SCISSOR_BOX') return new Int32Array(4);
      return 16;
    },
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    getContextAttributes: () => ({}),
    getSupportedExtensions: () => [],
    getExtension: () => null,
  };
  return new Proxy(answers, {
    // Constants are their own names; every other member is a call returning a handle.
    get: (target, key) => {
      if (typeof key !== 'string') return undefined;
      return target[key] ?? (/^[A-Z0-9_]+$/.test(key) ? key : () => ({}));
    },
  });
}

async function wallModel(name: string): Promise<LoadedPlaygroundModel> {
  const bytes = new TextEncoder().encode([
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
    "#1=IFCWALL('0PlaygroundResetWall01',$,'Wall',$,$,$,$,$,.STANDARD.);", 'ENDSEC;',
    'END-ISO-10303-21;', '',
  ].join('\n'));
  return parsePlaygroundModel(bytes.buffer as ArrayBuffer, name);
}

const triangle = {
  expressId: 1,
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
  color: [0.5, 0.5, 0.5, 1],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetThreeWebglSupportForTests();
  mock.method(HTMLCanvasElement.prototype, 'getContext', inertWebgl);
  mock.method(globalThis, 'requestAnimationFrame', () => 0);
  mock.method(GeometryProcessor.prototype, 'init', async () => undefined);
  mock.method(GeometryProcessor.prototype, 'dispose', () => undefined);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  mock.restoreAll();
});

it('goes back to its empty state when the model is closed', async () => {
  mock.method(GeometryProcessor.prototype, 'process', async () => ({ meshes: [triangle] }));
  const viewer = createRef<ViewerController>();
  const model = await wallModel('a.ifc');
  await act(async () => { root.render(<PlaygroundViewer model={model} ref={viewer} />); });
  assert.equal(viewer.current?.status().meshCount, 1, 'the first model is on screen');
  assert.deepEqual(viewer.current?.show({}), { count: 1 }, 'and in the scene');

  await act(async () => { root.render(<PlaygroundViewer model={null} ref={viewer} />); });
  assert.equal(viewer.current?.status().meshCount, 0);
  assert.deepEqual(viewer.current?.show({}), { count: 0 }, 'nothing of the closed model is left in the scene');
  assert.match(container.textContent ?? '', /load a model first/i);
});

it('drops the old mesh count as soon as another model starts loading', async () => {
  let finish: (result: unknown) => void = () => undefined;
  const results = [
    Promise.resolve({ meshes: [triangle] }),
    new Promise((resolve) => { finish = resolve; }),
  ];
  mock.method(GeometryProcessor.prototype, 'process', () => results.shift());
  const viewer = createRef<ViewerController>();
  const [first, second] = [await wallModel('a.ifc'), await wallModel('b.ifc')];
  await act(async () => { root.render(<PlaygroundViewer model={first} ref={viewer} />); });
  assert.equal(viewer.current?.status().meshCount, 1);

  await act(async () => { root.render(<PlaygroundViewer model={second} ref={viewer} />); });
  assert.equal(viewer.current?.status().meshCount, 0, 'the old count does not describe the new model');
  assert.deepEqual(viewer.current?.show({}), { count: 0 }, 'the old model does not stay up while the new one loads');
  assert.doesNotMatch(container.textContent ?? '', /load a model first/i, 'a load in progress is not an empty panel');

  await act(async () => { finish({ meshes: [triangle, triangle] }); });
  assert.equal(viewer.current?.status().meshCount, 2);
});
