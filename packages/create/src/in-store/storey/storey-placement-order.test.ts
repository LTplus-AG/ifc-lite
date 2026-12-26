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
import type { StoreEditor } from '@ifc-lite/mutations';
import * as create from '../../index.js';
import { addOrdinaryElementInStore } from '../ordinary-element.js';
import { resolveSpatialAnchor } from '../resolve-anchor.js';
import { readAttachedTop } from './storey-attached.js';
import { applyNewElementTop } from './storey-top-constraint.js';
import { parse, session, type Session } from '../__test__/storey-fixtures.oracle.js';

const {
  planStoreyLevelEdit,
  readStoreyInventory,
  readTopAttachment,
  setTopConstraintInStore,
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

function makeStep(buildings: readonly BuildingSpec[], extraLines: readonly string[] = []): string {
  const lines = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('storeys.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#3),#4);",
    '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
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

  it('7. two buildings where one is placed and one is mixed stay independent per building', async () => {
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
  });

  it('8. placeholder-Z placements (distinct Elevation sharing one placement Z) fall back to Elevation', async () => {
    // Exporters sometimes place every storey at the building origin (Z = 400) and record heights only in Elevation.
    const s = session(await parse(makeStep([{
      id: 13, guid: '0000000000000000000013', name: 'Bldg', buildingZ: 400,
      storeys: [
        { id: 41, guid: '0000000000000000000041', name: 'L0', storeyZ: 0, elevation: 0 },
        { id: 42, guid: '0000000000000000000042', name: 'L1', storeyZ: 0, elevation: 3 },
      ],
    }])));

    const rows = summarizeStoreys(readStoreyInventory(s.store, s.view));
    expect(rows.map((r) => [r.Name, r.height])).toEqual([['L1', null], ['L0', 3]]);
    const plan = planStoreyLevelEdit(readStoreyInventory(s.store, s.view), { kind: 'floorHeight', storeyId: 41, Height: 3.5 });
    expect(plan.refusals).toEqual([]);
    expect(plan.storeys.map((m) => [m.expressId, m.to - m.from])).toEqual([[42, 0.5]]);
  });
});
