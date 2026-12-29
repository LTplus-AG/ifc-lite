/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { generateIfcGuid } from '@ifc-lite/encoding';
import { expect, it } from 'vitest';
import { alignElementsInStore } from './element-align.js';
import { transformElementsInStore, type StoreyTransformOp } from './element-transform-edit.js';
import { addHostedDoorToStore } from './hosted-fill.js';
import { resolveHostAnchor } from './resolve-host.js';
import { readElementTransformPlacement } from './element-transform-plan.js';
import { readAttributes, resolvePlacementChain } from './edit/placement-core.js';
import { resolveRotationState } from './edit/placement-rotate.js';
import { addWallToStore } from './wall.js';
import { newStorey } from './wall-join-mesh.oracle.js';
import { joinWallsInStore, resolveWallJoinAnchor } from './wall-join-edit.js';
import { generateSpacesFromWalls } from './generate-spaces.js';
import { roomChainInStore } from './room-store.js';
import { addRoofToStore } from './roof.js';
import { setTopConstraintInStore } from './storey/storey-top-constraint.js';
import { ROOF_ATTACHMENT } from './edit/wall-base-solid.js';
import type { PlanBox } from './align-boxes.js';

async function setup() {
  const { store, view, editor, anchor, storeyId } = await newStorey();
  const input = { dataStore: store, view, editor, storeyOf: () => storeyId };
  const wall = (Start: [number, number, number], End: [number, number, number]) =>
    addWallToStore(editor, anchor, { Start, End, Thickness: 0.2, Height: 3, Axis: true }).wallId;
  const placement = (id: number) => resolvePlacementChain(store, view, editor, id)!;
  const furniture = (parent: number, priorPoint?: number, priorDirection?: number) => {
    const point = priorPoint ?? editor.addEntity('IfcCartesianPoint', [[1, 0, 0]]).expressId;
    const axis = editor.addEntity('IfcAxis2Placement3D', [`#${point}`, null, priorDirection ? `#${priorDirection}` : null]).expressId;
    const local = editor.addEntity('IfcLocalPlacement', [`#${parent}`, `#${axis}`]).expressId;
    const item = editor.addEntity('IfcFurniture', [generateIfcGuid(), null, 'Shelf', null, null, `#${local}`]).expressId;
    editor.addEntity('IfcRelContainedInSpatialStructure', [generateIfcGuid(), null, null, null, [`#${item}`], `#${storeyId}`]);
    return { item, local };
  };
  const snapshot = () => structuredClone({ journal: view.getMutations(), entities: view.getNewEntities(), next: view.peekNextExpressId() });
  return { ...input, store, storeyId, anchor, wall, placement, furniture, snapshot };
}

const box = (x: number): PlanBox => ({ min: [x, 0], max: [x + 2, 3], z0: 0, z1: 3 });
const move: StoreyTransformOp = { kind: 'move', delta: [1, 0] };

const operations: StoreyTransformOp[] = [move, { kind: 'rotate', pivot: [0, 0], angle: Math.PI / 2 }];
for (const op of operations) {
  it(`keeps a shared writable child placement leaf still when the parent would ${op.kind} (#14992)`, async () => {
    const s = await setup(), wall = s.wall([1, 0, 0], [5, 0, 0]);
    const { localPlacementId, axisPlacementId, cartesianPointId } = s.placement(wall);
    if (op.kind === 'move') s.furniture(localPlacementId, cartesianPointId);
    else {
      const direction = s.editor.addEntity('IfcDirection', [[1, 0, 0]]).expressId;
      s.editor.setPositionalAttribute(axisPlacementId, 2, `#${direction}`);
      s.furniture(localPlacementId, undefined, direction);
    }
    const before = s.snapshot();
    expect(() => transformElementsInStore({ ...s, selected: [wall], op })).toThrow(/placement|shares/i);
    expect(s.snapshot()).toEqual(before);
  });
}

it('shared Align refuses a reference on the wall it would move (#14992)', async () => {
  const s = await setup(), wall = s.wall([2, 0, 0], [6, 0, 0]);
  const { item: reference } = s.furniture(s.placement(wall).localPlacementId);
  const before = s.snapshot();
  expect(() => alignElementsInStore(s, { reference, targets: [wall], mode: 'left' }, new Map([[wall, box(2)], [reference, box(5)]]))).toThrow(/placement|reference/i);
  expect(s.snapshot()).toEqual(before);
});

