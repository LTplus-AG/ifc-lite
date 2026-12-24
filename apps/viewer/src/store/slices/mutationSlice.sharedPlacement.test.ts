/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reproduces shared placement-record corruption when moving, positioning or
 * rotating one element via `translateEntity`, `setEntityPosition`, or
 * `rotateEntity` while another element shares its `IfcCartesianPoint`,
 * `IfcDirection`, `IfcAxis2Placement3D`, or `IfcLocalPlacement`.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { resolvePlacementChain, resolveRotationState } from '@/lib/placement-edit.js';
import { useViewerStore } from '@/store';
import { WALL, WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';

const WALL_B = 90;
const store = () => useViewerStore.getState();

function appendSecondWall(step: string, records: string): string {
  return step
    .replace('(#50),#40);', '(#50,#90),#40);')
    .replace('ENDSEC;\nEND-ISO', `${records}\nENDSEC;\nEND-ISO`);
}

const SHARED_POINT = (step: string) => appendSecondWall(step, [
  "#90=IFCWALL('4cUkl32yn9qRSPvBJVyWYq',$,'W2',$,$,#91,$,$,.STANDARD.);",
  '#91=IFCLOCALPLACEMENT(#41,#92);',
  '#92=IFCAXIS2PLACEMENT3D(#53,#94,#95);',
  '#94=IFCDIRECTION((0.,0.,1.));',
  '#95=IFCDIRECTION((1.,0.,0.));',
].join('\n'));

const SHARED_DIRECTION = (step: string) => appendSecondWall(step, [
  "#90=IFCWALL('4cUkl32yn9qRSPvBJVyWYq',$,'W2',$,$,#91,$,$,.STANDARD.);",
  '#91=IFCLOCALPLACEMENT(#41,#92);',
  '#92=IFCAXIS2PLACEMENT3D(#93,#94,#55);',
  '#93=IFCCARTESIANPOINT((10.,1.,0.));',
  '#94=IFCDIRECTION((0.,0.,1.));',
].join('\n'));

const SHARED_IMPLICIT_AXIS = (step: string) => appendSecondWall(
  step.replace('#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);', '#52=IFCAXIS2PLACEMENT3D(#53,$,$);'),
  [
    "#90=IFCWALL('4cUkl32yn9qRSPvBJVyWYq',$,'W2',$,$,#91,$,$,.STANDARD.);",
    '#91=IFCLOCALPLACEMENT(#41,#52);',
  ].join('\n'),
);

const SHARED_LOCAL_PLACEMENT = (step: string) => appendSecondWall(
  step,
  "#90=IFCWALL('4cUkl32yn9qRSPvBJVyWYq',$,'W2',$,$,#51,$,$,.STANDARD.);",
);

function assertVecClose(actual: readonly number[] | undefined | null, expected: readonly number[], label: string): void {
  assert.ok(actual, `${label}: missing vector`);
  expected.forEach((value, i) => {
    assert.ok(Math.abs(actual[i] - value) < 1e-9, `${label}: [${actual.join(', ')}] != [${expected.join(', ')}]`);
  });
}

async function exportedPlacements() {
  const model = store().models.get(WALL_MODEL)!;
  const view = store().mutationViews.get(WALL_MODEL)!;
  const { content } = new StepExporter(model.ifcDataStore!, view).export({ schema: 'IFC4', applyMutations: true });
  const buffer = content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength) as ArrayBuffer;
  const reparsed = await new IfcParser().parseColumnar(buffer, { disableWorkerScan: true });
  const freshView = new MutablePropertyView(reparsed.properties || null, 'exported');
  const freshEditor = new StoreEditor(reparsed, freshView);
  return {
    positionOf: (id: number) => resolvePlacementChain(reparsed, freshView, freshEditor, id)?.coordinates,
    rotationOf: (id: number) => resolveRotationState(reparsed, freshView, freshEditor, id),
  };
}

