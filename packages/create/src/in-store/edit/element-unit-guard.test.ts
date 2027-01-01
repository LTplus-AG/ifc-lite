/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Geometry and placement edits in a file with more than one IfcProject
 * (#14634). The edits convert metres with the unit of the first project, so an
 * element of a project with another length unit must be refused, untouched.
 */

import { describe, expect, it } from 'vitest';
import { parse, session, type Session } from '../__test__/storey-fixtures.oracle.js';
import { copyProductInStore, createCopyContext } from '../copy-product.js';
import { setElementSizeInStore } from '../element-size-edit.js';
import { transformElementsInStore } from '../element-transform-edit.js';
import { addHostedElementInStore } from '../hosted-element.js';
import { resolveSpatialAnchor } from '../resolve-anchor.js';
import { addSlabToStore } from '../slab.js';
import { reassignElementsToStoreyInStore } from '../storey-reassignment.js';
import { addStoreyInStore } from '../storey/storey-add.js';
import { applyStoreyLevelEdit } from '../storey/storey-level-apply.js';
import { readAttachedTop, writeAttachedTop } from '../storey/storey-attached.js';
import { deletionBindingRefusals } from '../storey/storey-delete-bindings.js';
import { readStoreyInventory } from '../storey/storey-model.js';
import { setTopConstraintInStore } from '../storey/storey-top-constraint.js';
import { resizeWallInStore } from '../wall-size-edit.js';
import { setProductPosition, translateProduct } from './placement-core.js';
import { rotateProductYaw } from './placement-rotate.js';

const METRE = 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)';
const MILLIMETRE = 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)';

/** Project, storey and wall ids of the first and of the second project. */
const FIRST = { storey: 120, wall: 130 };
const SECOND = { storey: 220, wall: 230 };

/** Building, storey and a 3 x 0.2 x 3 wall at (1, 0, 0), with ids from `at` on; `perMetre` native lengths per metre. */
function branch(at: number, project: number, perMetre: number): string {
  const guid = (n: number) => `'0Unit${String(at + n).padStart(17, '0')}'`;
  const real = (metres: number) => (metres * perMetre).toFixed(3);
  return `#${at + 10}=IFCBUILDING(${guid(10)},$,'B',$,$,#${at + 11},$,$,.ELEMENT.,$,$,$);
#${at + 11}=IFCLOCALPLACEMENT($,#5);
#${at + 12}=IFCRELAGGREGATES(${guid(12)},$,$,$,#${project},(#${at + 10}));
#${at + 20}=IFCBUILDINGSTOREY(${guid(20)},$,'L',$,$,#${at + 21},$,$,.ELEMENT.,0.);
#${at + 21}=IFCLOCALPLACEMENT(#${at + 11},#5);
#${at + 22}=IFCRELAGGREGATES(${guid(22)},$,$,$,#${at + 10},(#${at + 20}));
#${at + 23}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(23)},$,$,$,(#${at + 30}),#${at + 20});
#${at + 30}=IFCWALL(${guid(30)},$,'W',$,$,#${at + 31},#${at + 35},$,.STANDARD.);
#${at + 31}=IFCLOCALPLACEMENT(#${at + 21},#${at + 32});
#${at + 32}=IFCAXIS2PLACEMENT3D(#${at + 33},#${at + 41},#${at + 42});
#${at + 33}=IFCCARTESIANPOINT((${real(1)},0.,0.));
#${at + 35}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${at + 36}));
#${at + 36}=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#${at + 37}));
#${at + 37}=IFCEXTRUDEDAREASOLID(#${at + 38},#${at + 43},#${at + 45},${real(3)});
#${at + 38}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#${at + 39},${real(3)},${real(0.2)});
#${at + 39}=IFCAXIS2PLACEMENT2D(#${at + 40},$);
#${at + 40}=IFCCARTESIANPOINT((${real(1.5)},0.));
#${at + 41}=IFCDIRECTION((0.,0.,1.));
#${at + 42}=IFCDIRECTION((1.,0.,0.));
#${at + 43}=IFCAXIS2PLACEMENT3D(#${at + 44},$,$);
#${at + 44}=IFCCARTESIANPOINT((0.,0.,0.));
#${at + 45}=IFCDIRECTION((0.,0.,1.));`;
}

