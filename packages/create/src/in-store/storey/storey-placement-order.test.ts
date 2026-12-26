/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Red tests for #15348 Part 2: `packages/create` storey ordering, neighbour
 * lookup, floor-height planning, and top-constraint writes currently order
 * and measure storeys by `IfcBuildingStorey.Elevation` instead of composed
 * placement-chain Z.
 */

import { describe, expect, it } from 'vitest';
import { StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import * as create from '../../index.js';
import { addOrdinaryElementInStore } from '../ordinary-element.js';
import { addStairToStore } from '../stair.js';
import { resolveSpatialAnchor } from '../resolve-anchor.js';
import { readAttachedTop } from './storey-attached.js';
import { applyNewElementTop } from './storey-top-constraint.js';
import { parse, session, type Session } from '../__test__/storey-fixtures.oracle.js';

const {
  addStoreyInStore,
  applyStoreyLevelEdit,
  planStoreyLevelEdit,
  readStoreyInventory,
  readTopAttachment,
  setTopConstraintInStore,
  suggestStorey,
  summarizeStoreys,
} = create;

const stepNum = (n: number): string => (Number.isInteger(n) ? `${n}.` : String(n));

interface StoreySpec {
  id: number;
  guid: string;
  name: string;
  storeyZ: number | null; // null => unplaced ($)
  elevation: number;
}

interface BuildingSpec {
  id: number;
  guid: string;
  name: string;
  buildingZ: number;
  storeys: readonly StoreySpec[];
}

function makeStep(
  buildings: readonly BuildingSpec[],
  extraLines: readonly string[] = [],
  unitPrefix: '$' | '.MILLI.' = '$',
): string {
  const lines = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('storeys.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#3),#4);",
    `#2=IFCSIUNIT(*,.LENGTHUNIT.,${unitPrefix},.METRE.);`,
    "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
    '#4=IFCUNITASSIGNMENT((#2));',
    '#5=IFCCARTESIANPOINT((0.,0.,0.));',
    '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
    '#7=IFCLOCALPLACEMENT($,#6);',
    "#8=IFCSITE('0000000000000000000002',$,'Site',$,$,#7,$,$,.ELEMENT.,$,$,$,$,$);",
    "#14=IFCRELAGGREGATES('0000000000000000000004',$,$,$,#1,(#8));",
  ];
  let nextId = 200;
  for (const b of buildings) {
    const bPt = ++nextId, bAx = ++nextId, bLp = ++nextId;
    lines.push(
      `#${bPt}=IFCCARTESIANPOINT((0.,0.,${stepNum(b.buildingZ)}));`,
      `#${bAx}=IFCAXIS2PLACEMENT3D(#${bPt},$,$);`,
      `#${bLp}=IFCLOCALPLACEMENT(#7,#${bAx});`,
      `#${b.id}=IFCBUILDING('${b.guid}',$,'${b.name}',$,$,#${bLp},$,$,.ELEMENT.,$,$,$);`,
    );
    for (const s of b.storeys) {
      let pRef = '$';
      if (s.storeyZ !== null) {
        const pt = ++nextId, ax = ++nextId, lp = ++nextId;
        lines.push(
          `#${pt}=IFCCARTESIANPOINT((0.,0.,${stepNum(s.storeyZ)}));`,
          `#${ax}=IFCAXIS2PLACEMENT3D(#${pt},$,$);`,
          `#${lp}=IFCLOCALPLACEMENT(#${bLp},#${ax});`,
        );
        pRef = `#${lp}`;
      }
      lines.push(`#${s.id}=IFCBUILDINGSTOREY('${s.guid}',$,'${s.name}',$,$,${pRef},$,$,.ELEMENT.,${stepNum(s.elevation)});`);
    }
    const relId = ++nextId;
    lines.push(`#${relId}=IFCRELAGGREGATES('00000000000000000${relId}',$,$,$,#${b.id},(${b.storeys.map((s) => `#${s.id}`).join(',')}));`);
  }
  lines.push(
    `#15=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#8,(${buildings.map((b) => `#${b.id}`).join(',')}));`,
    ...extraLines,
    'ENDSEC;',
    'END-ISO-10303-21;',
  );
  return lines.join('\n');
}

const anchor = (s: Session, storeyId: number) => (draft: StoreEditor) =>
  resolveSpatialAnchor(s.store, storeyId, draft.getMutationView());
const target = (s: Session) => ({ dataStore: s.store, view: s.view, editor: s.editor });
const addWall = (s: Session, storeyId: number, Height: number, autoTop = false) =>
  s.editor.runAtomic((draft) => {
    const id = addOrdinaryElementInStore(draft, anchor(s, storeyId), {
      kind: 'wall',
      params: { Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height },
    });
    if (autoTop) applyNewElementTop(s.store, draft, id, 'auto', storeyId);
    return id;
  });

const invertedBuilding = () => makeStep([{
  id: 13, guid: '0000000000000000000013', name: 'Bldg', buildingZ: 400,
  storeys: [
    { id: 41, guid: '0000000000000000000041', name: 'Ground', storeyZ: 0, elevation: 10 },
    { id: 42, guid: '0000000000000000000042', name: 'Upper', storeyZ: 3.5, elevation: 2 },
  ],
}]);

describe('storey placement order in packages/create (#15348 Part 2 red proofs)', () => {
  it('1a. inverted Elevation: summarizeStoreys returns placed order and 3.5 m height', async () => {
    const s = session(await parse(invertedBuilding()));
    const rows = summarizeStoreys(readStoreyInventory(s.store, s.view));
    expect(rows.map((r) => [r.Name, r.height])).toEqual([['Upper', null], ['Ground', 3.5]]);
  });

  it('1b. inverted Elevation: setTopConstraint(storeyAbove) attaches Ground wall to Upper (3.5 m)', async () => {
    const s = session(await parse(invertedBuilding()));
    const w = addWall(s, 41, 2.5);
    setTopConstraintInStore(s.store, s.editor, w, { kind: 'storeyAbove' });
    expect(readTopAttachment(readStoreyInventory(s.store, s.view), w)?.targetStoreyId).toBe(42);
    expect(readAttachedTop(target(s), w, 'wall')).toBeCloseTo(3.5, 6);
  });

  it('1c. inverted Elevation: setTopConstraint(storey: Upper) accepts Upper above Ground', async () => {
    const s = session(await parse(invertedBuilding()));
    const w = addWall(s, 41, 2.5);
    setTopConstraintInStore(s.store, s.editor, w, { kind: 'storey', storeyId: 42 });
    expect(readTopAttachment(readStoreyInventory(s.store, s.view), w)?.targetStoreyId).toBe(42);
    expect(readAttachedTop(target(s), w, 'wall')).toBeCloseTo(3.5, 6);
  });

  it('1d. inverted Elevation: applyNewElementTop(auto) binds a 3.5 m wall on Ground to Upper', async () => {
    const s = session(await parse(invertedBuilding()));
    const w = addWall(s, 41, 3.5, true);
    expect(readTopAttachment(readStoreyInventory(s.store, s.view), w)?.targetStoreyId).toBe(42);
  });

  it('1e. inverted Elevation: planStoreyLevelEdit(floorHeight) shifts Upper by +0.5 m instead of refusing topStorey', async () => {
    const s = session(await parse(invertedBuilding()));
    const plan = planStoreyLevelEdit(readStoreyInventory(s.store, s.view), { kind: 'floorHeight', storeyId: 41, Height: 4 });
    expect(plan.refusals).toEqual([]);
    expect(plan.storeys.map((m) => [m.expressId, m.to - m.from])).toEqual([[42, 0.5]]);
  });

  it('2. 3-storey swapped Elevation: storeyAbove attaches to physical next storey (Middle 3 m), not Roof (6 m)', async () => {
    const s = session(await parse(makeStep([{
      id: 13, guid: '0000000000000000000013', name: 'Bldg', buildingZ: 400,
      storeys: [
        { id: 41, guid: '0000000000000000000041', name: 'Ground', storeyZ: 0, elevation: 0 },
        { id: 42, guid: '0000000000000000000042', name: 'Middle', storeyZ: 3, elevation: 6 },
        { id: 43, guid: '0000000000000000000043', name: 'Roof', storeyZ: 6, elevation: 3 },
      ],
    }])));

    const w = addWall(s, 41, 2.5);
    setTopConstraintInStore(s.store, s.editor, w, { kind: 'storeyAbove' });
    const attachedTo = readTopAttachment(readStoreyInventory(s.store, s.view), w)?.targetStoreyId;
    const height = readAttachedTop(target(s), w, 'wall');
    expect({ attachedTo, height }).toEqual({ attachedTo: 42, height: 3 });
  });

  it('3a. mismatched spacing without inversion (Elev 3 m vs placement 3.5 m): summary height is 3.5 m', async () => {
    const s = session(await parse(makeStep([{
      id: 13, guid: '0000000000000000000013', name: 'Bldg', buildingZ: 400,
      storeys: [
        { id: 41, guid: '0000000000000000000041', name: 'Ground', storeyZ: 0, elevation: 0 },
        { id: 42, guid: '0000000000000000000042', name: 'Upper', storeyZ: 3.5, elevation: 3 },
      ],
    }])));

    const rows = summarizeStoreys(readStoreyInventory(s.store, s.view));
    expect(rows.find((r) => r.expressId === 41)?.height).toBeCloseTo(3.5, 6);
  });

  it('3b. mismatched spacing without inversion: floorHeight 4.0 m shifts Upper by +0.5 m (not +1.0 m)', async () => {
    const s = session(await parse(makeStep([{
      id: 13, guid: '0000000000000000000013', name: 'Bldg', buildingZ: 400,
      storeys: [
        { id: 41, guid: '0000000000000000000041', name: 'Ground', storeyZ: 0, elevation: 0 },
        { id: 42, guid: '0000000000000000000042', name: 'Upper', storeyZ: 3.5, elevation: 3 },
      ],
    }])));

    const plan = planStoreyLevelEdit(readStoreyInventory(s.store, s.view), { kind: 'floorHeight', storeyId: 41, Height: 4 });
    expect(plan.refusals).toEqual([]);
    expect(plan.storeys[0].to - plan.storeys[0].from).toBeCloseTo(0.5, 6);
  });

  it('4. multiple buildings: Building A follows its own placed sequence and stays isolated from Building B', async () => {
    const s = session(await parse(makeStep([
      {
        id: 13, guid: '0000000000000000000013', name: 'BldgA', buildingZ: 400,
        storeys: [
          { id: 41, guid: '0000000000000000000041', name: 'A0', storeyZ: 0, elevation: 10 },
          { id: 42, guid: '0000000000000000000042', name: 'A1', storeyZ: 3.5, elevation: 2 },
        ],
      },
      {
        id: 140, guid: '0000000000000000000140', name: 'BldgB', buildingZ: 401,
        storeys: [
          { id: 51, guid: '0000000000000000000051', name: 'B0', storeyZ: 0, elevation: 0 },
          { id: 52, guid: '0000000000000000000052', name: 'B1', storeyZ: 3, elevation: 3 },
        ],
      },
    ])));

    const wA = addWall(s, 41, 2.5);
    setTopConstraintInStore(s.store, s.editor, wA, { kind: 'storeyAbove' });
    expect(readTopAttachment(readStoreyInventory(s.store, s.view), wA)?.targetStoreyId).toBe(42);
    expect(readAttachedTop(target(s), wA, 'wall')).toBeCloseTo(3.5, 6);
  });

  it('5. mixed placed and unplaced storeys: building falls back to Elevation (stays 3 m, never 403 m)', async () => {
    // Building at 400 m: L0 has no ObjectPlacement (Elevation = 0), L1 is placed at 403 m (Elevation = 3).
    // Ordering and floor-to-floor spacing must fall back to Elevation for the whole building (3 m, not 403 m).
    const s = session(await parse(makeStep([{
      id: 13, guid: '0000000000000000000013', name: 'Bldg', buildingZ: 400,
      storeys: [
        { id: 41, guid: '0000000000000000000041', name: 'L0', storeyZ: null, elevation: 0 },
        { id: 42, guid: '0000000000000000000042', name: 'L1', storeyZ: 3, elevation: 3 },
      ],
    }])));

    const rows = summarizeStoreys(readStoreyInventory(s.store, s.view));
    expect(rows.map((r) => [r.Name, r.height])).toEqual([['L1', null], ['L0', 3]]);
    const plan = planStoreyLevelEdit(readStoreyInventory(s.store, s.view), { kind: 'floorHeight', storeyId: 41, Height: 3.5 });
    expect(plan.refusals).toEqual([]);
    expect(plan.storeys.map((m) => [m.expressId, m.to - m.from])).toEqual([[42, 0.5]]);
  });

  it('6. elevation edit keeps Elevation for what is written while checking physical clearance', async () => {
    // Ground at Z=400 (Elev 10), Upper at Z=403.5 (Elev 2): raising Ground by +0.5 m to Elevation 10.5
    // still leaves 3.0 m physical clearance under Upper and writes Elevation 10.5.
    const s = session(await parse(invertedBuilding()));
    const plan = planStoreyLevelEdit(readStoreyInventory(s.store, s.view), { kind: 'elevation', storeyId: 41, Elevation: 10.5 });
    expect(plan.refusals).toEqual([]);
    expect(plan.storeys).toEqual([expect.objectContaining({ expressId: 41, from: 10, to: 10.5, elevationAttribute: 10.5 })]);
    expect(plan.spacing).toEqual([{ lowerId: 41, upperId: 42, from: 3.5, to: 3 }]);
  });

  it('7. two buildings where one is placed and one is mixed keep per-building order and heights', async () => {
    const s = session(await parse(makeStep([
      {
        id: 13, guid: '0000000000000000000013', name: 'PlacedBldg', buildingZ: 400,
        storeys: [
          { id: 41, guid: '0000000000000000000041', name: 'A0', storeyZ: 0, elevation: 10 },
          { id: 42, guid: '0000000000000000000042', name: 'A1', storeyZ: 3.5, elevation: 2 },
        ],
      },
      {
        id: 140, guid: '0000000000000000000140', name: 'MixedBldg', buildingZ: 401,
        storeys: [
          { id: 51, guid: '0000000000000000000051', name: 'B0', storeyZ: null, elevation: 0 },
          { id: 52, guid: '0000000000000000000052', name: 'B1', storeyZ: 4, elevation: 4 },
        ],
      },
    ])));

    const rows = summarizeStoreys(readStoreyInventory(s.store, s.view));
    expect(rows.find((r) => r.expressId === 41)?.height).toBeCloseTo(3.5, 6);
    expect(rows.find((r) => r.expressId === 42)?.height).toBeNull();
    expect(rows.find((r) => r.expressId === 51)?.height).toBeCloseTo(4, 6);
    expect(rows.find((r) => r.expressId === 52)?.height).toBeNull();
    // PlacedBldg must keep A1 above A0 in summarizeStoreys (highest first) even though MixedBldg fell back.
    expect(rows.findIndex((r) => r.expressId === 42)).toBeLessThan(rows.findIndex((r) => r.expressId === 41));
    expect(rows.findIndex((r) => r.expressId === 52)).toBeLessThan(rows.findIndex((r) => r.expressId === 51));
  });

  it('8. placeholder-Z building stays consistent across edit 1, edit 2, undo, top constraint, and save/reopen', async () => {
    // Exporters sometimes place every storey at the building origin (Z = 400) and record heights only in Elevation.
    const s = session(await parse(makeStep([{
      id: 13, guid: '0000000000000000000013', name: 'Bldg', buildingZ: 400,
      storeys: [
        { id: 41, guid: '0000000000000000000041', name: 'L0', storeyZ: 0, elevation: 0 },
        { id: 42, guid: '0000000000000000000042', name: 'L1', storeyZ: 0, elevation: 3 },
      ],
    }])));

    const w0 = addWall(s, 41, 2.5);
    const w1 = addWall(s, 42, 2.5);
    const w1ZBefore = s.worldZ(w1);

    // setTopConstraint(storeyAbove) on L0 reaches L1 via Elevation offset (+3 m), not coincident Z=400.
    setTopConstraintInStore(s.store, s.editor, w0, { kind: 'storeyAbove' });
    expect(readAttachedTop(target(s), w0, 'wall')).toBeCloseTo(3, 6);

    // Edit 1: floorHeight 3.5 -> height reads 3.5 (not 0.5), L0 wall grows to 3.5, L1 wall lifts +0.5 m.
    recordCompoundMutation(s.view, (draft) => applyStoreyLevelEdit(s.store, new StoreEditor(s.store, draft), { kind: 'floorHeight', storeyId: 41, Height: 3.5 }));
    expect(summarizeStoreys(readStoreyInventory(s.store, s.view)).map((r) => [r.Name, r.elevation, r.height])).toEqual([
      ['L1', 3.5, null], ['L0', 0, 3.5],
    ]);
    expect(readAttachedTop(target(s), w0, 'wall')).toBeCloseTo(3.5, 6);
    expect(s.worldZ(w1) - w1ZBefore).toBeCloseTo(0.5, 6);

    // Save & reopen preserves 3.5 m height (does not flip to 0.5 m).
    const reopened = session(await parse(s.text()));
    expect(summarizeStoreys(readStoreyInventory(reopened.store, reopened.view)).map((r) => [r.Name, r.elevation, r.height])).toEqual([
      ['L1', 3.5, null], ['L0', 0, 3.5],
    ]);

    // Edit 2: floorHeight 4.0 -> L1 moves to Elevation 4.0 (not 7.0!).
    recordCompoundMutation(s.view, (draft) => applyStoreyLevelEdit(s.store, new StoreEditor(s.store, draft), { kind: 'floorHeight', storeyId: 41, Height: 4 }));
    expect(summarizeStoreys(readStoreyInventory(s.store, s.view)).map((r) => [r.Name, r.elevation, r.height])).toEqual([
      ['L1', 4, null], ['L0', 0, 4],
    ]);
    expect(readAttachedTop(target(s), w0, 'wall')).toBeCloseTo(4, 6);

    // Undo both edits returns cleanly to 3.5 then 3.0.
    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('expected edit 2 undo'); });
    expect(summarizeStoreys(readStoreyInventory(s.store, s.view)).find((r) => r.expressId === 41)?.height).toBeCloseTo(3.5, 6);
    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('expected edit 1 undo'); });
    expect(summarizeStoreys(readStoreyInventory(s.store, s.view)).find((r) => r.expressId === 41)?.height).toBeCloseTo(3, 6);
  });

  it('9. suggestStorey and addStoreyInStore place intermediate storeys by physical gap and re-bind relative walls', async () => {
    // 9a. Inverted Elevation (Ground Z=400 Elev=10, Upper Z=403.5 Elev=2).
    const s = session(await parse(invertedBuilding()));
    const w = addWall(s, 41, 2.5);
    setTopConstraintInStore(s.store, s.editor, w, { kind: 'storeyAbove' });
    expect(readAttachedTop(target(s), w, 'wall')).toBeCloseTo(3.5, 6);

    const suggestion = suggestStorey(readStoreyInventory(s.store, s.view), 41, 'above', (i) => `Level ${i}`);
    expect(suggestion.Elevation).toBeCloseTo(11.75, 6);
    expect(suggestion.Height).toBeCloseTo(1.75, 6);

    const added = addStoreyInStore(s.store, s.editor, {
      Name: 'Mezzanine', Elevation: suggestion.Elevation, referenceStoreyId: 41,
    });
    expect(s.worldZ(added.storeyId)).toBeCloseTo(401.75, 6);
    expect(readTopAttachment(readStoreyInventory(s.store, s.view), w)?.targetStoreyId).toBe(added.storeyId);
    expect(readAttachedTop(target(s), w, 'wall')).toBeCloseTo(1.75, 6);

    // 9b. 3-storey swapped Elevation (Ground Z=0 Elev=0, Middle Z=3 Elev=6, Roof Z=6 Elev=3):
    // adding at Elevation 7 with reference Middle places it at Z=4 and re-binds Middle's relative wall (not Roof's).
    const s3 = session(await parse(makeStep([{
      id: 13, guid: '0000000000000000000013', name: 'Bldg', buildingZ: 0,
      storeys: [
        { id: 41, guid: '0000000000000000000041', name: 'Ground', storeyZ: 0, elevation: 0 },
        { id: 42, guid: '0000000000000000000042', name: 'Middle', storeyZ: 3, elevation: 6 },
        { id: 43, guid: '0000000000000000000043', name: 'Roof', storeyZ: 6, elevation: 3 },
      ],
    }])));
    const wMid = addWall(s3, 42, 3);
    setTopConstraintInStore(s3.store, s3.editor, wMid, { kind: 'storeyAbove' });
    const wRoof = addWall(s3, 43, 2.5);
    setTopConstraintInStore(s3.store, s3.editor, wRoof, { kind: 'storeyAbove' });

    const added3 = addStoreyInStore(s3.store, s3.editor, { Name: 'Mid2', Elevation: 7, referenceStoreyId: 42 });
    expect(s3.worldZ(added3.storeyId)).toBeCloseTo(4, 6);
    expect(readTopAttachment(readStoreyInventory(s3.store, s3.view), wMid)?.targetStoreyId).toBe(added3.storeyId);
    expect(readAttachedTop(target(s3), wMid, 'wall')).toBeCloseTo(1, 6);
    expect(readTopAttachment(readStoreyInventory(s3.store, s3.view), wRoof)?.targetStoreyId).toBeNull();
  });

  it('10. equal-height peers (Z 0, 0, 3): floorHeight edit shifts strictly higher storeys only', async () => {
    const s = session(await parse(makeStep([{
      id: 13, guid: '0000000000000000000013', name: 'Bldg', buildingZ: 0,
      storeys: [
        { id: 41, guid: '0000000000000000000041', name: 'L0A', storeyZ: 0, elevation: 0 },
        { id: 42, guid: '0000000000000000000042', name: 'L0B', storeyZ: 0, elevation: 0 },
        { id: 43, guid: '0000000000000000000043', name: 'L1', storeyZ: 3, elevation: 3 },
      ],
    }])));

    const plan = planStoreyLevelEdit(readStoreyInventory(s.store, s.view), { kind: 'floorHeight', storeyId: 41, Height: 4 });
    expect(plan.refusals).toEqual([]);
    expect(plan.storeys.map((m) => m.expressId)).toEqual([43]);
  });

  it('11. exact 1 mm MIN_STOREY_SPACING gap is not misclassified as collapsed placeholder Z', async () => {
    const s = session(await parse(makeStep([{
      id: 13, guid: '0000000000000000000013', name: 'Bldg', buildingZ: 400,
      storeys: [
        { id: 41, guid: '0000000000000000000041', name: 'Ground', storeyZ: 0, elevation: 10 },
        { id: 42, guid: '0000000000000000000042', name: 'Upper', storeyZ: 0.001, elevation: 2 },
      ],
    }])));

    const inv = readStoreyInventory(s.store, s.view);
    expect(inv.storeys.every((st) => st.usesPlacementElevation)).toBe(true);
    expect(summarizeStoreys(inv).find((r) => r.expressId === 41)?.height).toBeCloseTo(0.001, 6);
  });

  it('12. tilted upper storey placement still auto-attaches a wall landing on its real world Z', async () => {
    const step = makeStep([{
      id: 13, guid: '0000000000000000000013', name: 'Bldg', buildingZ: 400,
      storeys: [
        { id: 41, guid: '0000000000000000000041', name: 'Ground', storeyZ: 0, elevation: 0 },
        { id: 42, guid: '0000000000000000000042', name: 'Upper', storeyZ: 3, elevation: 3 },
      ],
    }], ['#95=IFCDIRECTION((0.,0.1,0.9949874371));']).replace(
      /#(\d+)=IFCAXIS2PLACEMENT3D\(#(\d+),\$,\$\);\n#(\d+)=IFCLOCALPLACEMENT\(#\d+,#\1\);\n#42=/,
      '#$1=IFCAXIS2PLACEMENT3D(#$2,#95,$);\n#$3=IFCLOCALPLACEMENT(#203,#$1);\n#42=',
    );
    const s = session(await parse(step));
    const w = addWall(s, 41, 3, true);
    expect(readTopAttachment(readStoreyInventory(s.store, s.view), w)?.targetStoreyId).toBe(42);
  });

  it('13. millimetre file with building offset and inverted Elevation reads physical heights in metres', async () => {
    const s = session(await parse(makeStep([{
      id: 13, guid: '0000000000000000000013', name: 'BldgMm', buildingZ: 400000,
      storeys: [
        { id: 41, guid: '0000000000000000000041', name: 'Ground', storeyZ: 0, elevation: 10000 },
        { id: 42, guid: '0000000000000000000042', name: 'Upper', storeyZ: 3500, elevation: 2000 },
      ],
    }], [], '.MILLI.')));

    const rows = summarizeStoreys(readStoreyInventory(s.store, s.view));
    expect(rows.map((r) => [r.Name, r.elevation, r.height])).toEqual([
      ['Upper', 2, null],
      ['Ground', 10, 3.5],
    ]);
  });

  it('14. stair landing refit matches Upper by placement spacing (3.5 m), not Elevation-only (3.0 m)', async () => {
    const s = session(await parse(makeStep([{
      id: 13, guid: '0000000000000000000013', name: 'Bldg', buildingZ: 400,
      storeys: [
        { id: 41, guid: '0000000000000000000041', name: 'Ground', storeyZ: 0, elevation: 0 },
        { id: 42, guid: '0000000000000000000042', name: 'Upper', storeyZ: 3.5, elevation: 3 },
      ],
    }])));
    const stairPlaced = s.editor.runAtomic((draft) => addStairToStore(draft, anchor(s, 41)(draft), {
      Position: [0, 0, 0], NumberOfRisers: 20, RiserHeight: 0.175, TreadLength: 0.28, Width: 1.2,
    })).stairId;
    const stairElevOnly = s.editor.runAtomic((draft) => addStairToStore(draft, anchor(s, 41)(draft), {
      Position: [5, 0, 0], NumberOfRisers: 15, RiserHeight: 0.2, TreadLength: 0.28, Width: 1.2,
    })).stairId;

    const plan = planStoreyLevelEdit(readStoreyInventory(s.store, s.view), { kind: 'floorHeight', storeyId: 41, Height: 4 });
    expect(plan.refusals).toEqual([]);
    expect(plan.stairs.map((st) => st.stairId)).toEqual([stairPlaced]);
    expect(plan.stairs.map((st) => st.stairId)).not.toContain(stairElevOnly);
  });

  it('15. crossing refusal names physical gap when Elevation disagrees with placement', async () => {
    const s = session(await parse(invertedBuilding()));
    const plan = planStoreyLevelEdit(readStoreyInventory(s.store, s.view), { kind: 'elevation', storeyId: 41, Elevation: 14 });
    expect(plan.refusals).toHaveLength(1);
    expect(plan.refusals[0].code).toBe('crossing');
    expect(plan.refusals[0].message).toContain('3.50 m');
    expect(plan.refusals[0].message).not.toContain('+2.00 m');
  });
});