it('refuses to move an inherited wall and opening while leaving its storey-placed door behind (#14992)', async () => {
  const s = await setup(), wall = s.wall([2, 0, 0], [6, 0, 0]);
  const storey = s.anchor.storeyPlacementId;
  const door = addHostedDoorToStore(s.editor, resolveHostAnchor(s.store, wall, s.view), { Offset: 2, Width: 0.9, Height: 2.1 });
  const { item: carrier, local } = s.furniture(storey);
  s.editor.setPositionalAttribute(s.placement(wall).localPlacementId, 0, `#${local}`);
  s.editor.setPositionalAttribute(door.placementId, 0, `#${storey}`);
  const before = s.snapshot();
  expect(() => transformElementsInStore({ ...s, selected: [carrier], op: move })).toThrow(/placement|opening/i);
  expect(s.snapshot()).toEqual(before);
});

it('refuses Align when its inherited wall would break a join with another target (#14992)', async () => {
  const s = await setup();
  const carrier = s.wall([0, 0, 0], [4, 0, 0]);
  const attached = s.wall([0, 10, 0], [4, 10, 0]), other = s.wall([4, 10, 0], [4, 14, 0]);
  joinWallsInStore(s.editor, s.store, resolveWallJoinAnchor(s.store, s.view), attached, other);
  s.editor.setPositionalAttribute(s.placement(attached).localPlacementId, 0, `#${s.placement(carrier).localPlacementId}`);
  const { item: reference } = s.furniture(s.anchor.storeyPlacementId);
  const before = s.snapshot();
  const boxes = new Map([[carrier, box(0)], [other, box(-1)], [reference, box(1)]]);
  expect(() => alignElementsInStore(s, { reference, targets: [carrier, other], mode: 'left' }, boxes)).toThrow(/placement|join/i);
  expect(s.snapshot()).toEqual(before);
});

it('keeps the existing refusal for an isolated opening carrying a fill (#14992)', async () => {
  const s = await setup(), wall = s.wall([2, 0, 0], [6, 0, 0]);
  const door = addHostedDoorToStore(s.editor, resolveHostAnchor(s.store, wall, s.view), { Offset: 2, Width: 0.9, Height: 2.1 });
  const opening = door.opening.openingId;
  s.editor.setPositionalAttribute(door.placementId, 0, `#${s.placement(opening).localPlacementId}`);
  const before = s.snapshot();
  expect(() => transformElementsInStore({ ...s, selected: [opening], op: move })).toThrow(/placement|opening/i);
  expect(s.snapshot()).toEqual(before);
});

function placeUnderAssembly(s: Awaited<ReturnType<typeof setup>>, children: readonly number[]): number {
  const point = s.editor.addEntity('IfcCartesianPoint', [[0, 0, 0]]).expressId;
  const axis = s.editor.addEntity('IfcAxis2Placement3D', [`#${point}`]).expressId;
  const local = s.editor.addEntity('IfcLocalPlacement', [`#${s.anchor.storeyPlacementId}`, `#${axis}`]).expressId;
  const assembly = s.editor.addEntity('IfcElementAssembly', [generateIfcGuid(), null, 'Assembly', null, null, `#${local}`]).expressId;
  s.editor.addEntity('IfcRelContainedInSpatialStructure', [generateIfcGuid(), null, null, null, [`#${assembly}`], `#${s.storeyId}`]);
  for (const child of children) s.editor.setPositionalAttribute(s.placement(child).localPlacementId, 0, `#${local}`);
  return assembly;
}

for (const command of ['Move', 'Rotate', 'Align'] as const) {
  it(`${command} carries an assembly's wall, cut, door and nested fitting once (#14992)`, async () => {
    const s = await setup(), wall = s.wall([2, 0, 0], [6, 0, 0]);
    const door = addHostedDoorToStore(s.editor, resolveHostAnchor(s.store, wall, s.view), { Offset: 2, Width: 0.9, Height: 2.1 });
    const { item: fitting } = s.furniture(door.placementId);
    const assembly = placeUnderAssembly(s, [wall]);
    const children = [wall, door.opening.openingId, door.fillingId, fitting];
    const localPoints = () => children.map(id => [...s.placement(id).coordinates]);
    const before = localPoints();
    const { item: reference } = s.furniture(s.anchor.storeyPlacementId);
    const result = command === 'Align'
      ? alignElementsInStore(s, { reference, targets: [assembly], mode: 'left' }, new Map([[assembly, box(0)], [reference, box(1)]]))
      : transformElementsInStore({ ...s, selected: [assembly], op: command === 'Rotate' ? operations[1] : move });
    expect(localPoints()).toEqual(before);
    const moved = readElementTransformPlacement(s, wall, s.storeyId);
    if ('reason' in moved) throw new Error(moved.reason);
    expect(moved.origin[0]).toBeCloseTo(command === 'Rotate' ? 0 : 3);
    expect(moved.origin[1]).toBeCloseTo(command === 'Rotate' ? 2 : 0);
    expect(new Set(result.remesh)).toEqual(new Set([assembly, ...children]));
  });
}

