/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15206: where walls meet, a door, window or opening goes into the wall under
 * the pointer. In AC20-FZK-Haus the interior wall's axis runs through to the
 * outer wall's far face while its body stops at the near one, so its axis end is
 * a snap target on the outer wall's face, and it used to name the host.
 *
 * Only the renderer's pick and the camera are stand-ins; the pointer routers,
 * snap solver, sources, command and written relationships are the real ones.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { readHostedFill } from '@ifc-lite/create';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { cleanup } from '@/test/render.js';
import { MESH_WALL, MODEL_ID, STOREY, fixtureStep, seedModelingSession } from '@/test/modeling-session-fixture';
import { routeCommandPointer } from '@/components/viewer/commandPointer';
import { routePlanPointer } from '@/components/viewer/plan/PlanPointer';
import type { MouseHandlerContext } from '@/components/viewer/mouseHandlerTypes';
import type { SnapResult, Vec2 } from '@/lib/snap/types';
import '../builtin.js';
import { commandPointerDown, commandPointerMove, getCommandRuntime } from '../runtime.js';
import { setRequestRemesh } from '../transaction.js';
import { DOOR_PLACE, type HostedPlaceGesture } from './hosted-place.js';

const FZK = readFileSync(new URL('../../../../../public/_fixtures/AC20-FZK-Haus.ifc', import.meta.url), 'latin1');
const GROUND = 479;
/** Outer wall, 0.30 m thick, outer face at x = 12.00. */
const EXT_3 = 31470;
/** The outer wall it meets at the corner (12, 0), both ends mitred. */
const EXT_4 = 27421;
/** Interior wall: axis to (12.00, 4.25), body to x = 11.70 and y = 4.01 to 4.25. */
const INT_4 = 15042;
/** The upper storey, and the two outer walls that meet at (12, 0) there. */
const UPPER = 35065, UPPER_EXT_3 = 67828, UPPER_EXT_4 = 75347;
/** The storey itself: an element of the model that takes no door. */
const NO_HOST = GROUND;

const TOOLS = { 'door.place': 'IFCDOOR', 'window.place': 'IFCWINDOW', 'opening.place': 'IFCOPENINGELEMENT' } as const;
type Tool = keyof typeof TOOLS;
const M_PER_PX = 0.012;
const KEYS = { shiftKey: false, altKey: false };
const s = () => useViewerStore.getState();

/** A 3D pointer over `at` whose ray hits `element`, seen by a camera looking straight down. */
function pointer3d(at: Vec2, element: number, snapsTo?: number): MouseHandlerContext {
  const hit = { point: { x: at[0], y: 0.05, z: -at[1] }, expressId: toGlobalIdFromModels(s().models, MODEL_ID, element) };
  const edgeLock = { edge: null, meshExpressId: null, edgeT: 0, shouldLock: false, shouldRelease: false, isCorner: false, cornerValence: 0 };
  return {
    renderer: {
      getCanvas: () => ({ width: 1000, height: 1000, getBoundingClientRect: () => ({ width: 1000, height: 1000 }) }),
      getCamera: () => ({ unprojectToRay: (x: number, y: number) => ({ origin: { x: x * M_PER_PX, y: 50, z: -y * M_PER_PX }, direction: { x: 0, y: -1, z: 0 } }) }),
      raycastScene: () => ({ intersection: hit }),
      raycastSceneMagnetic: () => ({ snapTarget: snapsTo === undefined ? null : { type: 'vertex', position: hit.point, expressId: toGlobalIdFromModels(s().models, MODEL_ID, snapsTo) }, intersection: hit, edgeLock }),
    },
    getPickOptions: () => ({ isStreaming: false, hiddenIds: new Set(), isolatedIds: null }),
    edgeLockStateRef: { current: { edge: null, meshExpressId: null, lockStrength: 0 } },
    snapEnabledRef: { current: true }, setSnapTarget: () => {}, setEdgeLock: () => {}, clearEdgeLock: () => {},
    measureRaycastPendingRef: { current: false }, measureRaycastFrameRef: { current: null },
  } as unknown as MouseHandlerContext;
}
const click3d = (at: Vec2, element: number, keys = KEYS, snapsTo?: number) => act(() => {
  routeCommandPointer(pointer3d(at, element, snapsTo), 'down', at[0] / M_PER_PX, at[1] / M_PER_PX, keys);
});

