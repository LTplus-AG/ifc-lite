/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A viewpoint captured in the viewer must be writable as BCF 3.0 (#3612).
 *
 * `@ifc-lite/bcf`'s writer refuses to invent a `Camera/AspectRatio`, which
 * v3_0/visinfo.xsd makes a required element. `writeBCF` throws on the first
 * camera that lacks one, and it throws for the WHOLE archive — so a project
 * exported with a single viewer-captured viewpoint produced no file at all,
 * only the panel's "Failed to export BCF file" error.
 *
 * The path is not hypothetical and needs no 3.0-specific UI: `readBCF` sets
 * `project.version` from the imported `bcf.version`, so importing another
 * tool's 3.0 archive and adding a topic lands here.
 *
 * This test asserts the app-side half — `getCameraState` reads the live
 * viewport ratio off the renderer — by driving the real `createViewpointFromState`
 * and then actually writing the archive. Asserting only that the field is set
 * would pass against a camera the writer still rejects.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Renderer } from '@ifc-lite/renderer';
import type { IfcDataStore } from '@ifc-lite/parser';
import { writeBCF } from '@ifc-lite/bcf';
import type { BCFProject, BCFViewpoint } from '@ifc-lite/bcf';
import { useViewerStore } from '@/store';
import { useBCF } from './useBCF.js';
import { registerViewportCapture } from '@/lib/viewport-capture';

/** 1600x900 viewport. A square one would not distinguish w/h from h/w. */
const ASPECT = 16 / 9;
/** What the viewport is resized to mid-capture in the ordering test. */
const RESIZED_ASPECT = 4 / 3;
const INITIAL_HIDDEN = 41;
const LATER_HIDDEN = 42;
const dataStore = {
  entities: {
    getGlobalId: (expressId: number) => expressId === INITIAL_HIDDEN
      ? 'INITIAL-HIDDEN-GUID'
      : expressId === LATER_HIDDEN ? 'LATER-HIDDEN-GUID' : undefined,
    getExpressIdByGlobalId: () => undefined,
  },
} as unknown as IfcDataStore;

/**
 * The live ratio, so a test can resize the viewport the way the render loop
 * does (`Renderer.resize` -> `camera.setAspect`) and watch what the capture
 * path reads. Reset in `beforeEach`.
 */
let liveAspect = ASPECT;
let renderedAspect = ASPECT;
let unregisterCapture: (() => void) | undefined;
/** Runs while `captureSnapshot` awaits the GPU, i.e. between the two reads. */
let duringGpuWait: (() => void) | null = null;

const renderer = {
  renderWithResult: () => { renderedAspect = liveAspect; return true; },
  pendingFrameTables: () => null,
  requestRender: () => {},
  getCamera: () => ({
    getPosition: () => ({ x: 10, y: 5, z: 20 }),
    getTarget: () => ({ x: 1, y: 2, z: 3 }),
    getUp: () => ({ x: 0, y: 1, z: 0 }),
    getFOV: () => Math.PI / 4,
    getProjectionMode: () => 'perspective',
    getOrthoSize: () => 10,
    getAspect: () => liveAspect,
    getDistance: () => 10,
  }),
  getGPUDevice: () => ({
    queue: {
      onSubmittedWorkDone: async () => {
        duringGpuWait?.();
      },
    },
  }),
} as unknown as Renderer;

let api: ReturnType<typeof useBCF> | null = null;
let root: Root | null = null;

function Probe(): null {
  api = useBCF({ rendererRef: { current: renderer } });
  return null;
}

/** Wrap one viewpoint in the smallest BCF 3.0 project `writeBCF` accepts. */
function projectAround(viewpoint: BCFViewpoint): BCFProject {
  return {
    version: '3.0',
    projectId: '99999999-9999-4999-8999-999999999999',
    name: 'Imported from another tool',
    topics: new Map([
      [
        '11111111-1111-4111-8111-111111111111',
        {
          guid: '11111111-1111-4111-8111-111111111111',
          title: 'Captured in the viewer',
          topicType: 'Issue',
          topicStatus: 'Open',
          creationDate: '2026-01-02T03:04:05Z',
          creationAuthor: 'author@example.invalid',
          comments: [],
          viewpoints: [viewpoint],
        },
      ],
    ]),
  };
}