it('Align cannot send a wall and the filling on another assembly in different directions (#14992)', async () => {
  const s = await setup(), wall = s.wall([2, 0, 0], [6, 0, 0]);
  const door = addHostedDoorToStore(s.editor, resolveHostAnchor(s.store, wall, s.view), { Offset: 2, Width: 0.9, Height: 2.1 });
  const first = placeUnderAssembly(s, [wall]), second = placeUnderAssembly(s, [door.fillingId]);
  const { item: reference } = s.furniture(s.anchor.storeyPlacementId);
  const before = s.snapshot();
  const boxes = new Map([[first, box(0)], [second, box(2)], [reference, box(1)]]);
  expect(() => alignElementsInStore(s, { reference, targets: [first, second], mode: 'left' }, boxes))
    .toThrow('Hosted Align targets require incompatible translations');
  expect(s.snapshot()).toEqual(before);
});

async function assemblyAndStoreyDoor() {
  const s = await setup(), wall = s.wall([2, 0, 0], [6, 0, 0]);
  const door = addHostedDoorToStore(s.editor, resolveHostAnchor(s.store, wall, s.view), { Offset: 2, Width: 0.9, Height: 2.1 });
  const assembly = placeUnderAssembly(s, [wall]);
  s.editor.setPositionalAttribute(door.placementId, 0, `#${s.anchor.storeyPlacementId}`);
  const { item: reference } = s.furniture(s.anchor.storeyPlacementId);
  const align = (doorX: number) => alignElementsInStore(s, { reference, targets: [assembly, door.fillingId], mode: 'left' },
    new Map([[assembly, box(0)], [door.fillingId, box(doorX)], [reference, box(1)]]));
  return { s, align, reference, moved: [assembly, wall, door.opening.openingId, door.fillingId] };
}

it('Align refuses opposite shifts for a carried opening and its storey-placed door before writing (#14992)', async () => {
  const { s, align } = await assemblyAndStoreyDoor();
  const before = s.snapshot();
  expect(() => align(2)).toThrow('Hosted Align targets require incompatible translations');
  expect(s.snapshot()).toEqual(before);
});

it('Align moves a carried opening and its storey-placed door once for matching shifts (#14992)', async () => {
  const { s, align, reference, moved } = await assemblyAndStoreyDoor();
  const x = (id: number) => {
    const placement = readElementTransformPlacement(s, id, s.storeyId);
    if ('reason' in placement) throw new Error(placement.reason);
    return placement.origin[0];
  };
  const before = moved.map(x), fixed = x(reference);
  const result = align(0);
  moved.forEach((id, i) => expect(x(id)).toBeCloseTo(before[i] + 1));
  expect(x(reference)).toBeCloseTo(fixed);
  expect(new Set(result.remesh)).toEqual(new Set(moved));
});

it.each(['IfcWall', 'IfcWallElementedCase'] as const)('refits a generated room after its %s walls move with their assembly (#14992)', async type => {
  const s = await setup();
  const corners: [number, number, number][] = [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]];
  const walls = corners.map((corner, i) => s.wall(corner, corners[(i + 1) % corners.length]));
  if (type !== 'IfcWall') for (const wall of walls) s.editor.setEntityType(wall, type);
  const assembly = placeUnderAssembly(s, walls);
  const room = generateSpacesFromWalls(s.editor, s.store, s.storeyId, {}, s.view).emitted[0].result.spaceId;
  const outline = () => {
    const result = roomChainInStore(s.store, s.editor, room);
    if (!result.ok) throw new Error(result.reason);
    return result.chain.footprint;
  };
  const bounds = () => {
    const xs = outline().map(([x]) => x);
    return [Math.min(...xs), Math.max(...xs)] as const;
  };
  const before = bounds();
  expect(before[0]).toBeCloseTo(0.1);
  expect(before[1]).toBeCloseTo(5.9);
  const result = transformElementsInStore({ ...s, selected: [assembly], op: { kind: 'move', delta: [2, 0] } });
  const after = bounds();
  expect(after[0], 'the generated room outline follows its carried walls').toBeCloseTo(2.1);
  expect(after[1]).toBeCloseTo(7.9);
  expect(result.remesh).toEqual(expect.arrayContaining([assembly, ...walls, room]));
  expect(result.notices).toEqual([]);
});