/** The host written for the one element `tool` placed. */
function writtenHost(tool: Tool): number | undefined {
  const view = s().mutationViews.get(MODEL_ID);
  assert.ok(view, 'the click placed something');
  const placed = view.getNewEntities().filter((e) => e.type.toUpperCase() === TOOLS[tool]);
  assert.equal(placed.length, 1, `one ${TOOLS[tool]} placed`);
  return readHostedFill(s().models.get(MODEL_ID)!.ifcDataStore!, placed[0].expressId, view)?.hostId;
}
/** The wall or slab the last point snapped to. */
const snappedTo = () => getCommandRuntime().snap?.winner?.entity?.expressId;
/** The host the running tool shows with the plan cursor at `at`. */
function planHost(at: Vec2, metresPerPixel: number): number | undefined {
  act(() => { routePlanPointer('move', { local: at, metresPerPixel, mods: KEYS, snapping: true, planSources: [] }); });
  return (getCommandRuntime().gesture as HostedPlaceGesture).host?.expressId;
}

// The wall-axis source caches by edit version, across the tests of this file.
let version = 0;
async function openHouse(tool: Tool, edited: boolean, step = FZK, storeyId = GROUND): Promise<void> {
  await seedModelingSession({ step });
  useViewerStore.setState({ mutationVersion: ++version, ...(!edited && { mutationViews: new Map() }) });
  assert.ok(s().enterModelWorkspace({ modelId: MODEL_ID, storeyId }));
  s().startCommand(tool);
}

type Wall = [start: [number, number, number], end: [number, number, number], thickness: number];
/** The door tool on an otherwise empty storey with these square-ended walls; their ids. */
async function openWalls(...walls: Wall[]): Promise<number[]> {
  await seedModelingSession();
  const ids = walls.map(([Start, End, Thickness]) => {
    const added = s().addWall(MODEL_ID, STOREY, { Start, End, Thickness, Height: 3 });
    assert.ok('expressId' in added);
    return added.expressId;
  });
  useViewerStore.setState({ mutationVersion: s().mutationVersion + 1000 * ++version });
  s().startCommand('door.place');
  return ids;
}

let restoreRemesh: () => void = () => {};
beforeEach(() => { restoreRemesh = setRequestRemesh(() => {}); });
afterEach(() => {
  restoreRemesh();
  s().exitModelWorkspace();
  cleanup();
});