/** Drive the real capture path and insist it produced something. */
async function captureViewpoint(): Promise<BCFViewpoint> {
  const captured: (BCFViewpoint | null)[] = [];
  await act(async () => {
    captured.push(await api!.createViewpointFromState({ includeSnapshot: false }));
  });
  const viewpoint = captured[0];
  assert.ok(viewpoint, 'a viewpoint must be produced');
  return viewpoint;
}

beforeEach(async () => {
  liveAspect = ASPECT;
  duringGpuWait = null;
  useViewerStore.setState({
    models: new Map(),
    ifcDataStore: dataStore,
    isolatedEntities: null,
    ghostExceptEntities: null,
    hiddenEntities: new Set(),
  });
  const container = globalThis.document.createElement('div');
  globalThis.document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<Probe />);
  });
  assert.ok(api, 'the probe must be mounted');
});

afterEach(async () => {
  unregisterCapture?.(); unregisterCapture = undefined;
  const current = root;
  root = null;
  api = null;
  if (current) await act(async () => current.unmount());
});

describe('useBCF — captured viewpoints carry the viewport aspect ratio', () => {
  it('records the live viewport ratio on the camera', async () => {
    const viewpoint = await captureViewpoint();
    assert.equal(
      viewpoint.perspectiveCamera?.aspectRatio,
      ASPECT,
      'BUG: the captured camera has no AspectRatio, so BCF 3.0 cannot be written',
    );
  });

  it('exports as BCF 3.0 instead of throwing away the whole archive', async () => {
    const blob = await writeBCF(projectAround(await captureViewpoint()));
    assert.ok(blob.size > 0, 'the export must produce an archive');
  });

  // #6709: a newer live camera action must not become metadata for the owned image.
  it('pairs the snapshot with its rendered camera when live aspect changes during GPU completion', async () => {
    const canvas = {
      toDataURL: () => `data:image/png;base64,${Buffer.from(String(renderedAspect)).toString('base64')}`,
    } as unknown as HTMLCanvasElement;
    api!.setCanvasRef({ current: canvas });
    unregisterCapture = registerViewportCapture(renderer, canvas, () => ({}));
    duringGpuWait = () => {
      liveAspect = RESIZED_ASPECT;
    };

    const captured: (BCFViewpoint | null)[] = [];
    await act(async () => {
      captured.push(await api!.createViewpointFromState({ includeSnapshot: true }));
    });
    const viewpoint = captured[0];
    assert.ok(viewpoint, 'a viewpoint must be produced');

    const snapshot = viewpoint.snapshot;
    assert.ok(snapshot, 'the viewpoint must carry the snapshot it was asked for');
    assert.equal(
      Buffer.from(snapshot.split(',')[1] ?? snapshot, 'base64').toString(),
      String(ASPECT),
      'the readback describes the owned render, not the later live camera',
    );
    assert.equal(
      viewpoint.perspectiveCamera?.aspectRatio,
      ASPECT,
      'camera metadata must describe the rendered frame even after asynchronous input',
    );
  });

  it('captures visibility before the async snapshot wait (#5011 review)', async () => {
    useViewerStore.setState({ hiddenEntities: new Set([INITIAL_HIDDEN]) });
    const canvas = { toDataURL: () => 'data:image/png;base64,c25hcHNob3Q=' } as unknown as HTMLCanvasElement;
    act(() => api!.setCanvasRef({ current: canvas }));
    unregisterCapture = registerViewportCapture(renderer, canvas, () => ({}));
    duringGpuWait = () => {
      useViewerStore.setState({ hiddenEntities: new Set([LATER_HIDDEN]) });
    };

    const captured: (BCFViewpoint | null)[] = [];
    await act(async () => {
      captured.push(await api!.createViewpointFromState({ includeSnapshot: true }));
    });
    const viewpoint = captured[0];
    assert.ok(viewpoint);
    assert.deepEqual(
      viewpoint.components?.visibility?.exceptions?.map((component) => component.ifcGuid),
      ['INITIAL-HIDDEN-GUID'],
      'the visibility component must describe the same pre-wait frame as the snapshot',
    );
  });
});
