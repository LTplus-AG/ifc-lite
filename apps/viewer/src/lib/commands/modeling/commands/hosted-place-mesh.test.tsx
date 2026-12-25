/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15254: walls stored as meshes (IfcTriangulatedFaceSet, IfcPolygonalFaceSet):
 *   1. Plan view host selection at a wall junction when the mesh has an extra
 *      vertex in the middle of its top face.
 *   2. Door placement, preview, cut depth, slide handle and leg refusal on an
 *      L-shaped mesh wall (metres, millimetres, and PnIndex).
 *   3. Repeated pointer moves do not re-read mesh faces; editing the wall
 *      invalidates the cached outline.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { placedBodyExtent } from '@ifc-lite/create';
import { StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { addHostedFillIn } from '@/store/slices/mutation-hosted-fill';
import { cleanup } from '@/test/render.js';
import { MODEL_ID, seedModelingSession } from '@/test/modeling-session-fixture';
import { routePlanPointer } from '@/components/viewer/plan/PlanPointer';
import type { SnapResult, Vec2 } from '@/lib/snap/types';
import '../builtin.js';
import { commandPointerDown, commandPointerMove, getCommandRuntime, writeCommandField } from '../runtime.js';
import { setRequestRemesh } from '../transaction.js';
import type { CommandContext } from '../types.js';
import { DOOR_PLACE, OPENING_PLACE, type HostedPlaceGesture } from './hosted-place.js';
import { readHostedSlide, slideHandlePoint } from './hosted-slide.js';

const FZK = readFileSync(new URL('../../../../../public/_fixtures/AC20-FZK-Haus.ifc', import.meta.url), 'latin1');
const GROUND = 479;
/** Outer wall (local x 0..10, y -0.3..0, z 0..2.7); INT_4 axis meets it at (12.00, 4.25). */
const EXT_3 = 31470;
const INT_4 = 15042;
/** Interior wall (local x 0.30..7.41, y 0..0.24, z 0..2.5); storey y = 5.75..5.99. */
const WALL = 18698, WALL_Y = 5.75, MIDDLE = WALL_Y + 0.12;

type P2 = [number, number];
type P3 = [number, number, number];

const EXT_3_RECT: P2[] = [[0, -0.3], [10, -0.3], [10, 0], [0, 0]];
const WALL_L: P2[] = [[0.3, 0], [7.41, 0], [7.41, 0.24], [0.54, 0.24], [0.54, 2.25], [0.3, 2.25]];

const KEYS = { shiftKey: false, altKey: false };
const s = () => useViewerStore.getState();
const at = (x: number, y: number): SnapResult => ({ local: [x, y], winner: null, guides: [], locked: false });
const move = (x: number, y = MIDDLE) => act(() => { commandPointerMove(at(x, y)); });
const click = (x: number, y = MIDDLE) => act(() => { commandPointerMove(at(x, y)); commandPointerDown(at(x, y)); });
const gesture = () => getCommandRuntime().gesture as HostedPlaceGesture;
const ctx = () => getCommandRuntime().ctx as CommandContext;
const doors = () => (s().mutationViews.get(MODEL_ID)?.getNewEntities() ?? []).filter((e) => e.type.toUpperCase() === 'IFCDOOR');
const near = (actual: number, expected: number, message: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-3, `${message}: ${actual}, expected ${expected}`);

function planHost(p: Vec2, metresPerPixel = 0.02): number | undefined {
  act(() => { routePlanPointer('move', { local: p, metresPerPixel, mods: KEYS, snapping: true, planSources: [] }); });
  return (getCommandRuntime().gesture as HostedPlaceGesture).host?.expressId;
}

function previewDepth(meshes = DOOR_PLACE.ghost!(gesture(), ctx())): number {
  const [mesh] = meshes;
  assert.ok(mesh, 'there is a preview');
  const ys = Array.from({ length: mesh.positions.length / 3 }, (_, i) => mesh.positions[3 * i + 2]);
  return Math.max(...ys) - Math.min(...ys);
}

function cross2(a: P2, b: P2, c: P2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function pointInTri(p: P2, a: P2, b: P2, c: P2): boolean {
  return cross2(a, b, p) >= -1e-9 && cross2(b, c, p) >= -1e-9 && cross2(c, a, p) >= -1e-9;
}

function triangulateCCW(ring: readonly P2[]): Array<[number, number, number]> {
  const rem = ring.map((_, i) => i);
  const tris: Array<[number, number, number]> = [];
  while (rem.length > 3) {
    let clipped = false;
    for (let i = 0; i < rem.length; i++) {
      const p = rem[(i + rem.length - 1) % rem.length], c = rem[i], n = rem[(i + 1) % rem.length];
      if (cross2(ring[p], ring[c], ring[n]) <= 1e-9) continue;
      if (rem.some((k) => k !== p && k !== c && k !== n && pointInTri(ring[k], ring[p], ring[c], ring[n]))) continue;
      tris.push([p, c, n]);
      rem.splice(i, 1);
      clipped = true;
      break;
    }
    assert.ok(clipped, 'ring is triangulable');
  }
  tris.push([rem[0], rem[1], rem[2]]);
  return tris;
}

interface MeshSpec {
  coords: P3[];
  faces: number[][];
  closed?: boolean;
  usePnIndex?: boolean;
}

function prismSpec(ring: readonly P2[], height: number, kind: 'tri' | 'poly', opts?: {
  topCenter?: P3;
  closed?: boolean;
  usePnIndex?: boolean;
}): MeshSpec {
  const n = ring.length;
  const coords: P3[] = [
    ...ring.map(([x, y]): P3 => [x, y, 0]),
    ...ring.map(([x, y]): P3 => [x, y, height]),
  ];
  const faces: number[][] = [];
  if (opts?.topCenter) {
    const c = coords.length + 1;
    coords.push(opts.topCenter);
    for (let i = 0; i < n; i++) faces.push([n + i + 1, n + ((i + 1) % n) + 1, c]);
    if (kind === 'tri') {
      for (const [a, b, d] of triangulateCCW(ring)) faces.push([a + 1, d + 1, b + 1]);
    } else {
      faces.push(Array.from({ length: n }, (_, i) => n - i));
    }
  } else if (kind === 'tri') {
    const tris = triangulateCCW(ring);
    for (const [a, b, c] of tris) faces.push([n + a + 1, n + b + 1, n + c + 1]);
    for (const [a, b, c] of tris) faces.push([a + 1, c + 1, b + 1]);
  } else {
    faces.push(Array.from({ length: n }, (_, i) => n + i + 1));
    faces.push(Array.from({ length: n }, (_, i) => n - i));
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const b0 = i + 1, b1 = j + 1, t1 = n + j + 1, t0 = n + i + 1;
    if (kind === 'tri') faces.push([b0, b1, t1], [b0, t1, t0]);
    else faces.push([b0, b1, t1, t0]);
  }
  return { coords, faces, closed: opts?.closed ?? true, usePnIndex: opts?.usePnIndex };
}

function replaceWallBodyWithMesh(
  source: string,
  shapeRepId: number,
  kind: 'tri' | 'poly',
  spec: MeshSpec,
  baseId = 991000,
): { step: string; pointListId: number; faceSetId: number; faceIds: number[] } {
  const pointListId = baseId;
  const faceSetId = baseId + 1;
  const closed = spec.closed === false ? '.F.' : '.T.';
  const lines: string[] = [];
  const extra: P3[] = spec.usePnIndex ? [[80, 80, 0]] : [];
  const allCoords = [...extra, ...spec.coords];
  const shift = extra.length;
  lines.push(`#${pointListId}= IFCCARTESIANPOINTLIST3D((${allCoords.map(([x, y, z]) => `(${x.toFixed(6)},${y.toFixed(6)},${z.toFixed(6)})`).join(',')}));`);

  let pnToken = '$';
  let faces = spec.faces;
  if (spec.usePnIndex) {
    const pn = spec.coords.map((_, i) => shift + spec.coords.length - i);
    pnToken = `(${pn.join(',')})`;
    faces = spec.faces.map((f) => f.map((idx) => spec.coords.length - idx + 1));
  }

  const faceIds: number[] = [];
  if (kind === 'tri') {
    const idx = faces.map((f) => `(${f.join(',')})`).join(',');
    lines.push(`#${faceSetId}= IFCTRIANGULATEDFACESET(#${pointListId},$,${closed},(${idx}),${pnToken});`);
  } else {
    let nextId = baseId + 10;
    for (const f of faces) {
      const fid = nextId++;
      faceIds.push(fid);
      lines.push(`#${fid}= IFCINDEXEDPOLYGONALFACE((${f.join(',')}));`);
    }
    lines.push(`#${faceSetId}= IFCPOLYGONALFACESET(#${pointListId},${closed},(${faceIds.map((id) => `#${id}`).join(',')}),${pnToken});`);
  }

  const re = new RegExp(`^#${shapeRepId}=[^;]*;`, 'm');
  const step = source.replace(re, `#${shapeRepId}= IFCSHAPEREPRESENTATION(#118,'Body','Tessellation',(#${faceSetId}));\n${lines.join('\n')}`);
  assert.notEqual(step, source, `replaced #${shapeRepId}`);
  return { step, pointListId, faceSetId, faceIds };
}

let version = 0;
async function openFzk(step: string): Promise<void> {
  await seedModelingSession({ step });
  useViewerStore.setState({ mutationVersion: ++version });
  assert.ok(s().enterModelWorkspace({ modelId: MODEL_ID, storeyId: GROUND }));
  s().startCommand('door.place');
}

let restoreRemesh: () => void = () => {};
beforeEach(() => { restoreRemesh = setRequestRemesh(() => {}); });
afterEach(() => {
  restoreRemesh();
  s().exitModelWorkspace();
  cleanup();
});

describe('mesh wall host selection and door placement (#15254)', () => {
  for (const kind of ['tri', 'poly'] as const) {
    for (const usePnIndex of [false, true]) {
      it(`plan junction: rectangular ${kind} mesh wall with top-center vertex wins over neighbouring snap${usePnIndex ? ' (PnIndex)' : ''}`, async () => {
        // EXT_3 body is #31448; extra vertex at (5, -0.15, 2.7) lies strictly inside its rectangular plan outline.
        const { step } = replaceWallBodyWithMesh(
          FZK,
          31448,
          kind,
          prismSpec(EXT_3_RECT, 2.7, kind, { topCenter: [5, -0.15, 2.7], usePnIndex }),
        );
        await openFzk(step);
        // At [11.85, 4.25], cursor is inside EXT_3 while INT_4's axis snaps at (12.00, 4.25).
        assert.equal(planHost([11.85, 4.25], 0.02), EXT_3, 'outer mesh wall wins inside its own body');
        assert.equal(getCommandRuntime().snap?.winner?.entity?.expressId, INT_4, 'interior axis end still snaps');
        assert.equal(planHost([11.4, 4.2], 0.02), INT_4, 'interior wall still wins inside its own body');
      });

      it(`L-shaped ${kind} mesh wall: preview, cut, slide handle sit in the wall and leg is refused${usePnIndex ? ' (PnIndex)' : ''}`, async () => {
        // WALL (18698) body is #18676.
        const { step } = replaceWallBodyWithMesh(
          FZK,
          18676,
          kind,
          prismSpec(WALL_L, 2.5, kind, { usePnIndex }),
        );
        await openFzk(step);
        move(3.1);
        assert.equal(gesture().host?.expressId, WALL);
        assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: true });
        near(previewDepth(), 0.26, 'preview is wall thickness + 1 cm per side');

        click(3.1);
        assert.equal(doors().length, 1);
        const slide = readHostedSlide(s(), MODEL_ID, doors()[0].expressId)!;
        near(slideHandlePoint(slide)[1], MIDDLE, 'slide handle stands in the wall, not beside it');
        const store = s().models.get(MODEL_ID)!.ifcDataStore!;
        const view = s().mutationViews.get(MODEL_ID)!;
        const opening = view.getNewEntities().find((e) => e.type.toUpperCase() === 'IFCOPENINGELEMENT')!;
        const cut = placedBodyExtent(store, opening.expressId, view)!;
        near(cut.min[1], -0.05, 'cut starts 5 cm before wall');
        near(cut.max[1], 0.29, 'cut ends 5 cm behind wall');

        // On the leg of the L-shaped mesh wall: refused cleanly.
        move(0.8);
        assert.equal(gesture().host?.expressId, WALL);
        assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: false, reasonKey: 'hostedPlace.unevenWall' });
        assert.deepEqual(DOOR_PLACE.ghost!(gesture(), ctx()), []);
        const refused = addHostedFillIn(useViewerStore, MODEL_ID, WALL, { kind: 'door', params: { Offset: 0.8, Width: 0.9, Height: 2 } });
        assert.ok('error' in refused);
        assert.deepEqual(refused.message, { labelKey: 'hostedPlace.unevenWall' });
      });
    }
  }

  it('refused mesh (slanted top / open shell) falls back to today’s behaviour', async () => {
    // Raised center vertex (slanted top faces) on EXT_3: outline refused, interior point disables hull → INT_4 snap wins.
    const { step: slanted } = replaceWallBodyWithMesh(
      FZK,
      31448,
      'tri',
      prismSpec(EXT_3_RECT, 2.7, 'tri', { topCenter: [5, -0.15, 2.95] }),
    );
    await openFzk(slanted);
    assert.equal(planHost([11.85, 4.25], 0.02), INT_4, 'slanted top face keeps fallback behaviour');
    s().exitModelWorkspace();

    // Open L-shaped mesh wall (Closed = .F.): falls back to bounding-box depth (2.25 m + 2 cm = 2.27 m).
    const { step: openL } = replaceWallBodyWithMesh(
      FZK,
      18676,
      'tri',
      prismSpec(WALL_L, 2.5, 'tri', { closed: false }),
    );
    await openFzk(openL);
    move(3.1);
    assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: true });
    near(previewDepth(), 2.27, 'open L-mesh keeps whole bounding box depth');
  });

  it('L-shaped mesh wall at a plan junction: empty notch yields to neighbouring snap, body wins inside', async () => {
    // INT_4 (15042) body is #15008; give it an L-shaped triangulated mesh matching hosted-place-junction's L-wall.
    const int4L: P2[] = [[0, 0], [3.65, 0], [3.65, 0.24], [0.24, 0.24], [0.24, 2], [0, 2]];
    const { step } = replaceWallBodyWithMesh(FZK, 15008, 'tri', prismSpec(int4L, 2.5, 'tri'));
    await openFzk(step);
    const other = s().addWall(MODEL_ID, GROUND, { Start: [9, 4.8, 0], End: [9, 5.6, 0], Thickness: 0.2, Height: 2.5 });
    assert.ok('expressId' in other);
    assert.equal(planHost([8.85, 5.1], 0.02), other.expressId, 'empty corner of L-mesh yields to snapped neighbour');
    assert.equal(planHost([8.5, 4.1], 0.005), INT_4, 'inside the L-mesh body wins');
  });

  it('millimetre model: L-shaped mesh wall places door at local thickness', async () => {
    // Scale WALL_L to millimetres and convert FZK length unit to MILLI.
    const mmStep = replaceWallBodyWithMesh(
      FZK,
      18676,
      'poly',
      prismSpec(WALL_L.map(([x, y]): P2 => [x * 1000, y * 1000]), 2500, 'poly', { usePnIndex: true }),
    ).step
      .replace(/IFCSIUNIT\(\*,\.LENGTHUNIT\.,\$,\.METRE\.\)/, 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)')
      .replace(/^#18650=.*$/m, '#18650= IFCAXIS2PLACEMENT3D(#18648,#18646,#18644);')
      .replace(/^#18648=.*$/m, '#18648= IFCCARTESIANPOINT((0.,5750.,0.));')
      .replace(/^#18684=.*$/m, '#18684= IFCCARTESIANPOINT((0.,0.));')
      .replace(/^#18686=.*$/m, '#18686= IFCCARTESIANPOINT((7410.,0.));');
    await openFzk(mmStep);
    move(3.1);
    assert.equal(gesture().host?.expressId, WALL);
    assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: true });
    near(previewDepth(), 0.26, 'millimetre L-mesh preview is 0.26 m');
    click(3.1);
    assert.equal(doors().length, 1);
    const store = s().models.get(MODEL_ID)!.ifcDataStore!;
    const view = s().mutationViews.get(MODEL_ID)!;
    const opening = view.getNewEntities().find((e) => e.type.toUpperCase() === 'IFCOPENINGELEMENT')!;
    const cut = placedBodyExtent(store, opening.expressId, view)!;
    near(cut.min[1] / 1000, -0.05, 'mm cut starts 50 mm before wall');
    near(cut.max[1] / 1000, 0.29, 'mm cut ends 50 mm behind wall');
  });

  it('straight mesh wall rotated 45° gets hostedPlace.angledWall; 30° stays accepted', async () => {
    const rotate = (ring: readonly P2[], deg: number): P2[] => {
      const r = (deg * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
      return ring.map(([x, y]): P2 => [x * c - y * sn, x * sn + y * c]);
    };
    const plain: P2[] = [[0, 0], [7, 0], [7, 0.24], [0, 0.24]];

    const { step: step45 } = replaceWallBodyWithMesh(FZK, 18676, 'tri', prismSpec(rotate(plain, 45), 2.5, 'tri'));
    await openFzk(step45);
    // Point inside the 45°-rotated wall at x_local = 3.1 (clear of existing FZK openings on #18698).
    move(3.1, WALL_Y + 3.1);
    assert.equal(gesture().host?.expressId, WALL);
    assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: false, reasonKey: 'hostedPlace.angledWall' });
    assert.deepEqual(DOOR_PLACE.ghost!(gesture(), ctx()), []);
    const refused = addHostedFillIn(useViewerStore, MODEL_ID, WALL, { kind: 'door', params: { Offset: 3.1, Width: 0.9, Height: 2 } });
    assert.ok('error' in refused);
    assert.deepEqual(refused.message, { labelKey: 'hostedPlace.angledWall' });
    s().exitModelWorkspace();

    const { step: step30 } = replaceWallBodyWithMesh(FZK, 18676, 'tri', prismSpec(rotate(plain, 30), 2.5, 'tri'));
    await openFzk(step30);
    move(3.1, WALL_Y + 1.85);
    assert.equal(gesture().host?.expressId, WALL);
    assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: true });
    click(3.1, WALL_Y + 1.85);
    assert.equal(doors().length, 1);
  });

  it('90° wall (0.9 m door and narrow opening) and 45° cavity wall get hostedPlace.angledWall; short stub stays accepted', async () => {
    const rotate = (ring: readonly P2[], deg: number): P2[] => {
      const r = (deg * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
      return ring.map(([x, y]): P2 => [x * c - y * sn, x * sn + y * c]);
    };

    // 1. 90° mesh wall on #18698 (0.24 m along X at x = 3.0..3.24, 7 m along Y, clear of west wall #21966):
    // both 0.9 m door and 0.15 m narrow opening get angledWall.
    const { step: step90 } = replaceWallBodyWithMesh(FZK, 18676, 'tri', prismSpec([[3, 0], [3.24, 0], [3.24, 7], [3, 7]], 2.5, 'tri'));
    await openFzk(step90);
    move(3.12, WALL_Y + 1.5);
    assert.equal(gesture().host?.expressId, WALL);
    assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: false, reasonKey: 'hostedPlace.angledWall' });
    assert.deepEqual(DOOR_PLACE.ghost!(gesture(), ctx()), []);
    const refDoor90 = addHostedFillIn(useViewerStore, MODEL_ID, WALL, { kind: 'door', params: { Offset: 3.12, Width: 0.9, Height: 2 } });
    assert.ok('error' in refDoor90);
    assert.deepEqual(refDoor90.message, { labelKey: 'hostedPlace.angledWall' });

    s().startCommand('opening.place');
    const widthField = OPENING_PLACE.fields!.findIndex((f) => f.id === 'width');
    act(() => { writeCommandField(widthField, 0.15); });
    move(3.12, WALL_Y + 1.5);
    assert.equal(gesture().host?.expressId, WALL);
    assert.deepEqual(OPENING_PLACE.validate!(gesture(), ctx()), { ok: false, reasonKey: 'hostedPlace.angledWall' });
    const refNarrow90 = addHostedFillIn(useViewerStore, MODEL_ID, WALL, { kind: 'opening', params: { Offset: 3.12, Sill: 0, Width: 0.15, Height: 1 } });
    assert.ok('error' in refNarrow90);
    assert.deepEqual(refNarrow90.message, { labelKey: 'hostedPlace.angledWall' });
    s().exitModelWorkspace();

    // 2. 45° two-leaf cavity mesh wall: refused as angledWall (not unevenWall).
    const l1 = prismSpec(rotate([[0, 0], [7, 0], [7, 0.1], [0, 0.1]], 45), 2.5, 'tri');
    const l2 = prismSpec(rotate([[0, 0.15], [7, 0.15], [7, 0.3], [0, 0.3]], 45), 2.5, 'tri');
    const cavCoords = [...l1.coords, ...l2.coords];
    const cavFaces = [...l1.faces, ...l2.faces.map((f) => f.map((v) => v + l1.coords.length))];
    const { step: stepCav45 } = replaceWallBodyWithMesh(FZK, 18676, 'tri', { coords: cavCoords, faces: cavFaces, closed: true });
    await openFzk(stepCav45);
    move(3.1, WALL_Y + 3.1);
    assert.equal(gesture().host?.expressId, WALL);
    assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: false, reasonKey: 'hostedPlace.angledWall' });
    s().exitModelWorkspace();

    // 3. Short stub (0.5 m long along X × 0.6 m thick along Y) accepts a 0.3 m opening.
    const { step: stepStub } = replaceWallBodyWithMesh(
      FZK.replace(/^#(18771|18839)=IFCRELVOIDSELEMENT.*$/gm, ''),
      18676,
      'tri',
      prismSpec([[3, 0], [3.5, 0], [3.5, 0.6], [3, 0.6]], 2.5, 'tri'),
    );
    await openFzk(stepStub);
    s().startCommand('opening.place');
    act(() => { writeCommandField(widthField, 0.3); });
    move(3.25, WALL_Y + 0.3);
    assert.equal(gesture().host?.expressId, WALL);
    assert.deepEqual(OPENING_PLACE.validate!(gesture(), ctx()), { ok: true });
    click(3.25, WALL_Y + 0.3);
    const openings = (s().mutationViews.get(MODEL_ID)?.getNewEntities() ?? []).filter((e) => e.type.toUpperCase() === 'IFCOPENINGELEMENT');
    assert.equal(openings.length, 1);
    s().exitModelWorkspace();

    // 4. L-shaped wall with 2 m X leg and 10 m Y leg (83% Y share): validate gives { ok: true } on the straight X leg.
    const longYL: P2[] = [[3, 0], [5, 0], [5, 0.2], [3.2, 0.2], [3.2, 10], [3, 10]];
    const { step: stepLongYL } = replaceWallBodyWithMesh(
      FZK.replace(/^#(18771|18839)=IFCRELVOIDSELEMENT.*$/gm, ''),
      18676,
      'tri',
      prismSpec(longYL, 2.5, 'tri'),
    );
    await openFzk(stepLongYL);
    move(4.25, WALL_Y + 0.1);
    assert.equal(gesture().host?.expressId, WALL);
    assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: true });
    s().exitModelWorkspace();

    // 5. Straight board-stack wall: 2 m along X × 0.2 m thick = 50 extruded boards of 0.04 (X) × 0.20 (Y).
    let nextId = 970000;
    const boardLines: string[] = [];
    const boardRefs: string[] = [];
    for (let i = 0; i < 50; i++) {
      const x0 = 3 + i * 0.04, x1 = x0 + 0.04;
      const p1 = ++nextId, p2 = ++nextId, p3 = ++nextId, p4 = ++nextId, poly = ++nextId, prof = ++nextId, solid = ++nextId;
      boardLines.push(
        `#${p1}= IFCCARTESIANPOINT((${x0.toFixed(4)},0.));`,
        `#${p2}= IFCCARTESIANPOINT((${x1.toFixed(4)},0.));`,
        `#${p3}= IFCCARTESIANPOINT((${x1.toFixed(4)},0.2));`,
        `#${p4}= IFCCARTESIANPOINT((${x0.toFixed(4)},0.2));`,
        `#${poly}= IFCPOLYLINE((#${p1},#${p2},#${p3},#${p4},#${p1}));`,
        `#${prof}= IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'',#${poly});`,
        `#${solid}= IFCEXTRUDEDAREASOLID(#${prof},#18669,#18670,2.5);`,
      );
      boardRefs.push(`#${solid}`);
    }
    const boardStep = FZK
      .replace(/^#(18771|18839)=IFCRELVOIDSELEMENT.*$/gm, '')
      .replace(/^#18676=[^;]*;/m, `#18676= IFCSHAPEREPRESENTATION(#118,'Body','SweptSolid',(${boardRefs.join(',')}));\n${boardLines.join('\n')}`);
    await openFzk(boardStep);
    move(4.0, WALL_Y + 0.1);
    assert.equal(gesture().host?.expressId, WALL);
    assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: true });
  });

  it('extruded walls: two-leaf cavity wall keeps cavity hits; L-shaped and curved walls win inside their body', async () => {
    // 1. Two-leaf extruded cavity wall on EXT_3 (#31448): y in [-0.30, -0.20] and [-0.10, 0.00], 10 cm cavity at y = -0.15.
    const cavityLines = [
      `#992001= IFCCARTESIANPOINT((0.,-0.3));`,
      `#992002= IFCCARTESIANPOINT((10.,-0.3));`,
      `#992003= IFCCARTESIANPOINT((10.,-0.2));`,
      `#992004= IFCCARTESIANPOINT((0.,-0.2));`,
      `#992005= IFCPOLYLINE((#992001,#992002,#992003,#992004,#992001));`,
      `#992006= IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'',#992005);`,
      `#992007= IFCEXTRUDEDAREASOLID(#992006,#31441,#31442,2.7);`,
      `#992011= IFCCARTESIANPOINT((0.,-0.1));`,
      `#992012= IFCCARTESIANPOINT((10.,-0.1));`,
      `#992013= IFCCARTESIANPOINT((10.,0.));`,
      `#992014= IFCCARTESIANPOINT((0.,0.));`,
      `#992015= IFCPOLYLINE((#992011,#992012,#992013,#992014,#992011));`,
      `#992016= IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'',#992015);`,
      `#992017= IFCEXTRUDEDAREASOLID(#992016,#31441,#31442,2.7);`,
    ].join('\n');
    const cavityStep = FZK.replace(
      /^#31448=[^;]*;/m,
      `#31448= IFCSHAPEREPRESENTATION(#118,'Body','SweptSolid',(#992007,#992017));\n${cavityLines}`,
    );
    await openFzk(cavityStep);
    // [11.85, 4.25] lies in the 10 cm cavity (local y = -0.15), while INT_4's axis snaps at (12.00, 4.25).
    assert.equal(planHost([11.85, 4.25], 0.02), EXT_3, 'cursor in cavity between two extruded leaves still picks EXT_3');
    assert.equal(getCommandRuntime().snap?.winner?.entity?.expressId, INT_4, 'interior axis still snaps');
    s().exitModelWorkspace();

    // 2. Extruded L-shaped wall on EXT_3 (#31432): main leg y in [-0.30, 0.00], return leg at x in [0, 0.30], y in [-2, 0].
    const lPts: P2[] = [[0, -2], [0.3, -2], [0.3, -0.3], [10, -0.3], [10, 0], [0, 0]];
    const lStep = FZK.replace(
      /^#31432=[^;]*;/m,
      `#31432= IFCPOLYLINE((${[...lPts, lPts[0]].map((_, i) => `#${992101 + (i % lPts.length)}`).join(',')}));\n`
        + lPts.map(([x, y], i) => `#${992101 + i}= IFCCARTESIANPOINT((${x.toFixed(4)},${y.toFixed(4)}));`).join('\n'),
    );
    await openFzk(lStep);
    assert.equal(planHost([11.85, 4.25], 0.02), EXT_3, 'cursor inside extruded L-shaped wall wins over snapped INT_4');
    assert.equal(getCommandRuntime().snap?.winner?.entity?.expressId, INT_4);
    assert.equal(planHost([11.0, 4.25], 0.02), INT_4, 'cursor in empty corner of extruded L-wall yields to INT_4');
    s().exitModelWorkspace();

    // 3. Extruded curved wall on EXT_3 (#31434): slight outward bow in y, covering [11.85, 4.25].
    const curvedPts: P2[] = [[0, -0.3], [5, -0.45], [10, -0.3], [10, 0], [5, -0.15], [0, 0]];
    const curvedStep = FZK.replace(
      /^#31434=[^;]*;/m,
      [
        `#992201= IFCCARTESIANPOINTLIST2D((${curvedPts.map(([x, y]) => `(${x.toFixed(4)},${y.toFixed(4)})`).join(',')}));`,
        `#992202= IFCINDEXEDPOLYCURVE(#992201,(IFCARCINDEX((1,2,3)),IFCLINEINDEX((3,4)),IFCARCINDEX((4,5,6)),IFCLINEINDEX((6,1))),.F.);`,
        `#31434= IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'',#992202);`,
      ].join('\n'),
    );
    await openFzk(curvedStep);
    // At x_local = 4.25, curved wall spans roughly y_local in [-0.45, -0.15], so storey x = 11.70 (y_local = -0.30) is inside it.
    assert.equal(planHost([11.75, 4.25], 0.02), EXT_3, 'cursor inside extruded curved wall wins over snapped INT_4');
    assert.equal(getCommandRuntime().snap?.winner?.entity?.expressId, INT_4);
  });

  it('repeated pointer moves on a large mesh wall do not re-read faces, and an edit invalidates the cache', async () => {
    // Build a subdivided rectangular polygonal mesh wall (200 top quads) on WALL (18698)
    // so spying on face entity IDs isolates face reads from point-list axis bounds.
    const cols = 20, rows = 10;
    const x0 = 0.3, x1 = 7.41, y0 = 0, y1 = 0.24, h = 2.5;
    const coords: P3[] = [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]];
    const faces: number[][] = [[1, 4, 3, 2]];
    const topIdx = (ix: number, iy: number) => 5 + iy * (cols + 1) + ix;
    for (let iy = 0; iy <= rows; iy++) {
      for (let ix = 0; ix <= cols; ix++) {
        coords.push([x0 + ((x1 - x0) * ix) / cols, y0 + ((y1 - y0) * iy) / rows, h]);
      }
    }
    for (let iy = 0; iy < rows; iy++) {
      for (let ix = 0; ix < cols; ix++) {
        faces.push([topIdx(ix, iy), topIdx(ix + 1, iy), topIdx(ix + 1, iy + 1), topIdx(ix, iy + 1)]);
      }
    }
    const side = (b0: number, b1: number, chain: number[]) => {
      for (let i = 0; i < chain.length - 1; i++) faces.push([b0, chain[i + 1], chain[i]]);
      faces.push([b0, b1, chain[chain.length - 1]]);
    };
    side(1, 2, Array.from({ length: cols + 1 }, (_, i) => topIdx(i, 0)));
    side(2, 3, Array.from({ length: rows + 1 }, (_, i) => topIdx(cols, i)));
    side(3, 4, Array.from({ length: cols + 1 }, (_, i) => topIdx(cols - i, rows)));
    side(4, 1, Array.from({ length: rows + 1 }, (_, i) => topIdx(0, rows - i)));

    const { step, pointListId, faceSetId, faceIds } = replaceWallBodyWithMesh(FZK, 18676, 'poly', { coords, faces, closed: true });
    await openFzk(step);

    const store = s().models.get(MODEL_ID)!.ifcDataStore!;
    const faceIdSet = new Set(faceIds);
    let faceEntityReads = 0;
    const origGet = store.entityIndex.byId.get.bind(store.entityIndex.byId);
    store.entityIndex.byId.get = ((id: number) => {
      if (faceIdSet.has(id)) faceEntityReads++;
      return origGet(id);
    }) as IfcDataStore['entityIndex']['byId']['get'];

    // First move over the wall reads each face entity exactly once (shared between resolveHostAnchor and wallOutline).
    assert.equal(planHost([3.0, MIDDLE], 0.01), WALL);
    assert.equal(faceEntityReads, faceIds.length, 'first move reads each polygonal face once');

    // Repeated moves across the wall must not read any face entities again.
    faceEntityReads = 0;
    for (const x of [2.0, 2.5, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0]) {
      assert.equal(planHost([x, MIDDLE], 0.01), WALL);
    }
    assert.equal(faceEntityReads, 0, 'repeated pointer moves do not re-read faces');

    // Edit the wall mesh into an L-shape via overlay; the next move must re-read and refuse the leg.
    const lSpec = prismSpec(WALL_L, 2.5, 'poly');
    const view = s().mutationViews.get(MODEL_ID)!;
    const editor = new StoreEditor(store, view);
    const newFaceIds = lSpec.faces.map((loop) => editor.addEntity('IfcIndexedPolygonalFace', [loop] as never).expressId);
    editor.setPositionalAttribute(pointListId, 0, lSpec.coords as never);
    editor.setPositionalAttribute(faceSetId, 2, newFaceIds.map((id) => `#${id}`) as never);
    useViewerStore.setState({ mutationVersion: s().mutationVersion + 1 });

    assert.equal(planHost([0.8, MIDDLE], 0.01), WALL);
    assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: false, reasonKey: 'hostedPlace.unevenWall' });

    // Further moves after the edit do not re-read the edited faces either.
    let editedFaceReads = 0;
    const newFaceSet = new Set(newFaceIds);
    const origReadNew = view.getNewEntity.bind(view);
    view.getNewEntity = ((id: number) => {
      if (newFaceSet.has(id)) editedFaceReads++;
      return origReadNew(id);
    }) as typeof view.getNewEntity;
    assert.equal(planHost([3.1, MIDDLE], 0.01), WALL);
    assert.equal(editedFaceReads, 0, 'subsequent moves after edit reuse the refreshed outline');
    assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: true });
  });
});