describe('hosted placement where walls meet (#15206)', () => {
  for (const tool of Object.keys(TOOLS) as Tool[]) for (const edited of [true, false]) {
    it(`3D ${tool} on the outer face goes into the outer wall (${edited ? 'edited' : 'freshly opened'} model)`, async () => {
      await openHouse(tool, edited);
      click3d([12, 4.28], EXT_3);
      if (edited) {
        assert.equal(snappedTo(), INT_4, 'the interior axis end is still the snap target');
        assert.deepEqual(getCommandRuntime().snap?.local, [12, 4.25], 'the marker stays where it snapped');
      }
      assert.equal(writtenHost(tool), EXT_3);
    });
  }

  it('3D: in a corner square both walls contain, the ray decides against the snap', async () => {
    const [snapped, other] = await openWalls([[0, 0, 0], [6, 0, 0], 0.4], [[0.1, 0, 0], [0.1, 5, 0], 0.4]);
    click3d([0, 0.1], other);
    assert.equal(snappedTo(), snapped);
    assert.equal(writtenHost('door.place'), other);
  });

  it('3D: a hit on something inside the outer wall that is no host, like a window, is the outer wall', async () => {
    await openHouse('door.place', true);
    click3d([11.88, 4.25], NO_HOST);
    assert.equal(snappedTo(), INT_4);
    assert.equal(writtenHost('door.place'), EXT_3);
  });

  it('3D with Alt: the room side of the outer wall, 2 cm beside the interior wall, is the outer wall', async () => {
    await openHouse('door.place', true);
    click3d([11.7, 4.27], EXT_3, { shiftKey: false, altKey: true });
    assert.equal(getCommandRuntime().snap?.winner, null, 'Alt suspends snapping');
    assert.equal(writtenHost('door.place'), EXT_3);
  });

  it('3D: a hit on something that takes no door leaves the choice to the snap', async () => {
    await openHouse('door.place', true);
    click3d([12.08, 5], NO_HOST);
    assert.equal(snappedTo(), EXT_3);
    assert.equal(writtenHost('door.place'), EXT_3);
  });

  it('plan: the wall whose body the cursor is in, at every zoom', async () => {
    await openHouse('door.place', true);
    for (const zoom of [0.005, 0.02]) {
      assert.equal(planHost([11.85, 4.25], zoom), EXT_3, `inside the outer wall at ${zoom} m/px`);
      assert.equal(planHost([11.4, 4.2], zoom), INT_4, `inside the interior wall at ${zoom} m/px`);
    }
  });

  it('plan: a snap still names the wall outside every body', async () => {
    await openHouse('door.place', true);
    assert.equal(planHost([12.08, 5], 0.02), EXT_3, '8 cm outside the wall, snapped to its axis');
    assert.equal(planHost([12.3, 5], 0.02), undefined, 'out of reach of any wall');
    assert.equal(getCommandRuntime().snap?.winner, null);
  });

  it('plan: at a mitred corner each wall is the host on its side of the mitre', async () => {
    await openHouse('door.place', true);
    assert.equal(planHost([11.95, 0.1], 0.02), EXT_3);
    const snapped = snappedTo();
    assert.equal(planHost([11.8, 0.1], 0.02), EXT_4);
    assert.equal(snappedTo(), snapped, 'one corner target on both sides, so the body decides');
  });

  it('plan: the same at a mitred corner whose walls the roof clips, on the upper storey', async () => {
    await openHouse('door.place', true, FZK, UPPER);
    const onX = planHost([11.95, 0.1], 0.02), corner = snappedTo();
    const onY = planHost([11.8, 0.1], 0.02);
    assert.equal(snappedTo(), corner, 'one corner target on both sides, so the body decides');
    assert.deepEqual([onX, onY], [UPPER_EXT_3, UPPER_EXT_4]);
  });

  it('plan: the empty triangle beside a mitred end is not in the wall, so the snap decides', async () => {
    await openHouse('door.place', true, FZK.replace(/^#27421=.*$/m, '')); // without EXT_4, which fills it
    const short = s().addWall(MODEL_ID, GROUND, { Start: [8, 0.1, 0], End: [11.7, 0.1, 0], Thickness: 0.2, Height: 2.5 });
    assert.ok('expressId' in short);
    assert.equal(planHost([11.75, 0.1], 0.01), short.expressId);
  });

  it('plan: where two bodies overlap, the snap decides', async () => {
    const [first] = await openWalls([[0, 0, 0], [6, 0, 0], 0.4], [[0.06, -3, 0], [0.06, 4, 0], 0.4]);
    // In both bodies, nearer to the other wall's axis, snapped to the end of `first`.
    assert.equal(planHost([0.04, 0.03], 0.005), first);
    assert.equal(snappedTo(), first);
  });

  it('plan: the wall the cursor is in is found, snapped to or not, however many axes are nearer', async () => {
    const [thick] = await openWalls([[0, 0, 0], [6, 0, 0], 1],
      ...[0.1, 0.3, 0.4, -0.1].map((x): Wall => [[x, -2, 0], [x, 4, 0], 0.05]),
      ...[2.6, 2.9, 3.1, 3.3].map((x): Wall => [[x, 0.5, 0], [x, 4, 0], 0.05]));
    assert.equal(planHost([0.1, 0.45], 0.05), thick);
    assert.equal(snappedTo(), thick);
    assert.equal(planHost([2.9, 0.45], 0.01), thick);
    assert.notEqual(snappedTo(), thick);
  });

  it('plan: a body that reaches far from its axis still holds the cursor', async () => {
    const [deep] = await openWalls([[0, 0, 0], [6, 0, 0], 12]);
    assert.equal(planHost([3, 5.5], 0.01), deep);
  });

  it('plan: the corner an L-shaped wall leaves empty is not in the wall, so the snap decides', async () => {
    // INT_4 with a second leg, 0.24 m thick, from its start to y = 6.25.
    const step = FZK.replace(/^#14992=.*$/m, '#14992= IFCPOLYLINE((#14984,#14986,#14988,#14990,#99990001,#99990002,#14984));\n'
      + '#99990001= IFCCARTESIANPOINT((0.24,2.));\n#99990002= IFCCARTESIANPOINT((0.,2.));');
    assert.notEqual(step, FZK);
    await openHouse('door.place', true, step);
    const other = s().addWall(MODEL_ID, GROUND, { Start: [9, 4.8, 0], End: [9, 5.6, 0], Thickness: 0.2, Height: 2.5 });
    assert.ok('expressId' in other);
    assert.equal(planHost([8.85, 5.1], 0.02), other.expressId, 'in the empty corner, 5 cm beside the other wall');
    assert.equal(snappedTo(), other.expressId);
    assert.equal(planHost([8.5, 4.1], 0.005), INT_4, 'in the L-shaped wall');
  });
});

describe('plan: a wall stored as a mesh, where walls meet (#15254)', () => {
  /** The house with the body `solid` as a triangulated mesh of these upright `rings` side by side, 2.7 m high. */
  function meshed(solid: number, rings: Vec2[][], middle?: Vec2): string {
    const points: string[] = [], triangles: string[] = [];
    const add = ([x, y]: Vec2, z: number) => points.push(`(${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)})`);
    const face = (...corners: number[]) => triangles.push(`(${corners.join(',')})`);
    // A side between two of the pieces is inside the wall.
    const shared = (a: Vec2, b: Vec2) => rings.some((ring) => ring.some((p, i) => String(p) === String(b) && String(ring[(i + 1) % ring.length]) === String(a)));
    for (const ring of rings) {
      const n = ring.length, first = points.length + 1;
      for (const z of [0, 2.7]) for (const p of ring) add(p, z);
      if (middle) add(middle, 2.7);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, [a, b, c, d] = [first + i, first + j, first + n + j, first + n + i];
        if (!shared(ring[i], ring[j])) { face(a, b, c); face(a, c, d); }
        if (middle) face(d, c, first + 2 * n);
        else if (i > 0 && j > 0) face(first + n, d, c);
        if (i > 0 && j > 0) face(first, b, a);
      }
    }
    const step = FZK.replace(new RegExp(`^#${solid}=[^;]*;`, 'm'), () => `#${solid}= IFCTRIANGULATEDFACESET(#99990001,$,.T.,(${triangles.join(',')}),$);\n`
      + `#99990001= IFCCARTESIANPOINTLIST3D((${points.join(',')}));`);
    assert.notEqual(step, FZK);
    return step;
  }

  function prism(id: number, a: number, b: number, lo: number, hi: number): string {
    const points = [0, 3].flatMap(z => [[a, lo], [b, lo], [b, hi], [a, hi]].map(([x, y]) => `(${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)})`));
    return `#${id}=IFCCARTESIANPOINTLIST3D((${points.join(',')}));
#${id + 1}=IFCTRIANGULATEDFACESET(#${id},$,.T.,((1,3,2),(1,4,3),(5,6,7),(5,7,8),
(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8)),$);`;
  }

  function twoSolids(kind: 'Tessellation' | 'SweptSolid', first: string, second: string, axis: number): string {
    return fixtureStep({}).replace(/^#133=[^;]*;/m, '#133=IFCCARTESIANPOINT((0.,0.,0.));')
      .replace(/^#136=.*?^#139=[^;]*;/ms, () => `${first}
${second}
#138=IFCSHAPEREPRESENTATION(#20,'Body','${kind}',(#137,#147));
#139=IFCPRODUCTDEFINITIONSHAPE($,$,(#138,#143));
#140=IFCCARTESIANPOINT((0.,${axis}));
#141=IFCCARTESIANPOINT((7.,${axis}));
#142=IFCPOLYLINE((#140,#141));
#143=IFCSHAPEREPRESENTATION(#20,'Axis','Curve2D',(#142));`);
  }

  for (const kind of ['SweptSolid', 'Tessellation'] as const) {
    it(`a ${kind} cavity wall keeps the cursor between its leaves despite a joining axis snap (#15561)`, async () => {
      const leaf = (id: number, y: number) => kind === 'Tessellation' ? prism(id, 0, 7, y, y + 0.1)
        : `#${id + 12}=IFCCARTESIANPOINT((3.5,${y + 0.05}));
#${id + 13}=IFCAXIS2PLACEMENT2D(#${id + 12},$);
#${id}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#${id + 13},7.,0.1);
#${id + 1}=IFCEXTRUDEDAREASOLID(#${id},#21,#134,3.);`;
      await seedModelingSession({ step: twoSolids(kind, leaf(136, 0), leaf(146, 0.2), 0.15) });
      // The joining wall stops at y = 0.20 but its axis reaches the far face at y = 0.
      const joining = s().addWall(MODEL_ID, STOREY, {
        Start: [3, 4, 0], End: [3, 0, 0], Thickness: 0.2, Height: 3, EndCut: { left: -0.2, right: -0.2 },
      });
      assert.ok('expressId' in joining);
      s().startCommand('door.place');
      const entity = { modelId: MODEL_ID, expressId: joining.expressId };
      const snap: SnapResult = { local: [3, 0], guides: [], locked: false,
        winner: { kind: 'endpoint', source: 'semantic', entity, local: [3, 0] } };
      act(() => { commandPointerMove(snap); });
      assert.equal((getCommandRuntime().gesture as HostedPlaceGesture).host?.expressId, joining.expressId);
      const plan: SnapResult = { ...snap, cursor: [3, 0.15] };
      act(() => { commandPointerMove(plan); });
      const host = (getCommandRuntime().gesture as HostedPlaceGesture).host;
      assert.equal(host?.expressId, MESH_WALL);
      assert.equal(host?.outlines?.length, 2);
      act(() => { commandPointerDown(plan); });
      assert.equal(writtenHost('door.place'), MESH_WALL);
    });
  }

  it('a door goes into the wall in the gap between two mesh prisms despite the axis snap (#15561)', async () => {
    // All corners are on the hull boundary, but neither prism covers x = 3.
    const step = twoSolids('Tessellation', prism(136, 0, 2, 0, 0.24), prism(146, 4, 7, 0, 0.24), 0.12);
    await seedModelingSession({ step });
    const other = s().addWall(MODEL_ID, STOREY, { Start: [2.1, 0.12, 0], End: [3.9, 0.12, 0], Thickness: 0.24, Height: 3 });
    assert.ok('expressId' in other);
    s().setAuthoringDims('door', { Width: 0.9 });
    s().startCommand('door.place');
    const cursor: Vec2 = [3, 0.12], entity = { modelId: MODEL_ID, expressId: MESH_WALL };
    const snap: SnapResult = { cursor, local: cursor, guides: [], locked: false,
      winner: { kind: 'edge', source: 'semantic', entity, local: cursor } };
    // A direct hit still names the mesh and proves the section reader sees its gap.
    act(() => { commandPointerMove({ ...snap, pointed: entity }); });
    const forced = getCommandRuntime();
    assert.ok(forced.ctx);
    assert.deepEqual(DOOR_PLACE.validate!(forced.gesture as HostedPlaceGesture, forced.ctx), { ok: false, reasonKey: 'hostedPlace.wallGap' });

    act(() => { commandPointerMove(snap); });
    assert.equal((getCommandRuntime().gesture as HostedPlaceGesture).host?.expressId, other.expressId);
    act(() => { commandPointerDown(snap); });
    assert.equal(writtenHost('door.place'), other.expressId);
  });

  it('a point in the middle of its top does not hand the cursor to the neighbour', async () => {
    // EXT_3 as it is, mitred at both ends.
    await openHouse('door.place', true, meshed(31444, [[[0.3, -0.3], [9.7, -0.3], [10, 0], [0, 0]]], [5, -0.15]));
    for (const zoom of [0.005, 0.02]) assert.equal(planHost([11.85, 4.25], zoom), EXT_3, `inside the mesh wall at ${zoom} m/px`);
    assert.equal(snappedTo(), INT_4, 'the interior axis end is still the snap target');
    assert.equal(planHost([11.4, 4.2], 0.02), INT_4, 'inside the interior wall');
    assert.equal(planHost([11.95, 0.1], 0.02), EXT_3, 'on its side of the mitre');
    assert.equal(planHost([11.8, 0.1], 0.02), EXT_4, 'on the other side of the mitre');
  });

  it('a T-shaped one holds the cursor in its leg, not in the corners it leaves empty', async () => {
    // INT_4 with a leg, 0.24 m thick, at x = 9.41 to 9.65 on the storey and up to y = 6.25.
    await openHouse('door.place', true, meshed(15006, [
      [[0, -0.24], [2, -0.24], [2, 0], [0, 0]],
      [[2, -0.24], [2.24, -0.24], [2.24, 0], [2, 0]],
      [[2.24, -0.24], [4.29, -0.24], [4.29, 0], [2.24, 0]],
      [[2, 0], [2.24, 0], [2.24, 2], [2, 2]],
    ]));
    const other = s().addWall(MODEL_ID, GROUND, { Start: [9.75, 5, 0], End: [10.75, 5, 0], Thickness: 0.1, Height: 2.5 });
    assert.ok('expressId' in other);
    assert.equal(planHost([9.6, 5], 0.02), INT_4, 'in the leg, beside the end of the other wall');
    assert.equal(snappedTo(), other.expressId, 'whose end is the snap target');
    assert.equal(planHost([8.5, 4.1], 0.005), INT_4, 'in the wall itself');
    assert.equal(planHost([10.2, 5.07], 0.02), other.expressId, 'in the empty corner, 2 cm beside the other wall');
  });
});

describe('an opening beside a wall that stands on a slab (#15206)', () => {
  async function openSlabAndWall(): Promise<{ slab: number; wall: number }> {
    await seedModelingSession();
    const slab = s().addSlab(MODEL_ID, STOREY, {
      Profile: 'polygon', OuterCurve: [[0, 0], [5, 0], [5, 4], [0, 4]], Thickness: 0.2, ExtrudedDirection: [0, 0, -1],
    });
    const wall = s().addWall(MODEL_ID, STOREY, { Start: [0, 2, 0], End: [5, 2, 0], Thickness: 0.2, Height: 2.5 });
    assert.ok('expressId' in slab && 'expressId' in wall);
    useViewerStore.setState({ mutationVersion: s().mutationVersion + 1000 * ++version });
    s().startCommand('opening.place');
    return { slab: slab.expressId, wall: wall.expressId };
  }

  it('3D: a hit on the slab cuts the slab, though the point snaps to the wall', async () => {
    const { slab, wall } = await openSlabAndWall();
    click3d([1.5, 2.14], slab);
    assert.equal(snappedTo(), wall);
    assert.equal(writtenHost('opening.place'), slab);
  });

  it('3D: a snapped slab wins over the wall the ray hit (#9296)', async () => {
    const { slab, wall } = await openSlabAndWall();
    click3d([1.5, 2.1], wall, KEYS, slab);
    assert.equal(snappedTo(), slab);
    assert.equal(writtenHost('opening.place'), slab);
  });

  it('3D: a hit on the wall cuts the wall', async () => {
    const { wall } = await openSlabAndWall();
    click3d([1.5, 2.1], wall);
    assert.equal(writtenHost('opening.place'), wall);
  });

  it('plan: the cursor in the wall is the wall, beside it the slab', async () => {
    const { slab, wall } = await openSlabAndWall();
    assert.equal(planHost([1.5, 2.05], 0.005), wall);
    assert.equal(planHost([1.5, 3], 0.005), slab);
  });
});
