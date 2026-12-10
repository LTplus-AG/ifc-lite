/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12726 review: what `useSymbolicAnnotationsForDrawing` hands the drawing.
 *
 * - On a flipped (mirrored) plan the hatch lines must be mirrored with the
 *   ring they fill: the ring's X is negated, so a line along angle `a` must
 *   come out along `PI - a` (equal to `-a` for an undirected line). Keeping
 *   `a` drew a +30 degree hatch at -30 degrees on the canvas and in the SVG.
 * - Grid tags and bubbles are drawn on the canvas but are not part of the
 *   export set (`exportTexts` / `exportFills`): the grid linework is not
 *   exported, so the bare 2 m bubble glyph would float in the file (#12776).
 *
 * Driven for real: the mounted hook over a parse the way
 * `useSymbolicAnnotations.hostHideTypes.test.tsx` feeds it.
 */

import '@/test/setup-dom.js';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { fixtureDataStore, fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { waitFor } from '@/test/render.js';
import { OVERLAY_CHANNEL_OWNER_TYPES } from '@/lib/overlay-parse/overlay-channels.js';
import { __setOverlayWorkerFactoryForTest } from '@/lib/overlay-parse/index.js';
import { createEmptyFlatSymbolic, type FlatSymbolic } from '@/lib/overlay-parse/symbolic-flat.js';
import { __resetSymbolicAnnotationsCacheForTests } from './symbolic-parse-cache.js';
import { useSymbolicAnnotationsForDrawing, type DrawingAnnotationData } from './useSymbolicAnnotations.js';

const ANNOTATION_TYPE = OVERLAY_CHANNEL_OWNER_TYPES.annotation[0];
const GRID_TYPE = OVERLAY_CHANNEL_OWNER_TYPES.grid[0];

const HATCH_RAD = Math.PI / 6; // +30 degrees
const [C, S] = [Math.cos(HATCH_RAD), Math.sin(HATCH_RAD)];

/**
 * One hatched region whose first edge runs ALONG the hatch lines (so the
 * ring itself says which way they point), one annotation label, and one grid
 * bubble label. NaN world Y keeps them in the loose buckets.
 */
function fixture(): FlatSymbolic {
  const f = createEmptyFlatSymbolic();
  f.typeNames = [ANNOTATION_TYPE, GRID_TYPE];

  f.fillPoints = Float32Array.from([0, 0, 4 * C, 4 * S, 4 * C, 4 * S + 2, 0, 2]);
  f.fillPointStart = Uint32Array.from([0, 8]);
  f.fillHoles = new Uint32Array(0);
  f.fillHoleStart = Uint32Array.from([0, 0]);
  f.fillColor = Float32Array.from([1, 0, 0, 1]);
  f.fillHatch = Float32Array.from([0.1, HATCH_RAD, NaN, 0]);
  f.fillOwner = Uint32Array.from([2]);
  f.fillGeometryItem = Uint32Array.from([0]);
  f.fillWorldY = Float32Array.from([NaN]);
  f.fillFlags = Uint8Array.from([1]);
  f.fillType = Uint16Array.from([0]);

  f.textContent = ['DIM', 'A'];
  f.textAlignment = ['center', 'center'];
  f.textX = Float32Array.from([1, 1000]);
  f.textY = Float32Array.from([0, 0]);
  f.textDirX = Float32Array.from([1, 1]);
  f.textDirY = Float32Array.from([0, 0]);
  f.textHeight = Float32Array.from([1, 2]);
  f.textTargetPx = Float32Array.from([0, 0]);
  f.textColor = new Float32Array(8);
  f.textOwner = Uint32Array.from([2, 3]);
  f.textWorldY = Float32Array.from([NaN, NaN]);
  f.textType = Uint16Array.from([0, 1]);
  return f;
}

function store(): IfcDataStore {
  return {
    source: { contentKey: 'mirror-bytes', byteLength: 10, toTransferable: () => ({}) },
  } as unknown as IfcDataStore;
}

function installWorker(): () => void {
  const previous = __setOverlayWorkerFactoryForTest(() => {
    const worker = {
      postMessage(request: { id: number }) {
        setTimeout(() => { worker.onmessage?.({ data: { id: request.id, ok: true, flat: fixture() } }); }, 0);
      },
      terminate() {},
      onmessage: null as ((event: { data: unknown }) => void) | null,
    };
    return worker as unknown as Worker;
  });
  return () => { __setOverlayWorkerFactoryForTest(previous); };
}

let root: Root | null = null;
let container: HTMLElement | null = null;

async function drawingData(flipped: boolean, isCustomPlane = false): Promise<() => DrawingAnnotationData> {
  let latest: DrawingAnnotationData | null = null;
  function Probe(): null {
    latest = useSymbolicAnnotationsForDrawing({
      enabled: true, axis: 'down', isCustomPlane, sectionPosWorld: 0, viewDepth: 1, flipped, fallbackY: 0,
    });
    return null;
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(<Probe />); });
  if (!isCustomPlane) {
    await waitFor(
      () => Boolean(latest?.exportFills.length && latest.exportTexts.some((text) => text.content === 'DIM')),
      'the drawing hook received the fixture fill and DIM label',
    );
  }
  return () => {
    assert.ok(latest, 'the probe never rendered');
    return latest;
  };
}

describe('useSymbolicAnnotationsForDrawing: mirrored plan and the export set (#12726)', () => {
  let restoreWorker: (() => void) | null = null;
  beforeEach(() => {
    __resetSymbolicAnnotationsCacheForTests();
    restoreWorker = installWorker();
    useViewerStore.setState({
      ifcDataStore: store(), models: new Map(), hiddenEntities: new Set<number>(), isolatedEntities: null, lensHiddenIds: new Set<number>(), classFilter: null,
    } as never);
  });
  afterEach(() => {
    if (root && container) { const r = root; const c = container; act(() => r.unmount()); c.remove(); }
    root = null; container = null;
    restoreWorker?.(); restoreWorker = null;
  });

  /** |a x b| of two directions: 0 when they are parallel (hatch lines have no sense). */
  const cross = (a: [number, number], b: [number, number]) => a[0] * b[1] - a[1] * b[0];

  it('omits export texts and fills for a face-picked plane labelled down (#12771)', async () => {
    const getData = await drawingData(false, true);
    assert.deepEqual(getData().exportTexts, []);
    assert.deepEqual(getData().exportFills, []);
  });

  it('control: an unflipped plan keeps the ring and the hatch angle as parsed', async () => {
    const { fills } = (await drawingData(false))();
    assert.equal(fills.length, 1, 'the fixture must arrive, or the mirrored case below is vacuous');
    const h = fills[0].hatching!;
    assert.ok(Math.abs(h.angle - HATCH_RAD) < 1e-6);
    const p = fills[0].points;
    assert.ok(Math.abs(cross([p[2] - p[0], p[3] - p[1]], [Math.cos(h.angle), Math.sin(h.angle)])) < 1e-5);
  });

  it('a flipped plan mirrors the hatch lines with the ring they fill', async () => {
    const { fills } = (await drawingData(true))();
    assert.equal(fills.length, 1);
    const f = fills[0];
    const p = f.points;
    assert.ok(Math.abs(p[2] + 4 * C) < 1e-5 && Math.abs(p[3] - 4 * S) < 1e-5, 'the ring is mirrored in X');
    // The ring's first edge ran along the hatch; mirrored, it still must.
    const edge: [number, number] = [p[2] - p[0], p[3] - p[1]];
    const line: [number, number] = [Math.cos(f.hatching!.angle), Math.sin(f.hatching!.angle)];
    assert.ok(Math.abs(cross(edge, line)) < 1e-4, `hatch ${f.hatching!.angle} rad is not along the mirrored edge ${edge}`);
    // ...and it is not the unmirrored direction (that one is -30 degrees from it).
    assert.ok(Math.abs(cross(edge, [Math.cos(HATCH_RAD), Math.sin(HATCH_RAD)])) > 1);
  });

  it('refreshes the exported text and fills when the annotation owner is hidden or isolated out', async () => {
    const read = await drawingData(false);
    assert.deepEqual(read().exportTexts.map((text) => text.content), ['DIM']);
    assert.equal(read().exportFills.length, 1);

    await act(async () => useViewerStore.setState({ hiddenEntities: new Set([2]) }));
    assert.deepEqual(read().exportTexts, []);
    assert.deepEqual(read().exportFills, []);
    assert.deepEqual(read().texts.map((text) => text.content), ['A']);

    await act(async () => useViewerStore.setState({
      hiddenEntities: new Set(), isolatedEntities: new Set([99]),
    }));
    assert.deepEqual(read().exportTexts, []);
    assert.deepEqual(read().exportFills, []);

    await act(async () => useViewerStore.setState({ isolatedEntities: new Set([2]) }));
    assert.deepEqual(read().exportTexts.map((text) => text.content), ['DIM']);
    assert.equal(read().exportFills.length, 1);
  });

  it('honors the class filter even without manual isolation and leaves grid references visible (#12771)', async () => {
    const read = await drawingData(false);
    assert.equal(read().exportTexts.length, 1);
    assert.equal(read().exportFills.length, 1);

    await act(async () => useViewerStore.setState({ classFilter: { ids: new Set([99]), label: 'IfcWall' } }));
    assert.deepEqual(read().exportTexts, []);
    assert.deepEqual(read().exportFills, []);
    assert.deepEqual(read().texts.map((text) => text.content), ['A']);
  });

  it('drops text and fills from a hidden federated model and keeps the visible model (#12771)', async () => {
    const ifcDataStore = { ...fixtureDataStore(), ...store() };
    const first = { ...fixtureModel('first'), ifcDataStore };
    const second = { ...fixtureModel('second', { idOffset: 100 }), ifcDataStore };
    useViewerStore.setState(fixtureModels(first, second));
    const read = await drawingData(false);
    assert.equal(read().exportTexts.length, 2);
    assert.equal(read().exportFills.length, 2);

    await act(async () => useViewerStore.setState(fixtureModels(first, { ...second, visible: false })));
    assert.equal(read().exportTexts.length, 1);
    assert.equal(read().exportFills.length, 1);

    await act(async () => useViewerStore.setState(fixtureModels({ ...first, visible: false }, { ...second, visible: false })));
    assert.deepEqual(read().exportTexts, []);
    assert.deepEqual(read().exportFills, []);
  });

  it('keeps grid tags out of the export set while the canvas still has them', async () => {
    for (const flipped of [false, true]) {
      const data = (await drawingData(flipped))();
      assert.deepEqual(data.texts.map((t) => t.content).sort(), ['A', 'DIM'], 'the canvas paints both');
      assert.deepEqual(data.exportTexts.map((t) => t.content), ['DIM'], 'the file takes the annotation only');
      assert.equal(data.exportFills.length, 1);
      if (root && container) { const r = root; const c = container; act(() => r.unmount()); c.remove(); root = null; container = null; }
      __resetSymbolicAnnotationsCacheForTests();
    }
  });
});