it('refits a wall cut after its pitched roof moves with an assembly (#14992)', async () => {
  const s = await setup();
  const roof = addRoofToStore(s.editor, s.anchor, { Position: [0, 0, 4], Width: 10, Depth: 8, Thickness: 0.25,
    EdgeSlopes: [Math.PI / 6, 0, Math.PI / 6, 0], Overhang: 0.5 }).roofId;
  const wall = s.wall([5, 1, 0], [5, 7, 0]);
  const assembly = placeUnderAssembly(s, [roof]);
  setTopConstraintInStore(s.store, s.editor, wall, { kind: 'roof', roofId: roof });
  const signature = () => s.view.getPropertyValue(wall, ROOF_ATTACHMENT, 'Signature');
  const before = signature();
  expect(typeof before).toBe('string');

  const result = transformElementsInStore({ ...s, selected: [assembly], op: { kind: 'move', delta: [0, 1] } });
  const after = signature();
  expect(after, 'the cut planes follow the carried roof').not.toBe(before);
  expect(result.remesh).toEqual(expect.arrayContaining([assembly, roof, wall]));
  setTopConstraintInStore(s.store, s.editor, wall, { kind: 'roof', roofId: roof });
  expect(signature(), 'a direct refit agrees with the stored cut').toBe(after);

  const beforeRefusal = s.snapshot();
  expect(() => transformElementsInStore({ ...s, selected: [assembly], op: { kind: 'move', delta: [0, 20] } }))
    .toThrow(/does not cover/);
  expect(s.snapshot(), 'a roof that leaves its wall uncovered rolls back the move').toEqual(beforeRefusal);
});

it.each(['Move', 'Align'] as const)('%s carries a shelf whose direction is shared with its wall (#14992)', async command => {
  const s = await setup(), wall = s.wall([0, 0, 0], [4, 0, 0]);
  const { localPlacementId, axisPlacementId } = s.placement(wall);
  const direction = s.editor.addEntity('IfcDirection', [[1, 0, 0]]).expressId;
  s.editor.setPositionalAttribute(axisPlacementId, 2, `#${direction}`);
  const { item: shelf } = s.furniture(localPlacementId, undefined, direction);
  const { item: reference } = s.furniture(s.anchor.storeyPlacementId);
  const result = command === 'Move'
    ? transformElementsInStore({ ...s, selected: [wall], op: move })
    : alignElementsInStore(s, { reference, targets: [wall], mode: 'left' }, new Map([[wall, box(0)], [reference, box(1)]]));
  expect(result.remesh).toEqual(expect.arrayContaining([wall, shelf]));
  expect(readElementTransformPlacement(s, shelf, s.storeyId)).toMatchObject({ origin: [2, 0] });
  expect(readAttributes(s.store, s.view, s.editor, direction)).toEqual([[1, 0, 0]]);
});

it('rotates a placement-only shelf with its wall about the same pivot (#14992)', async () => {
  const s = await setup(), wall = s.wall([2, 0, 0], [6, 0, 0]);
  const { item: shelf } = s.furniture(s.placement(wall).localPlacementId);
  const result = transformElementsInStore({ ...s, selected: [wall], op: { kind: 'rotate', pivot: [0, 0], angle: Math.PI / 2 } });
  expect(result.remesh).toEqual(expect.arrayContaining([wall, shelf]));
  const moved = readElementTransformPlacement(s, shelf, s.storeyId);
  if ('reason' in moved) throw new Error(moved.reason);
  expect(moved.origin[0]).toBeCloseTo(0);
  expect(moved.origin[1]).toBeCloseTo(3);
});

it('turns a wall and its selected shelf once when they share a writable direction (#14992)', async () => {
  const s = await setup(), wall = s.wall([0, 0, 0], [4, 0, 0]);
  const { localPlacementId, axisPlacementId } = s.placement(wall);
  const direction = s.editor.addEntity('IfcDirection', [[1, 0, 0]]).expressId;
  s.editor.setPositionalAttribute(axisPlacementId, 2, `#${direction}`);
  const { item: shelf } = s.furniture(localPlacementId, undefined, direction);
  const result = transformElementsInStore({ ...s, selected: [wall, shelf], op: operations[1] });
  expect(result.remesh).toEqual(expect.arrayContaining([wall, shelf]));
  expect(readAttributes(s.store, s.view, s.editor, direction), 'the shared direction record is unchanged').toEqual([[1, 0, 0]]);
  const rotation = (id: number) => resolveRotationState(s.store, s.view, s.editor, id)!;
  expect(rotation(wall).refDirectionId, 'the wall turns on its own copy').not.toBe(direction);
  expect(rotation(wall).yawZ).toBeCloseTo(Math.PI / 2);
  // The shelf inherits the turn from the wall, so its own direction must not turn again.
  expect(rotation(shelf)).toMatchObject({ refDirectionId: direction, yawZ: 0 });
  const moved = readElementTransformPlacement(s, shelf, s.storeyId);
  if ('reason' in moved) throw new Error(moved.reason);
  expect(moved.parent.axis[0]).toBeCloseTo(0);
  expect(moved.parent.axis[1]).toBeCloseTo(1);
  expect(moved.origin[0]).toBeCloseTo(0);
  expect(moved.origin[1]).toBeCloseTo(1);
});