const SLAB = 300;
const COLUMN = 310;
const CURTAIN_WALL = 320;

/** A slab of the first project, its underside 3 m up, and a column of 2.5 m on `storey` (`perMetre` native lengths per metre). */
function slabAndColumn(storey: number, perMetre: number): string {
  return `#300=IFCSLAB('0Unit00000000000000300',$,'S',$,$,#301,#304,$,.FLOOR.);
#301=IFCLOCALPLACEMENT(#121,#302);
#302=IFCAXIS2PLACEMENT3D(#303,$,$);
#303=IFCCARTESIANPOINT((0.,0.,3.));
#304=IFCPRODUCTDEFINITIONSHAPE($,$,(#305));
#305=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#306));
#306=IFCEXTRUDEDAREASOLID(#307,#5,#145,0.2);
#307=IFCRECTANGLEPROFILEDEF(.AREA.,$,#139,4.,4.);
#308=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Unit00000000000000308',$,$,$,(#300),#120);
#310=IFCCOLUMN('0Unit00000000000000310',$,'C',$,$,#311,#312,$,.COLUMN.);
#311=IFCLOCALPLACEMENT(#${storey + 1},#5);
#312=IFCPRODUCTDEFINITIONSHAPE($,$,(#313));
#313=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#314));
#314=IFCEXTRUDEDAREASOLID(#315,#5,#145,${(2.5 * perMetre).toFixed(3)});
#315=IFCRECTANGLEPROFILEDEF(.AREA.,$,#139,${(0.3 * perMetre).toFixed(3)},${(0.3 * perMetre).toFixed(3)});
#316=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Unit00000000000000316',$,$,$,(#310),#${storey});`;
}

/** A curtain wall of one 1.5 x 2.5 m panel on `storey` (`perMetre` native lengths per metre). */
function curtainWall(storey: number, perMetre: number): string {
  const real = (metres: number) => (metres * perMetre).toFixed(3);
  return `#320=IFCCURTAINWALL('0Unit00000000000000320',$,'CW',$,$,#321,$,$,$);
#321=IFCLOCALPLACEMENT(#${storey + 1},#5);
#322=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Unit00000000000000322',$,$,$,(#320),#${storey});
#323=IFCRELAGGREGATES('0Unit00000000000000323',$,$,$,#320,(#324));
#324=IFCPLATE('0Unit00000000000000324',$,'Panel',$,$,#325,#326,$,.CURTAIN_PANEL.);
#325=IFCLOCALPLACEMENT(#321,#5);
#326=IFCPRODUCTDEFINITIONSHAPE($,$,(#327));
#327=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#328));
#328=IFCEXTRUDEDAREASOLID(#329,#5,#145,${real(2.5)});
#329=IFCRECTANGLEPROFILEDEF(.AREA.,$,#139,${real(1.5)},${real(0.024)});`;
}