describe('shared placement ownership in viewer placement actions', () => {
  it('translateEntity does not move a second element sharing IfcCartesianPoint', async () => {
    await seedRectangleWall(WALL_UNITS[0].unit, WALL_UNITS[0].scale, SHARED_POINT);

    const result = store().translateEntity(WALL_MODEL, WALL, [1, 0, 0]);
    const saved = await exportedPlacements();

    assertVecClose(store().readEntityPosition(WALL_MODEL, WALL_B), [2, 1, 0], 'live second wall');
    assertVecClose(saved.positionOf(WALL_B), [2, 1, 0], 'exported second wall');
    if (result.ok) {
      assertVecClose(store().readEntityPosition(WALL_MODEL, WALL), [3, 1, 0], 'live moved wall');
      assertVecClose(saved.positionOf(WALL), [3, 1, 0], 'exported moved wall');
    } else {
      assertVecClose(saved.positionOf(WALL), [2, 1, 0], 'refused wall stays in place');
    }
  });

  it('setEntityPosition does not move a second element sharing IfcCartesianPoint', async () => {
    await seedRectangleWall(WALL_UNITS[0].unit, WALL_UNITS[0].scale, SHARED_POINT);

    const result = store().setEntityPosition(WALL_MODEL, WALL, [5, 1, 0]);
    const saved = await exportedPlacements();

    assertVecClose(store().readEntityPosition(WALL_MODEL, WALL_B), [2, 1, 0], 'live second wall');
    assertVecClose(saved.positionOf(WALL_B), [2, 1, 0], 'exported second wall');
    if (result.ok) {
      assertVecClose(store().readEntityPosition(WALL_MODEL, WALL), [5, 1, 0], 'live positioned wall');
      assertVecClose(saved.positionOf(WALL), [5, 1, 0], 'exported positioned wall');
    } else {
      assertVecClose(saved.positionOf(WALL), [2, 1, 0], 'refused wall stays in place');
    }
  });

  it('rotateEntity does not turn a second element sharing IfcDirection', async () => {
    await seedRectangleWall(WALL_UNITS[0].unit, WALL_UNITS[0].scale, SHARED_DIRECTION);

    const result = store().rotateEntity(WALL_MODEL, WALL, Math.PI / 2);
    const saved = await exportedPlacements();

    assertVecClose(store().readEntityRotation(WALL_MODEL, WALL_B)?.refDirection, [1, 0, 0], 'live second wall refDirection');
    assertVecClose(saved.rotationOf(WALL_B)?.refDirection, [1, 0, 0], 'exported second wall refDirection');
    if (result.ok) {
      assertVecClose(store().readEntityRotation(WALL_MODEL, WALL)?.refDirection, [0, 1, 0], 'live rotated wall');
      assertVecClose(saved.rotationOf(WALL)?.refDirection, [0, 1, 0], 'exported rotated wall');
    } else {
      assertVecClose(saved.rotationOf(WALL)?.refDirection, [1, 0, 0], 'refused wall stays unrotated');
    }
  });

  it('rotateEntity does not turn a second element sharing an implicit IfcAxis2Placement3D', async () => {
    await seedRectangleWall(WALL_UNITS[0].unit, WALL_UNITS[0].scale, SHARED_IMPLICIT_AXIS);

    const result = store().rotateEntity(WALL_MODEL, WALL, Math.PI / 2);
    const saved = await exportedPlacements();

    assertVecClose(store().readEntityRotation(WALL_MODEL, WALL_B)?.refDirection, [1, 0, 0], 'live second wall refDirection');
    assertVecClose(saved.rotationOf(WALL_B)?.refDirection, [1, 0, 0], 'exported second wall refDirection');
    if (result.ok) {
      assertVecClose(store().readEntityRotation(WALL_MODEL, WALL)?.refDirection, [0, 1, 0], 'live rotated wall');
      assertVecClose(saved.rotationOf(WALL)?.refDirection, [0, 1, 0], 'exported rotated wall');
    } else {
      assertVecClose(saved.rotationOf(WALL)?.refDirection, [1, 0, 0], 'refused wall stays unrotated');
    }
  });

  it('translateEntity and rotateEntity do not move or turn a second element sharing IfcLocalPlacement', async () => {
    await seedRectangleWall(WALL_UNITS[0].unit, WALL_UNITS[0].scale, SHARED_LOCAL_PLACEMENT);

    const moved = store().translateEntity(WALL_MODEL, WALL, [1, 0, 0]);
    const rotated = store().rotateEntity(WALL_MODEL, WALL, Math.PI / 2);
    const saved = await exportedPlacements();

    assertVecClose(store().readEntityPosition(WALL_MODEL, WALL_B), [2, 1, 0], 'live second wall position');
    assertVecClose(saved.positionOf(WALL_B), [2, 1, 0], 'exported second wall position');
    assertVecClose(store().readEntityRotation(WALL_MODEL, WALL_B)?.refDirection, [1, 0, 0], 'live second wall refDirection');
    assertVecClose(saved.rotationOf(WALL_B)?.refDirection, [1, 0, 0], 'exported second wall refDirection');
    assert.equal(moved.ok, false, 'shared IfcLocalPlacement move should be refused');
    assert.equal(rotated.ok, false, 'shared IfcLocalPlacement rotate should be refused');
  });
});
