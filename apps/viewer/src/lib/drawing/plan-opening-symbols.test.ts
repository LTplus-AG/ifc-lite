/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12672: the plan-symbol step rides the cut's own geometry pass (no second
 * read of the source), keeps the body for tags, snapping and caps, and a door
 * with an authored plan symbol keeps it, matched in the store it came from.
 */

import { beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSectionConfig, withoutSymbolizedBodies, type Drawing2D, type DrawingMeshSource } from '@ifc-lite/drawing-2d';
import type { MeshData } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { planOpeningSymbols } from './plan-opening-symbols';

const STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCDOOR('0Door00000000000000010',$,'Right',$,$,$,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_RIGHT.,$);
#11=IFCWINDOW('0Window000000000000011',$,'Unstated',$,$,$,$,$,2.1,0.9,.WINDOW.,$,$);
ENDSEC;
END-ISO-10303-21;`;

/** A 0.9 x 2.1 x 0.1 door at x = 1, local X along the wall (the wasm shape). */
function door(expressId = 10, ifcType = 'IfcDoor'): MeshData {
  const [x0, y0, z0, x1, y1, z1] = [1, 0, 0.1, 1.9, 2.1, 0.2];
  const positions = new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2]);
  return { expressId, ifcType, modelIndex: 0, positions, normals: new Float32Array(positions.length), indices, color: [0.5, 0.5, 0.5, 1],
    localToWorld: [1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0.2, 0, 0, 0, 1] } as MeshData;
}

/** A finished plan holding the door's cut body. */
const cutPlan = (config: ReturnType<typeof createSectionConfig>): Drawing2D => ({
  config,
  lines: [{ line: { start: { x: 1, y: 0 }, end: { x: 1.9, y: 0 } }, category: 'cut', visibility: 'visible', entityId: 10, ifcType: 'IfcDoor', modelIndex: 0 }],
  cutPolygons: [], projectionPolygons: [],
  bounds: { min: { x: 1, y: 0 }, max: { x: 1.9, y: 0.1 } },
  stats: { cutLineCount: 1, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 12, processingTimeMs: 0 },
} as unknown as Drawing2D);

beforeEach(async () => {
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  useViewerStore.setState({ ifcDataStore: await new IfcParser().parseColumnar(new TextEncoder().encode(STEP).buffer, { disableWorkerScan: true }) });
});

async function cut(config: ReturnType<typeof createSectionConfig>, mesh = door()): Promise<{ plan: ReturnType<typeof planOpeningSymbols>; reads: number }> {
  let reads = 0;
  const source: DrawingMeshSource = { async *pass() { reads++; yield [mesh]; } };
  const plan = planOpeningSymbols(config);
  for await (const _batch of plan.tee(source).pass('geometry')) { /* the cutter consumes it */ }
  return { plan, reads };
}

const none = { store: null, entities: new Set<number>() };

it('collects the openings from the cut pass itself and draws the door as its swing (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const { plan, reads } = await cut(config);
  assert.equal(reads, 1, 'the source is read once, by the cut');
  const drawing = plan.attach(cutPlan(config), none);
  assert.deepEqual(drawing.planSymbols?.map((s) => s.entityId), [10]);
  assert.equal(drawing.lines.length, 1, 'the body stays for tags, snapping and the 3D cap');
  assert.equal(withoutSymbolizedBodies(drawing).lines.length, 0, 'renderers draw the swing instead of the body');
  assert.ok(drawing.bounds.max.y - drawing.bounds.min.y > 0.5, 'the bounds hold the swing');
});

it('keeps an authored door symbol instead of generating one, matched in its own store (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const { plan } = await cut(config);
  const original = cutPlan(config);
  const store = useViewerStore.getState().ifcDataStore;
  assert.equal(plan.attach(original, { store, entities: new Set([10]) }), original);
  // The same local id authored in another model's store says nothing about this door.
  const elsewhere = plan.attach(original, { store: { ...store! }, entities: new Set([10]) });
  assert.deepEqual(elsewhere.planSymbols?.map((s) => s.entityId), [10]);
});

it('frames a window that states no partitioning, as the headless plan does (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const { plan } = await cut(config, door(11, 'IfcWindow'));
  const drawing = plan.attach(cutPlan(config), none);
  assert.deepEqual(drawing.planSymbols?.map((s) => [s.entityId, s.kind]), [[11, 'window']]);
});