/** A file in metres, or in `first`; `second` adds a project with that unit assignment (`perMetre` native lengths per metre), `extra` more records. */
async function model(second?: { assignment: string; perMetre: number }, extra = '', first = { unit: METRE, perMetre: 1 }): Promise<Session> {
  return session(await parse(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Unit00000000000000001',$,'P',$,$,$,$,(#10),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=${first.unit};
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#11=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);
#13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis','Model',*,*,*,*,#10,$,.GRAPH_VIEW.,$);
${branch(100, 1, first.perMetre)}
${second ? `#6=IFCPROJECT('0Unit00000000000000006',$,'Q',$,$,$,$,(#10),${second.assignment.startsWith('IFC') ? '#7' : second.assignment});
${second.assignment.startsWith('IFC') ? `#7=IFCUNITASSIGNMENT((#8));\n#8=${second.assignment};` : ''}
${branch(200, 6, second.perMetre)}` : ''}
${extra}
ENDSEC;
END-ISO-10303-21;
`));
}

const target = ({ store, view, editor }: Session) => ({ dataStore: store, view, editor });

/** Every core reports a refusal its own way; here all of them throw. */
function done(outcome: { ok: boolean; reason?: string }): void {
  if (!outcome.ok) throw new Error(outcome.reason);
}

type Ids = typeof FIRST;
type Operation = [name: string, run: (s: Session, ids: Ids) => unknown];

/** Edits that work on an element of any project in the unit of the file. */
const EDITS: Operation[] = [
  ['move', (s, { wall }) => done(translateProduct(s.store, s.view, s.editor, wall, [1, 0, 0]))],
  ['set position', (s, { wall }) => done(setProductPosition(s.store, s.view, s.editor, wall, [5, 0, 0]))],
  ['turn', (s, { wall }) => done(rotateProductYaw(s.store, s.view, s.editor, wall, Math.PI / 2))],
  ['resize a wall', (s, { wall }) => done(resizeWallInStore(target(s), wall, [0, 0, 0], [4, 0, 0]))],
  ['set a height', (s, { wall }) => done(setElementSizeInStore(target(s), wall, { kind: 'wall', height: 4 }))],
  ['create on a storey', (s, { storey }) => addSlabToStore(s.editor, resolveSpatialAnchor(s.store, storey, s.view),
    { Position: [0, 0, 0], Width: 1, Depth: 1, Thickness: 0.2 })],
  ['cut an opening', (s, { wall }) => addHostedElementInStore(s.store, s.editor, wall,
    { kind: 'opening', params: { Offset: 1.5, Width: 0.9, Height: 1 } })],
];

/** Edits that also need the storey tree, which holds every project (#16085). */
const STOREY_EDITS: Operation[] = [
  ['move a selection', (s, { wall }) => transformElementsInStore({ ...target(s), selected: [wall], op: { kind: 'move', delta: [1, 0] } })],
  ['copy', (s, { wall }) => copyProductInStore(createCopyContext(s.store, s.editor), wall, { offset: [1, 0, 0] })],
  ['level a storey', (s, { storey }) => applyStoreyLevelEdit(s.store, s.editor, { kind: 'elevation', storeyId: storey, Elevation: 3.5 })],
  ['add a storey', (s, { storey }) => addStoreyInStore(s.store, s.editor, { Name: 'New', Elevation: 3, referenceStoreyId: storey })],
];

describe('geometry edits in a file with several projects (#14634)', () => {
  it.each(EDITS)('%s: works in a file with one project', async (_name, run) => {
    const s = await model();
    expect(() => run(s, FIRST)).not.toThrow();
    expect(s.view.hasPendingChanges()).toBe(true);
  });

  it.each([...EDITS, ...STOREY_EDITS])('%s: works on a second project with the same length unit, or with none of its own', async (_name, run) => {
    for (const assignment of [METRE, '$']) {
      const s = await model({ assignment, perMetre: 1 });
      expect(() => run(s, SECOND), assignment).not.toThrow();
      expect(s.view.hasPendingChanges()).toBe(true);
    }
  });

  it.each(EDITS)('%s: works on the first project next to one in millimetres', async (_name, run) => {
    const s = await model({ assignment: MILLIMETRE, perMetre: 1000 });
    expect(() => run(s, FIRST)).not.toThrow();
    expect(s.view.hasPendingChanges()).toBe(true);
  });

  it.each(EDITS)('%s: works on the first project, in millimetres, next to one in metres', async (_name, run) => {
    const s = await model({ assignment: METRE, perMetre: 1 }, '', { unit: MILLIMETRE, perMetre: 1000 });
    expect(() => run(s, FIRST)).not.toThrow();
    expect(s.view.hasPendingChanges()).toBe(true);
  });

  it('moves by metres where it moves', async () => {
    const s = await model({ assignment: METRE, perMetre: 1 });
    expect(translateProduct(s.store, s.view, s.editor, SECOND.wall, [1, 0, 0])).toMatchObject({ ok: true, newCoordinates: [2, 0, 0] });
  });

  it.each([...EDITS, ...STOREY_EDITS])('%s: is refused on a project in another or an unreadable length unit, and writes nothing', async (_name, run) => {
    const inMillimetres = { unit: MILLIMETRE, perMetre: 1000 };
    for (const [second, first] of [
      [{ assignment: MILLIMETRE, perMetre: 1000 }, undefined], [{ assignment: '#99', perMetre: 1 }, undefined], [{ assignment: METRE, perMetre: 1 }, inMillimetres],
    ] as const) {
      const s = await model(second, '', first);
      const before = s.snapshot();
      expect(() => run(s, SECOND), second.assignment).toThrow(/length unit/);
      expect(s.snapshot()).toEqual(before);
    }
  });

  it('does not move an element of the first project to a storey in another unit', async () => {
    const s = await model({ assignment: MILLIMETRE, perMetre: 1000 });
    const before = s.snapshot();
    expect(() => reassignElementsToStoreyInStore(s.store, s.editor, [FIRST.wall], FIRST.storey, SECOND.storey)).toThrow(/length unit/);
    expect(s.snapshot()).toEqual(before);
  });
});

describe('the top of a column in a file with several projects (#14634)', () => {
  const attach = (s: Session) => setTopConstraintInStore(s.store, s.editor, COLUMN, { kind: 'slab', slabId: SLAB });

  it('reaches the slab in one length unit, and on the first project next to one in millimetres', async () => {
    for (const [assignment, perMetre, storey] of [[METRE, 1, SECOND.storey], [MILLIMETRE, 1000, FIRST.storey]] as const) {
      const s = await model({ assignment, perMetre }, slabAndColumn(storey, 1));
      expect(attach(s).remesh, assignment).toEqual([COLUMN]);
      expect(readAttachedTop(target(s), COLUMN, 'column')).toBeCloseTo(3, 9);
    }
  });

  it('is not attached to a slab of the first project from a project in millimetres, and nothing is written', async () => {
    const s = await model({ assignment: MILLIMETRE, perMetre: 1000 }, slabAndColumn(SECOND.storey, 1000));
    const before = s.snapshot();
    expect(() => attach(s)).toThrow(/length unit/);
    expect(s.snapshot()).toEqual(before);
    // A fixed top writes no length.
    expect(() => setTopConstraintInStore(s.store, s.editor, COLUMN, { kind: 'fixed' })).not.toThrow();
  });

  it('is not moved by an edit it follows either, and a storey deletion says so beforehand', async () => {
    const s = await model({ assignment: MILLIMETRE, perMetre: 1000 }, slabAndColumn(SECOND.storey, 1000));
    const before = s.snapshot();
    const outcome = writeAttachedTop(target(s), COLUMN, 'column', 2.5, 3);
    expect(outcome).toMatchObject({ ok: false, reason: expect.stringMatching(/length unit/) });
    const refusals = deletionBindingRefusals(readStoreyInventory(s.store, s.view), [
      { elementId: COLUMN, kind: 'column', targetStoreyId: SECOND.storey, targetGlobalId: 'next', floorDelta: 1, targetWorldZ: 4 },
    ]);
    expect(refusals.map((refusal) => refusal.message)).toEqual([expect.stringMatching(/length unit/)]);
    expect(s.snapshot()).toEqual(before);
  });

  it('stops a storey deletion for a curtain wall in another length unit only', async () => {
    for (const [assignment, perMetre, refused] of [[METRE, 1, []], [MILLIMETRE, 1000, [expect.stringMatching(/length unit/)]]] as const) {
      const s = await model({ assignment, perMetre }, curtainWall(SECOND.storey, perMetre));
      expect(readAttachedTop(target(s), CURTAIN_WALL, 'curtainWall'), assignment).toBeCloseTo(2.5 * perMetre, 6);
      const before = s.snapshot();
      const refusals = deletionBindingRefusals(readStoreyInventory(s.store, s.view), [
        { elementId: CURTAIN_WALL, kind: 'curtainWall', targetStoreyId: SECOND.storey, targetGlobalId: 'next', floorDelta: 1, targetWorldZ: 4 },
      ]);
      expect(refusals.map((refusal) => refusal.message), assignment).toEqual(refused);
      expect(s.snapshot()).toEqual(before);
    }
  });
});
