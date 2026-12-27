/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Copy-on-write ownership for shared placement records (#15403).
 *
 * Covers shared IfcCartesianPoint, IfcDirection (including duplicateInStore and
 * extrusion directions), IfcAxis2Placement3D, IfcLocalPlacement (owned children,
 * spatial containers, and ambiguous-split refusal), resizeRectangleWall, and
 * real-model proofs when tests/models is present.
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { EntityExtractor, getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import {
  recordCompoundMutation,
  restoreOverlay,
  snapshotOverlay,
  undoRecordedMutationOperations,
} from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { AnchorEntityReader } from '../resolve-anchor.js';
import { placementInAncestor, refId } from '../host-geometry-frame.js';
import { duplicateInStore } from '../duplicate.js';
import * as placementCore from './placement-core.js';
const { readAttributes, resolvePlacementChain, setProductPosition, translateProduct } = placementCore;
import { resolveRotationState, rotateProductYaw } from './placement-rotate.js';
import { resizeRectangleWall } from './wall-edit.js';
import { parse, session, type Session } from '../__test__/storey-fixtures.oracle.js';

const HEADER = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('shared.ifc','2026-12-26T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#11=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);`;

function worldFrames(store: IfcDataStore, view?: Session['view']): Map<number, { o: [number, number, number]; x: [number, number, number]; z: [number, number, number] }> {
  const reader = new AnchorEntityReader(store, view);
  const out = new Map<number, { o: [number, number, number]; x: [number, number, number]; z: [number, number, number] }>();
  for (const id of store.entities.expressId) {
    const type = store.entities.getTypeName(id);
    if (!getInheritanceChainAcrossSchemas(type).includes('IfcProduct')) continue;
    const lp = refId(reader.entity(id)?.attributes[5]);
    if (lp === null) continue;
    const frame = placementInAncestor(reader, lp, null);
    if (frame) out.set(id, { o: [...frame.o], x: [...frame.x], z: [...frame.z] });
  }
  if (view) {
    for (const entity of view.getNewEntities()) {
      if (!getInheritanceChainAcrossSchemas(entity.type).includes('IfcProduct')) continue;
      const lp = refId(reader.entity(entity.expressId)?.attributes[5]);
      if (lp === null) continue;
      const frame = placementInAncestor(reader, lp, null);
      if (frame) out.set(entity.expressId, { o: [...frame.o], x: [...frame.x], z: [...frame.z] });
    }
  }
  return out;
}

function movedIds(
  before: ReadonlyMap<number, { o: [number, number, number]; x: [number, number, number] }>,
  after: ReadonlyMap<number, { o: [number, number, number]; x: [number, number, number] }>,
  tol = 1e-6,
): Map<number, [number, number, number]> {
  const diff = new Map<number, [number, number, number]>();
  for (const [id, b] of before) {
    const a = after.get(id);
    if (!a) continue;
    const d: [number, number, number] = [a.o[0] - b.o[0], a.o[1] - b.o[1], a.o[2] - b.o[2]];
    if (Math.hypot(d[0], d[1], d[2]) > tol) diff.set(id, d);
  }
  return diff;
}

function expectVecClose(actual: readonly number[], expected: readonly number[], tol = 1e-6): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) {
    expect(Math.abs(actual[i]! - expected[i]!)).toBeLessThanOrEqual(tol);
  }
}

const SHARED_POINT_IFC = `${HEADER}
#20=IFCSITE('2VnaJfkC1BuQ6WwOcxNJ6K',$,'Site',$,$,#21,$,$,.ELEMENT.,$,$,$,$,$);
#21=IFCLOCALPLACEMENT($,#22);
#22=IFCAXIS2PLACEMENT3D(#4,$,$);
#30=IFCBUILDING('0K3P0JJ3v8HhKXCXNoHGbS',$,'Building',$,$,#31,$,$,.ELEMENT.,$,$,$);
#31=IFCLOCALPLACEMENT(#21,#32);
#32=IFCAXIS2PLACEMENT3D(#4,$,$);
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT(#31,#42);
#42=IFCAXIS2PLACEMENT3D(#4,$,$);
#50=IFCWALL('3cUkl32yn9qRSPvBJVyWYp',$,'WallA',$,$,#51,$,$,.STANDARD.);
#51=IFCLOCALPLACEMENT(#41,#52);
#52=IFCAXIS2PLACEMENT3D(#4,#54,#55);
#54=IFCDIRECTION((0.,0.,1.));
#55=IFCDIRECTION((1.,0.,0.));
#60=IFCWALL('1cUkl32yn9qRSPvBJVyWYq',$,'WallB',$,$,#61,$,$,.STANDARD.);
#61=IFCLOCALPLACEMENT(#41,#62);
#62=IFCAXIS2PLACEMENT3D(#4,#54,#55);
#70=IFCEXTRUDEDAREASOLID(#71,#5,#55,3.);
#71=IFCRECTANGLEPROFILEDEF(.AREA.,$,#72,4.,0.2);
#72=IFCAXIS2PLACEMENT2D(#73,$);
#73=IFCCARTESIANPOINT((2.,0.));
ENDSEC;
END-ISO-10303-21;`;

describe('copy-on-write for shared placement records (#15403)', () => {
  it('clones a shared IfcCartesianPoint once on move, leaving site, building, storey and sibling untouched', async () => {
    const s = session(await parse(SHARED_POINT_IFC));
    const before = worldFrames(s.store);

    // Read-only resolution and export must create no copies.
    expect(resolvePlacementChain(s.store, s.view, s.editor, 50)?.cartesianPointId).toBe(4);
    expect(s.view.getNewEntities()).toHaveLength(0);

    const r1 = translateProduct(s.store, s.view, s.editor, 50, [1, 2, 0]);
    expect(r1.ok).toBe(true);
    const createdAfterFirst = s.view.getNewEntities().length;
    expect(createdAfterFirst).toBe(1); // Only the copied IfcCartesianPoint

    // Second move in a row reuses the owned point without allocating another copy.
    const r2 = translateProduct(s.store, s.view, s.editor, 50, [0, 1, 0]);
    expect(r2.ok).toBe(true);
    expect(s.view.getNewEntities().length).toBe(createdAfterFirst);

    // Full STEP export + re-parse: ONLY WallA (#50) moved by [1, 3, 0].
    const exported = s.text();
    const reopened = await parse(exported);
    const diff = movedIds(before, worldFrames(reopened));
    expect([...diff.keys()]).toEqual([50]);
    expectVecClose(diff.get(50)!, [1, 3, 0]);

    // Changes-only export (deltaOnly) emits only the created point copy, never WallB or the untouched shared point.
    const delta = new StepExporter(s.store, s.view).export({ schema: 'IFC4', applyMutations: true, deltaOnly: true });
    const changesOnly = new TextDecoder().decode(delta.content);
    expect(changesOnly).toContain('IFCCARTESIANPOINT((1.,3.,0.))');
    expect(changesOnly).not.toContain('#62=IFCAXIS2PLACEMENT3D(');
    expect(changesOnly).not.toContain('#4=IFCCARTESIANPOINT(');

    // Moving sibling WallB (#60) gives it its own point copy while Site/Building/Storey stay at origin.
    expect(setProductPosition(s.store, s.view, s.editor, 60, [0, 0, 3]).ok).toBe(true);
    const afterBoth = movedIds(before, worldFrames(await parse(s.text())));
    expect([...afterBoth.keys()].sort((a, b) => a - b)).toEqual([50, 60]);
    expectVecClose(afterBoth.get(50)!, [1, 3, 0]);
    expectVecClose(afterBoth.get(60)!, [0, 0, 3]);
  });

  it('clones a shared IfcDirection on rotate without turning sibling placements or extrusion directions', async () => {
    const s = session(await parse(SHARED_POINT_IFC));

    const r1 = rotateProductYaw(s.store, s.view, s.editor, 50, Math.PI / 2);
    expect(r1.ok).toBe(true);
    const createdAfterFirst = s.view.getNewEntities().length;
    expect(createdAfterFirst).toBe(1); // Only the copied IfcDirection

    // Second turn reuses the owned direction with no second copy.
    expect(rotateProductYaw(s.store, s.view, s.editor, 50, Math.PI / 2).ok).toBe(true);
    expect(s.view.getNewEntities().length).toBe(createdAfterFirst);

    const reopened = session(await parse(s.text()));
    expectVecClose(resolveRotationState(reopened.store, reopened.view, reopened.editor, 50)!.refDirection, [-1, 0, 0]);
    expectVecClose(resolveRotationState(reopened.store, reopened.view, reopened.editor, 60)!.refDirection, [1, 0, 0]);
    // Extrusion direction #55 is unchanged.
    expectVecClose(readAttributes(reopened.store, reopened.view, reopened.editor, 55)![0] as number[], [1, 0, 0]);
  });

  it('duplicateInStore shares RefDirection: rotating the copy leaves original unchanged, and vice versa', async () => {
    const baseIfc = `${HEADER}
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#50=IFCWALL('3cUkl32yn9qRSPvBJVyWYp',$,'WallA',$,$,#51,$,$,.STANDARD.);
#51=IFCLOCALPLACEMENT(#41,#52);
#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#53=IFCCARTESIANPOINT((2.,1.,0.));
#54=IFCDIRECTION((0.,0.,1.));
#55=IFCDIRECTION((1.,0.,0.));
ENDSEC;
END-ISO-10303-21;`;

    for (const rotateTarget of ['copy', 'original'] as const) {
      const s = session(await parse(baseIfc));
      const dup = duplicateInStore(s.editor, {
        type: 'IfcWall',
        attributes: ['3cUkl32yn9qRSPvBJVyWYp', null, 'WallA', null, null, '#51', null, null, '.STANDARD.'],
        placementExpressId: 51,
        parentPlacementId: 41,
        sourceLocation: [2, 1, 0],
        representationId: null,
        ownerHistoryId: null,
        axisRef: '#54',
        refDirectionRef: '#55',
        storeyId: 40,
      }, { offset: [5, 0, 0] });

      const targetId = rotateTarget === 'copy' ? dup.newId : 50;
      const otherId = rotateTarget === 'copy' ? 50 : dup.newId;
      expect(rotateProductYaw(s.store, s.view, s.editor, targetId, Math.PI / 2).ok).toBe(true);

      const reopened = session(await parse(s.text()));
      expectVecClose(resolveRotationState(reopened.store, reopened.view, reopened.editor, targetId)!.refDirection, [0, 1, 0]);
      expectVecClose(resolveRotationState(reopened.store, reopened.view, reopened.editor, otherId)!.refDirection, [1, 0, 0]);
    }
  });

  it('clones a shared IfcAxis2Placement3D on move and on implicit-$ rotate without affecting sibling', async () => {
    const sharedAxisIfc = `${HEADER}
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#50=IFCWALL('3cUkl32yn9qRSPvBJVyWYp',$,'WallA',$,$,#51,$,$,.STANDARD.);
#51=IFCLOCALPLACEMENT(#41,#5);
#60=IFCWALL('1cUkl32yn9qRSPvBJVyWYq',$,'WallB',$,$,#61,$,$,.STANDARD.);
#61=IFCLOCALPLACEMENT(#41,#5);
ENDSEC;
END-ISO-10303-21;`;

    const sMove = session(await parse(sharedAxisIfc));
    const before = worldFrames(sMove.store);
    expect(translateProduct(sMove.store, sMove.view, sMove.editor, 50, [2, 0, 0]).ok).toBe(true);
    const diff = movedIds(before, worldFrames(await parse(sMove.text())));
    expect([...diff.keys()]).toEqual([50]);
    expectVecClose(diff.get(50)!, [2, 0, 0]);

    const sRot = session(await parse(sharedAxisIfc));
    expect(rotateProductYaw(sRot.store, sRot.view, sRot.editor, 50, Math.PI / 2).ok).toBe(true);
    const reopened = session(await parse(sRot.text()));
    expectVecClose(resolveRotationState(reopened.store, reopened.view, reopened.editor, 50)!.refDirection, [0, 1, 0]);
    expectVecClose(resolveRotationState(reopened.store, reopened.view, reopened.editor, 60)!.refDirection, [1, 0, 0]);
  });

  it('splits a shared IfcLocalPlacement: re-hangs owned opening/window onto the wall copy while sibling stays put', async () => {
    const sharedLpIfc = `${HEADER}
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#51=IFCLOCALPLACEMENT(#41,#52);
#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#53=IFCCARTESIANPOINT((0.,0.,0.));
#54=IFCDIRECTION((0.,0.,1.));
#55=IFCDIRECTION((1.,0.,0.));
#50=IFCWALL('3cUkl32yn9qRSPvBJVyWYp',$,'Wall',$,$,#51,$,$,.STANDARD.);
#59=IFCFURNISHINGELEMENT('2cUkl32yn9qRSPvBJVyWYo',$,'Shelf',$,$,#51,$,$);
#60=IFCOPENINGELEMENT('1cUkl32yn9qRSPvBJVyWYq',$,'Opening',$,$,#61,$,$,.OPENING.);
#61=IFCLOCALPLACEMENT(#51,#62);
#62=IFCAXIS2PLACEMENT3D(#63,$,$);
#63=IFCCARTESIANPOINT((1.,0.,0.));
#64=IFCRELVOIDSELEMENT('0cUkl32yn9qRSPvBJVyWYr',$,$,$,#50,#60);
#70=IFCWINDOW('0dUkl32yn9qRSPvBJVyWYs',$,'Window',$,$,#71,$,$,1.,1.,$,$,$);
#71=IFCLOCALPLACEMENT(#61,#72);
#72=IFCAXIS2PLACEMENT3D(#73,$,$);
#73=IFCCARTESIANPOINT((0.,0.,0.5));
#74=IFCRELFILLSELEMENT('0eUkl32yn9qRSPvBJVyWYt',$,$,$,#60,#70);
ENDSEC;
END-ISO-10303-21;`;

    // 1. Moving Wall (#50) moves Wall (#50), Opening (#60), and Window (#70), leaving Shelf (#59) untouched.
    const s1 = session(await parse(sharedLpIfc));
    const b1 = worldFrames(s1.store);
    expect(translateProduct(s1.store, s1.view, s1.editor, 50, [3, 0, 0]).ok).toBe(true);
    const d1 = movedIds(b1, worldFrames(await parse(s1.text())));
    expect([...d1.keys()].sort((a, b) => a - b)).toEqual([50, 60, 70]);
    for (const id of [50, 60, 70]) expectVecClose(d1.get(id)!, [3, 0, 0]);

    // 2. Moving Shelf (#59) moves ONLY Shelf (#59); Wall, Opening, Window stay put.
    const s2 = session(await parse(sharedLpIfc));
    const b2 = worldFrames(s2.store);
    expect(translateProduct(s2.store, s2.view, s2.editor, 59, [0, 2, 0]).ok).toBe(true);
    const d2 = movedIds(b2, worldFrames(await parse(s2.text())));
    expect([...d2.keys()]).toEqual([59]);
    expectVecClose(d2.get(59)!, [0, 2, 0]);
  });

  it('refuses cleanly with zero writes when a shared IfcLocalPlacement has an ambiguously owned child placement', async () => {
    const ambiguousIfc = `${HEADER}
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#51=IFCLOCALPLACEMENT(#41,#5);
#50=IFCWALL('3cUkl32yn9qRSPvBJVyWYp',$,'Wall',$,$,#51,$,$,.STANDARD.);
#59=IFCFURNISHINGELEMENT('2cUkl32yn9qRSPvBJVyWYo',$,'Shelf',$,$,#51,$,$);
#60=IFCOPENINGELEMENT('1cUkl32yn9qRSPvBJVyWYq',$,'Opening',$,$,#61,$,$,.OPENING.);
#61=IFCLOCALPLACEMENT(#51,#5);
#64=IFCRELVOIDSELEMENT('0cUkl32yn9qRSPvBJVyWYr',$,$,$,#50,#60);
#70=IFCBUILDINGELEMENTPROXY('0dUkl32yn9qRSPvBJVyWYs',$,'Pipe',$,$,#71,$,$,$);
#71=IFCLOCALPLACEMENT(#61,#5);
ENDSEC;
END-ISO-10303-21;`;

    const s = session(await parse(ambiguousIfc));
    const result = translateProduct(s.store, s.view, s.editor, 50, [1, 0, 0]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('ambiguous ownership');
    expect(s.view.getMutations()).toHaveLength(0);
    expect(s.view.getNewEntities()).toHaveLength(0);

    // When #50 and its own aggregated part #59 are the ONLY direct users of #51, they count as one user:
    // #51 edits in place (0 new entities) and carries [59, 60, 70]. Adding an unrelated stranger #58 on #51
    // makes #61 a mixed owned/unowned child LP under a shared placement and refuses with 0 writes.
    const ownedCoOwnerOnly = ambiguousIfc.replace(
      'ENDSEC;\nEND-ISO',
      "#65=IFCRELAGGREGATES('0fUkl32yn9qRSPvBJVyWYu',$,$,$,#50,(#59));\nENDSEC;\nEND-ISO",
    );
    const s2 = session(await parse(ownedCoOwnerOnly));
    expect(s2.store.entityIndex.byId.has(65)).toBe(true);
    const res2 = translateProduct(s2.store, s2.view, s2.editor, 50, [1, 0, 0]);
    expect(res2.ok).toBe(true);
    if (res2.ok) expect([...(res2.carried ?? [])].sort((a, b) => a - b)).toEqual([59, 60, 70]);
    expect(resolvePlacementChain(s2.store, s2.view, s2.editor, 50)!.localPlacementId).toBe(51);
    expect(s2.view.getNewEntities().filter((e) => e.type.toUpperCase() === 'IFCLOCALPLACEMENT')).toHaveLength(0);

    const ownedPlusStranger = ownedCoOwnerOnly.replace(
      'ENDSEC;\nEND-ISO',
      "#58=IFCFURNISHINGELEMENT('2dUkl32yn9qRSPvBJVyWYz',$,'Stranger58',$,$,#51,$,$);\nENDSEC;\nEND-ISO",
    );
    const s3 = session(await parse(ownedPlusStranger));
    const res3 = translateProduct(s3.store, s3.view, s3.editor, 50, [1, 0, 0]);
    expect(res3.ok).toBe(false);
    if (!res3.ok) expect(res3.reason).toContain('ambiguous ownership');
    expect(s3.view.getMutations()).toHaveLength(0);
    expect(s3.view.getNewEntities()).toHaveLength(0);
  });

  it('keeps spatial contents following a storey on a shared IfcLocalPlacement while leaving unrelated co-owners put', async () => {
    const sharedWithStoreyIfc = `${HEADER}
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#50=IFCSLAB('3cUkl32yn9qRSPvBJVyWYp',$,'UnrelatedSlab',$,$,#41,$,$,.FLOOR.);
#60=IFCWALL('1cUkl32yn9qRSPvBJVyWYq',$,'ContainedWall',$,$,#61,$,$,.STANDARD.);
#61=IFCLOCALPLACEMENT(#41,#62);
#62=IFCAXIS2PLACEMENT3D(#63,$,$);
#63=IFCCARTESIANPOINT((5.,0.,0.));
#64=IFCRELCONTAINEDINSPATIALSTRUCTURE('0cUkl32yn9qRSPvBJVyWYr',$,$,$,(#60),#40);
ENDSEC;
END-ISO-10303-21;`;

    // Moving the unrelated slab moves ONLY the slab; storey and its contained wall stay put.
    const sSlab = session(await parse(sharedWithStoreyIfc));
    const b1 = worldFrames(sSlab.store);
    expect(translateProduct(sSlab.store, sSlab.view, sSlab.editor, 50, [1, 0, 0]).ok).toBe(true);
    const d1 = movedIds(b1, worldFrames(await parse(sSlab.text())));
    expect([...d1.keys()]).toEqual([50]);

    // Moving the storey moves the storey AND its contained wall, while the unrelated slab stays put.
    const sStorey = session(await parse(sharedWithStoreyIfc));
    const b2 = worldFrames(sStorey.store);
    expect(translateProduct(sStorey.store, sStorey.view, sStorey.editor, 40, [0, 2, 0]).ok).toBe(true);
    const d2 = movedIds(b2, worldFrames(await parse(sStorey.text())));
    expect([...d2.keys()].sort((a, b) => a - b)).toEqual([40, 60]);
    expectVecClose(d2.get(40)!, [0, 2, 0]);
    expectVecClose(d2.get(60)!, [0, 2, 0]);
  });

  it('carries ports (IfcRelConnectsPortToElement and IfcRelNests) and projections/surface features on shared IfcLocalPlacement', async () => {
    const portsAndProjectionsIfc = `${HEADER}
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#51=IFCLOCALPLACEMENT(#41,#52);
#52=IFCAXIS2PLACEMENT3D(#53,$,$);
#53=IFCCARTESIANPOINT((1.,1.,0.));
#50=IFCPUMP('3cUkl32yn9qRSPvBJVyWYp',$,'Pump',$,$,#51,$,$,$);
#59=IFCFURNISHINGELEMENT('2cUkl32yn9qRSPvBJVyWYo',$,'Stranger',$,$,#51,$,$);
#60=IFCDISTRIBUTIONPORT('1cUkl32yn9qRSPvBJVyWYq',$,'PortDirect',$,$,#51,$,$,.SINK.);
#61=IFCRELCONNECTSPORTTOELEMENT('0cUkl32yn9qRSPvBJVyWYr',$,$,$,#60,#50);
#70=IFCDISTRIBUTIONPORT('0dUkl32yn9qRSPvBJVyWYs',$,'PortChild',$,$,#71,$,$,.SOURCE.);
#71=IFCLOCALPLACEMENT(#51,#72);
#72=IFCAXIS2PLACEMENT3D(#73,$,$);
#73=IFCCARTESIANPOINT((0.,1.,0.));
#74=IFCRELNESTS('0eUkl32yn9qRSPvBJVyWYt',$,$,$,#50,(#70));
#80=IFCPROJECTIONELEMENT('0fUkl32yn9qRSPvBJVyWYu',$,'Proj',$,$,#51,$,$,.USERDEFINED.);
#81=IFCRELPROJECTSELEMENT('0gUkl32yn9qRSPvBJVyWYv',$,$,$,#50,#80);
ENDSEC;
END-ISO-10303-21;`;

    const s = session(await parse(portsAndProjectionsIfc));
    const before = worldFrames(s.store);
    expect(translateProduct(s.store, s.view, s.editor, 50, [3, 0, 0]).ok).toBe(true);
    const diff = movedIds(before, worldFrames(await parse(s.text())));
    expect([...diff.keys()].sort((a, b) => a - b)).toEqual([50, 60, 70, 80]);
    for (const id of [50, 60, 70, 80]) expectVecClose(diff.get(id)!, [3, 0, 0]);
  });

  it('preserves IfcAxis2Placement2D on shared XY move and refuses Z move or 3D rotate cleanly', async () => {
    const shared2dIfc = `${HEADER}
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#52=IFCAXIS2PLACEMENT2D(#53,#54);
#53=IFCCARTESIANPOINT((1.,2.));
#54=IFCDIRECTION((0.,1.));
#50=IFCWALL('3cUkl32yn9qRSPvBJVyWYp',$,'WallA',$,$,#51,$,$,.STANDARD.);
#51=IFCLOCALPLACEMENT(#41,#52);
#60=IFCWALL('1cUkl32yn9qRSPvBJVyWYq',$,'WallB',$,$,#61,$,$,.STANDARD.);
#61=IFCLOCALPLACEMENT(#41,#52);
ENDSEC;
END-ISO-10303-21;`;

    // XY move clones as IFCAXIS2PLACEMENT2D (never IFCAXIS2PLACEMENT3D) with #54 still in slot 1.
    const s = session(await parse(shared2dIfc));
    expect(translateProduct(s.store, s.view, s.editor, 50, [3, 4, 0]).ok).toBe(true);
    const text = s.text();
    expect(text).toMatch(/IFCAXIS2PLACEMENT2D\(#\d+,#54\)/);
    expect(text).not.toMatch(/IFCAXIS2PLACEMENT3D\(#\d+,#54,/);
    const reopened = session(await parse(text));
    expectVecClose(resolvePlacementChain(reopened.store, reopened.view, reopened.editor, 50)!.coordinates, [4, 6, 0]);
    expectVecClose(resolvePlacementChain(reopened.store, reopened.view, reopened.editor, 60)!.coordinates, [1, 2, 0]);

    // Z move refuses with zero writes.
    const sZ = session(await parse(shared2dIfc));
    expect(translateProduct(sZ.store, sZ.view, sZ.editor, 50, [0, 0, 1]).ok).toBe(false);
    expect(sZ.view.getMutations()).toHaveLength(0);

    // Rotate refuses with zero writes.
    const sR = session(await parse(shared2dIfc));
    expect(rotateProductYaw(sR.store, sR.view, sR.editor, 50, Math.PI / 2).ok).toBe(false);
    expect(sR.view.getMutations()).toHaveLength(0);
  });

  it('setProductPosition writes exact typed decimals without old + (new - old) drift', async () => {
    const s = session(await parse(SHARED_POINT_IFC));
    for (const [x, y, z] of [[12.22, -3.14, 0.07], [0.3, 19.99, 1.15], [100.05, 0.125, -4.44]] as const) {
      expect(setProductPosition(s.store, s.view, s.editor, 50, [x, y, z], { refreshAttachedTops: false }).ok).toBe(true);
      expect(resolvePlacementChain(s.store, s.view, s.editor, 50)!.coordinates).toEqual([x, y, z]);
    }
    expect(s.text()).toContain('IFCCARTESIANPOINT((100.05,0.125,-4.44))');
  });

  it('caches IfcRelAggregates reads once per edit even with many co-owners on one placement', async () => {
    const members = Array.from({ length: 20 }, (_, i) =>
      `#${100 + i}=IFCMEMBER('1cUkl32yn9qRSPvBJV${String(i).padStart(4, '0')}',$,'M${i}',$,$,#51,$,$,$);`,
    ).join('\n');
    const relList = Array.from({ length: 20 }, (_, i) => `#${100 + i}`).join(',');
    const manyIfc = `${HEADER}
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#51=IFCLOCALPLACEMENT(#41,#5);
#50=IFCELEMENTASSEMBLY('3cUkl32yn9qRSPvBJVyWYp',$,'Asm',$,$,#51,$,$,$,$);
${members}
#200=IFCRELAGGREGATES('0cUkl32yn9qRSPvBJVyWYr',$,$,$,#50,(${relList}));
#210=IFCWALL('2cUkl32yn9qRSPvBJVyWYo',$,'Stranger',$,$,#51,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;`;
    const s = session(await parse(manyIfc));
    let relReads = 0;
    const defaultReader = (store: IfcDataStore, id: number) => {
      const ref = store.entityIndex?.byId?.get(id);
      return ref ? (new EntityExtractor(store.source).extractEntity(ref)?.attributes ?? null) : null;
    };
    placementCore.setSourceAttrsReader((store, id) => {
      if (id === 200) relReads++;
      return defaultReader(store, id);
    });
    try {
      expect(translateProduct(s.store, s.view, s.editor, 210, [1, 0, 0]).ok).toBe(true);
      expect(relReads).toBeLessThanOrEqual(1);
    } finally {
      placementCore.setSourceAttrsReader(defaultReader);
    }
  });

  it('resizeRectangleWall clones shared point/direction and refuses shared profile', async () => {
    const wallResizeIfc = `${HEADER}
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#54=IFCDIRECTION((0.,0.,1.));
#55=IFCDIRECTION((1.,0.,0.));
#50=IFCWALL('3cUkl32yn9qRSPvBJVyWYp',$,'WallA',$,$,#51,#56,$,.STANDARD.);
#51=IFCLOCALPLACEMENT(#41,#52);
#52=IFCAXIS2PLACEMENT3D(#4,#54,#55);
#56=IFCPRODUCTDEFINITIONSHAPE($,$,(#57));
#57=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#58));
#58=IFCEXTRUDEDAREASOLID(#59,#5,#54,3.);
#59=IFCRECTANGLEPROFILEDEF(.AREA.,$,#70,4.,0.2);
#70=IFCAXIS2PLACEMENT2D(#71,$);
#71=IFCCARTESIANPOINT((2.,0.));
#60=IFCWALL('1cUkl32yn9qRSPvBJVyWYq',$,'WallB',$,$,#61,#66,$,.STANDARD.);
#61=IFCLOCALPLACEMENT(#41,#62);
#62=IFCAXIS2PLACEMENT3D(#4,#54,#55);
#66=IFCPRODUCTDEFINITIONSHAPE($,$,(#67));
#67=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#68));
#68=IFCEXTRUDEDAREASOLID(#69,#5,#54,3.);
#69=IFCRECTANGLEPROFILEDEF(.AREA.,$,#72,4.,0.2);
#72=IFCAXIS2PLACEMENT2D(#73,$);
#73=IFCCARTESIANPOINT((2.,0.));
ENDSEC;
END-ISO-10303-21;`;

    const s = session(await parse(wallResizeIfc));
    const before = worldFrames(s.store);
    const res = resizeRectangleWall(s.store, s.view, s.editor, 50, [1, 1, 0], [1, 7, 0]);
    expect(res.ok).toBe(true);
    const reopened = session(await parse(s.text()));
    const diff = movedIds(before, worldFrames(reopened.store));
    expect([...diff.keys()]).toEqual([50]);
    expectVecClose(resolveRotationState(reopened.store, reopened.view, reopened.editor, 50)!.refDirection, [0, 1, 0]);
    expectVecClose(resolveRotationState(reopened.store, reopened.view, reopened.editor, 60)!.refDirection, [1, 0, 0]);

    // Shared profile is refused with zero writes.
    const sharedProfile = wallResizeIfc.replace('#68=IFCEXTRUDEDAREASOLID(#69,#5,#54,3.);', '#68=IFCEXTRUDEDAREASOLID(#59,#5,#54,3.);');
    const sShared = session(await parse(sharedProfile));
    const refused = resizeRectangleWall(sShared.store, sShared.view, sShared.editor, 50, [1, 1, 0], [1, 7, 0]);
    expect(refused.ok).toBe(false);
    expect(sShared.view.getMutations()).toHaveLength(0);

    // Two walls with independent Bodies and Axis polylines sharing only the end point: resizing A leaves B's Axis untouched.
    const sharedAxisEndIfc = wallResizeIfc
      .replace('#56=IFCPRODUCTDEFINITIONSHAPE($,$,(#57));', '#56=IFCPRODUCTDEFINITIONSHAPE($,$,(#57,#80));')
      .replace('#66=IFCPRODUCTDEFINITIONSHAPE($,$,(#67));', '#66=IFCPRODUCTDEFINITIONSHAPE($,$,(#67,#85));')
      .replace('ENDSEC;\nEND-ISO', `
#80=IFCSHAPEREPRESENTATION(#11,'Axis','Curve2D',(#81));
#81=IFCPOLYLINE((#82,#83));
#82=IFCCARTESIANPOINT((0.,0.));
#83=IFCCARTESIANPOINT((4.,0.));
#85=IFCSHAPEREPRESENTATION(#11,'Axis','Curve2D',(#86));
#86=IFCPOLYLINE((#87,#83));
#87=IFCCARTESIANPOINT((0.,0.));
ENDSEC;\nEND-ISO`);
    const sAxis = session(await parse(sharedAxisEndIfc));
    expect(sAxis.store.entityIndex.byId.has(81)).toBe(true);
    expect(sAxis.store.entityIndex.byId.has(86)).toBe(true);
    expect(resizeRectangleWall(sAxis.store, sAxis.view, sAxis.editor, 50, [0, 0, 0], [7, 0, 0]).ok).toBe(true);
    const reopenedAxis = session(await parse(sAxis.text()));
    const polyA = readAttributes(reopenedAxis.store, reopenedAxis.view, reopenedAxis.editor, 81)![0] as unknown[];
    const polyB = readAttributes(reopenedAxis.store, reopenedAxis.view, reopenedAxis.editor, 86)![0] as unknown[];
    expectVecClose(readAttributes(reopenedAxis.store, reopenedAxis.view, reopenedAxis.editor, refId(polyA[1])!)![0] as number[], [7, 0]);
    expectVecClose(readAttributes(reopenedAxis.store, reopenedAxis.view, reopenedAxis.editor, refId(polyB[1])!)![0] as number[], [4, 0]);
  });

  it('ensureOwnedRecord clones shared records losslessly (enums, #12 strings, real/literal/typed markers) and refuses unknown values', async () => {
    const sharedProfileIfc = `${HEADER}
#54=IFCDIRECTION((0.,0.,1.));
#59=IFCRECTANGLEPROFILEDEF(.AREA.,'#12',#70,0.4,0.3);
#70=IFCAXIS2PLACEMENT2D(#71,$);
#71=IFCCARTESIANPOINT((0.,0.));
#58=IFCEXTRUDEDAREASOLID(#59,#5,#54,3.);
#68=IFCEXTRUDEDAREASOLID(#59,#5,#54,3.);
#57=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#58));
#67=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#58));
#90=IFCPROPERTYSINGLEVALUE('Tag',$,IFCLABEL('hello'),$);
#91=IFCPROPERTYSET('0hUkl32yn9qRSPvBJVyWYw',$,'P1',$,(#90));
#92=IFCPROPERTYSET('0iUkl32yn9qRSPvBJVyWYx',$,'P2',$,(#90));
#93=IFCPRODUCTDEFINITIONSHAPE($,$,(#57));
#94=IFCSHAPEASPECT((#57),'Core',$,.T.,#93);
#95=IFCSHAPEASPECT((#57),'Finish',$,.F.,#93);
#96=IFCSHAPEASPECT((#57),'Unknown',$,.U.,#93);
#97=IFCRELASSIGNSTOGROUP('0nUkl32yn9qRSPvBJVyWZc',$,$,$,(#94,#95,#96),$,#91);
#98=IFCRELASSIGNSTOGROUP('0oUkl32yn9qRSPvBJVyWZd',$,$,$,(#94,#95,#96),$,#92);
ENDSEC;
END-ISO-10303-21;`;

    const s = session(await parse(sharedProfileIfc));
    expect(placementCore.ensureOwnedRecord).toBeTypeOf('function');
    const ensureOwnedRecord = placementCore.ensureOwnedRecord;
    // List-ref slot: clone shared IfcExtrudedAreaSolid #58 on #57.Items (slot 3).
    const solid = ensureOwnedRecord(s.store, s.view, s.editor, 58, 57, 3);
    expect(solid.ok && solid.copied && solid.recordId !== 58).toBe(true);
    if (!solid.ok) return;
    // Single-ref slot: clone shared IfcRectangleProfileDef #59 on the cloned solid's SweptArea (slot 0).
    const profile = ensureOwnedRecord(s.store, s.view, s.editor, 59, solid.recordId, 0);
    expect(profile.ok && profile.copied && profile.recordId !== 59).toBe(true);
    if (!profile.ok) return;
    // Second call on now-owned profile does not copy again.
    const second = ensureOwnedRecord(s.store, s.view, s.editor, profile.recordId, solid.recordId, 0);
    expect(second).toEqual({ ok: true, recordId: profile.recordId, copied: false });
    s.editor.setPositionalAttribute(profile.recordId, 3, 0.8);

    // Source typed SELECT value IFCLABEL('hello') is preserved word-for-word.
    const prop = ensureOwnedRecord(s.store, s.view, s.editor, 90, 91, 4);
    expect(prop.ok && prop.copied).toBe(true);
    if (!prop.ok) return;

    // Logical/Boolean attributes (.T., .F., .U.) stay unquoted STEP tokens, not strings.
    const aspT = ensureOwnedRecord(s.store, s.view, s.editor, 94, 97, 4);
    const aspF = ensureOwnedRecord(s.store, s.view, s.editor, 95, 97, 4);
    const aspU = ensureOwnedRecord(s.store, s.view, s.editor, 96, 97, 4);
    expect(aspT.ok && aspT.copied && aspF.ok && aspF.copied && aspU.ok && aspU.copied).toBe(true);
    if (!aspT.ok || !aspF.ok || !aspU.ok) return;

    // Overlay marker objects ({ real }, { literal }, { typed }) are preserved losslessly.
    const marked = s.editor.addEntity('IfcPropertySingleValue', [{ literal: '$' }, null, { typed: { type: 'IFCLENGTHMEASURE', value: 5 } }, null]).expressId;
    const h1 = s.editor.addEntity('IfcPropertySet', ['0jUkl32yn9qRSPvBJVyWYy', null, 'P3', null, [`#${marked}`]]).expressId;
    s.editor.addEntity('IfcPropertySet', ['0kUkl32yn9qRSPvBJVyWYz', null, 'P4', null, [`#${marked}`]]);
    const markedClone = ensureOwnedRecord(s.store, s.view, s.editor, marked, h1, 4);
    expect(markedClone.ok && markedClone.copied).toBe(true);
    if (!markedClone.ok) return;

    const exported = s.text();
    expect(exported).toContain(`#${profile.recordId}=IFCRECTANGLEPROFILEDEF(.AREA.,'#12',#70,0.8,0.3);`);
    expect(exported).toContain(`#${prop.recordId}=IFCPROPERTYSINGLEVALUE('Tag',$,IFCLABEL('hello'),$);`);
    expect(exported).toContain(`#${aspT.recordId}=IFCSHAPEASPECT((#57),'Core',$,.T.,#93);`);
    expect(exported).toContain(`#${aspF.recordId}=IFCSHAPEASPECT((#57),'Finish',$,.F.,#93);`);
    expect(exported).toContain(`#${aspU.recordId}=IFCSHAPEASPECT((#57),'Unknown',$,.U.,#93);`);
    expect(exported).toContain(`#${markedClone.recordId}=IFCPROPERTYSINGLEVALUE('$',$,IFCLENGTHMEASURE(5.),$);`);

    // Unsupported object attribute refuses with zero writes.
    const bad = s.editor.addEntity('IfcPropertySingleValue', ['Bad', null, ({ unsupported: true } as unknown as null), null]).expressId;
    const bh1 = s.editor.addEntity('IfcPropertySet', ['0lUkl32yn9qRSPvBJVyWZa', null, 'P5', null, [`#${bad}`]]).expressId;
    s.editor.addEntity('IfcPropertySet', ['0mUkl32yn9qRSPvBJVyWZb', null, 'P6', null, [`#${bad}`]]);
    const mutsBefore = s.view.getMutations().length;
    const badClone = ensureOwnedRecord(s.store, s.view, s.editor, bad, bh1, 4);
    expect(badClone.ok).toBe(false);
    expect(s.view.getMutations().length).toBe(mutsBefore);
  });

  it('fixed-seed randomized sequence matches an unshared reference model after every exported step', async () => {
    const sharedModel = `${HEADER}
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#54=IFCDIRECTION((0.,0.,1.));
#55=IFCDIRECTION((1.,0.,0.));
#50=IFCWALL('3cUkl32yn9qRSPvBJVyWYp',$,'W1',$,$,#51,$,$,.STANDARD.);
#51=IFCLOCALPLACEMENT(#41,#52);
#52=IFCAXIS2PLACEMENT3D(#4,#54,#55);
#60=IFCWALL('1cUkl32yn9qRSPvBJVyWYq',$,'W2',$,$,#61,$,$,.STANDARD.);
#61=IFCLOCALPLACEMENT(#41,#52);
#70=IFCWALL('2cUkl32yn9qRSPvBJVyWYr',$,'W3',$,$,#71,$,$,.STANDARD.);
#71=IFCLOCALPLACEMENT(#41,#72);
#72=IFCAXIS2PLACEMENT3D(#4,#54,#55);
#80=IFCFURNISHINGELEMENT('4cUkl32yn9qRSPvBJVyWYs',$,'Shelf',$,$,#71,$,$);
ENDSEC;
END-ISO-10303-21;`;
    const unsharedModel = `${HEADER}
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#50=IFCWALL('3cUkl32yn9qRSPvBJVyWYp',$,'W1',$,$,#51,$,$,.STANDARD.);
#51=IFCLOCALPLACEMENT(#41,#52);
#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#53=IFCCARTESIANPOINT((0.,0.,0.));
#54=IFCDIRECTION((0.,0.,1.));
#55=IFCDIRECTION((1.,0.,0.));
#60=IFCWALL('1cUkl32yn9qRSPvBJVyWYq',$,'W2',$,$,#61,$,$,.STANDARD.);
#61=IFCLOCALPLACEMENT(#41,#62);
#62=IFCAXIS2PLACEMENT3D(#63,#64,#65);
#63=IFCCARTESIANPOINT((0.,0.,0.));
#64=IFCDIRECTION((0.,0.,1.));
#65=IFCDIRECTION((1.,0.,0.));
#70=IFCWALL('2cUkl32yn9qRSPvBJVyWYr',$,'W3',$,$,#71,$,$,.STANDARD.);
#71=IFCLOCALPLACEMENT(#41,#72);
#72=IFCAXIS2PLACEMENT3D(#73,#74,#75);
#73=IFCCARTESIANPOINT((0.,0.,0.));
#74=IFCDIRECTION((0.,0.,1.));
#75=IFCDIRECTION((1.,0.,0.));
#80=IFCFURNISHINGELEMENT('4cUkl32yn9qRSPvBJVyWYs',$,'Shelf',$,$,#81,$,$);
#81=IFCLOCALPLACEMENT(#41,#82);
#82=IFCAXIS2PLACEMENT3D(#83,#84,#85);
#83=IFCCARTESIANPOINT((0.,0.,0.));
#84=IFCDIRECTION((0.,0.,1.));
#85=IFCDIRECTION((1.,0.,0.));
ENDSEC;
END-ISO-10303-21;`;

    const sShared = session(await parse(sharedModel));
    const sRef = session(await parse(unsharedModel));
    const ids = [50, 60, 70, 80];
    let seed = 15403;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

    for (let step = 0; step < 30; step++) {
      const id = ids[Math.floor(rand() * ids.length)]!;
      const op = step % 3;
      if (op === 0) {
        const d: [number, number, number] = [Math.round((rand() * 4 - 2) * 100) / 100, Math.round((rand() * 4 - 2) * 100) / 100, 0];
        expect(translateProduct(sShared.store, sShared.view, sShared.editor, id, d, { refreshAttachedTops: false }).ok).toBe(true);
        expect(translateProduct(sRef.store, sRef.view, sRef.editor, id, d, { refreshAttachedTops: false }).ok).toBe(true);
      } else if (op === 1) {
        const p: [number, number, number] = [Math.round((rand() * 20 - 10) * 100) / 100, Math.round((rand() * 20 - 10) * 100) / 100, 0];
        expect(setProductPosition(sShared.store, sShared.view, sShared.editor, id, p, { refreshAttachedTops: false }).ok).toBe(true);
        expect(setProductPosition(sRef.store, sRef.view, sRef.editor, id, p, { refreshAttachedTops: false }).ok).toBe(true);
      } else {
        const yaw = (Math.floor(rand() * 7) - 3) * (Math.PI / 6);
        expect(rotateProductYaw(sShared.store, sShared.view, sShared.editor, id, yaw).ok).toBe(true);
        expect(rotateProductYaw(sRef.store, sRef.view, sRef.editor, id, yaw).ok).toBe(true);
      }
      const fShared = worldFrames(await parse(sShared.text()));
      const fRef = worldFrames(await parse(sRef.text()));
      for (const checkId of [40, ...ids]) {
        expectVecClose(fShared.get(checkId)!.o, fRef.get(checkId)!.o, 1e-6);
        expectVecClose(fShared.get(checkId)!.x, fRef.get(checkId)!.x, 1e-6);
      }
    }
  });

  it('ancestor co-owner on shared IfcLocalPlacement does not block moving its child, while competing parents refuse and loops terminate', async () => {
    // 1. Site (#20), Building (#30), Storey (#40) share #51; Wall (#50) hangs from #51.
    const spatialShare = `${HEADER}
#20=IFCSITE('1aUkl32yn9qRSPvBJVyWYa',$,'Site',$,$,#51,$,$,.ELEMENT.,$,$,$,$,$);
#30=IFCBUILDING('1bUkl32yn9qRSPvBJVyWYb',$,'Bldg',$,$,#51,$,$,.ELEMENT.,$,$,$);
#40=IFCBUILDINGSTOREY('1cUkl32yn9qRSPvBJVyWYc',$,'L1',$,$,#51,$,$,.ELEMENT.,0.);
#51=IFCLOCALPLACEMENT($,#5);
#50=IFCWALL('1dUkl32yn9qRSPvBJVyWYd',$,'W1',$,$,#52,$,$,.STANDARD.);
#52=IFCLOCALPLACEMENT(#51,#5);
#100=IFCRELAGGREGATES('1eUkl32yn9qRSPvBJVyWYe',$,$,$,#20,(#30));
#101=IFCRELAGGREGATES('1fUkl32yn9qRSPvBJVyWYf',$,$,$,#30,(#40));
#102=IFCRELCONTAINEDINSPATIALSTRUCTURE('1gUkl32yn9qRSPvBJVyWYg',$,$,$,(#50),#40);
ENDSEC;
END-ISO-10303-21;`;

    // Move Building -> Building, Storey, Wall follow; Site stays.
    const sBldg = session(await parse(spatialShare));
    const bBldg = worldFrames(sBldg.store);
    expect(translateProduct(sBldg.store, sBldg.view, sBldg.editor, 30, [2, 0, 0]).ok).toBe(true);
    expect([...movedIds(bBldg, worldFrames(await parse(sBldg.text()))).keys()].sort((a, b) => a - b)).toEqual([30, 40, 50]);

    // Move Storey -> Storey and Wall follow; Site and Building stay.
    const sStorey = session(await parse(spatialShare));
    const bStorey = worldFrames(sStorey.store);
    expect(translateProduct(sStorey.store, sStorey.view, sStorey.editor, 40, [2, 0, 0]).ok).toBe(true);
    expect([...movedIds(bStorey, worldFrames(await parse(sStorey.text()))).keys()].sort((a, b) => a - b)).toEqual([40, 50]);

    // 2. Storey (#40) & Slab (#50) share #51; Slab has Opening (#60) hanging from #51 (plus #61 on #51) and Window (#65) in Opening.
    const slabOpeningShare = `${HEADER}
#40=IFCBUILDINGSTOREY('2aUkl32yn9qRSPvBJVyWYa',$,'L1',$,$,#51,$,$,.ELEMENT.,0.);
#51=IFCLOCALPLACEMENT($,#5);
#50=IFCSLAB('2bUkl32yn9qRSPvBJVyWYb',$,'Slab',$,$,#51,$,$,.FLOOR.);
#60=IFCOPENINGELEMENT('2cUkl32yn9qRSPvBJVyWYc',$,'Open1',$,$,#62,$,$,.OPENING.);
#62=IFCLOCALPLACEMENT(#51,#5);
#65=IFCWINDOW('2dUkl32yn9qRSPvBJVyWYd',$,'Win',$,$,#66,$,$,1.,1.,$,$,$);
#66=IFCLOCALPLACEMENT(#51,#5);
#100=IFCRELCONTAINEDINSPATIALSTRUCTURE('2eUkl32yn9qRSPvBJVyWYe',$,$,$,(#50,#65),#40);
#101=IFCRELVOIDSELEMENT('2fUkl32yn9qRSPvBJVyWYf',$,$,$,#50,#60);
#102=IFCRELFILLSELEMENT('2gUkl32yn9qRSPvBJVyWYg',$,$,$,#60,#65);
ENDSEC;
END-ISO-10303-21;`;
    const sSlab = session(await parse(slabOpeningShare));
    const bSlab = worldFrames(sSlab.store);
    expect(translateProduct(sSlab.store, sSlab.view, sSlab.editor, 50, [3, 0, 0]).ok).toBe(true);
    expect([...movedIds(bSlab, worldFrames(await parse(sSlab.text()))).keys()].sort((a, b) => a - b)).toEqual([50, 60, 65]);

    // 3. Wall (#50) & Opening (#60) share #51, Window (#65) hangs from #51 -> move Opening moves Opening + Window, Wall stays.
    const openWinShare = `${HEADER}
#51=IFCLOCALPLACEMENT($,#5);
#50=IFCWALL('3aUkl32yn9qRSPvBJVyWYa',$,'W',$,$,#51,$,$,.STANDARD.);
#60=IFCOPENINGELEMENT('3bUkl32yn9qRSPvBJVyWYb',$,'O',$,$,#51,$,$,.OPENING.);
#65=IFCWINDOW('3cUkl32yn9qRSPvBJVyWYc',$,'Win',$,$,#66,$,$,1.,1.,$,$,$);
#66=IFCLOCALPLACEMENT(#51,#5);
#101=IFCRELVOIDSELEMENT('3dUkl32yn9qRSPvBJVyWYd',$,$,$,#50,#60);
#102=IFCRELFILLSELEMENT('3eUkl32yn9qRSPvBJVyWYe',$,$,$,#60,#65);
ENDSEC;
END-ISO-10303-21;`;
    const sOpen = session(await parse(openWinShare));
    const bOpen = worldFrames(sOpen.store);
    expect(translateProduct(sOpen.store, sOpen.view, sOpen.editor, 60, [1, 0, 0]).ok).toBe(true);
    expect([...movedIds(bOpen, worldFrames(await parse(sOpen.text()))).keys()].sort((a, b) => a - b)).toEqual([60, 65]);

    // 4. Assembly (#50) & Member (#60) share #51, Member has Part (#70) -> move Member moves Member + Part, Assembly stays.
    const asmMemberShare = `${HEADER}
#51=IFCLOCALPLACEMENT($,#5);
#50=IFCELEMENTASSEMBLY('4aUkl32yn9qRSPvBJVyWYa',$,'Asm',$,$,#51,$,$,$,$);
#60=IFCMEMBER('4bUkl32yn9qRSPvBJVyWYb',$,'Mem',$,$,#51,$,$,.MEMBER.);
#70=IFCBUILDINGELEMENTPART('4cUkl32yn9qRSPvBJVyWYc',$,'Part',$,$,#51,$,$,$);
#101=IFCRELAGGREGATES('4dUkl32yn9qRSPvBJVyWYd',$,$,$,#50,(#60));
#102=IFCRELAGGREGATES('4eUkl32yn9qRSPvBJVyWYe',$,$,$,#60,(#70));
ENDSEC;
END-ISO-10303-21;`;
    const sMem = session(await parse(asmMemberShare));
    const bMem = worldFrames(sMem.store);
    expect(translateProduct(sMem.store, sMem.view, sMem.editor, 60, [1, 0, 0]).ok).toBe(true);
    expect([...movedIds(bMem, worldFrames(await parse(sMem.text()))).keys()].sort((a, b) => a - b)).toEqual([60, 70]);

    // 5. Two unrelated competing parents (#50 and #55) sharing #51 both aggregate #70 -> refused with 0 writes.
    const competingParents = `${HEADER}
#51=IFCLOCALPLACEMENT($,#5);
#50=IFCELEMENTASSEMBLY('5aUkl32yn9qRSPvBJVyWYa',$,'Asm1',$,$,#51,$,$,$,$);
#55=IFCELEMENTASSEMBLY('5bUkl32yn9qRSPvBJVyWYb',$,'Asm2',$,$,#51,$,$,$,$);
#70=IFCBUILDINGELEMENTPART('5cUkl32yn9qRSPvBJVyWYc',$,'Part',$,$,#51,$,$,$);
#101=IFCRELAGGREGATES('5dUkl32yn9qRSPvBJVyWYd',$,$,$,#50,(#70));
#102=IFCRELAGGREGATES('5eUkl32yn9qRSPvBJVyWYe',$,$,$,#55,(#70));
ENDSEC;
END-ISO-10303-21;`;
    const sComp = session(await parse(competingParents));
    expect(translateProduct(sComp.store, sComp.view, sComp.editor, 50, [1, 0, 0]).ok).toBe(false);
    expect(sComp.view.getMutations()).toHaveLength(0);

    // 6. Ownership cycle (#50 owns #60 and #60 owns #50) sharing #51 -> terminates and moves both.
    const cycleShare = `${HEADER}
#51=IFCLOCALPLACEMENT($,#5);
#50=IFCELEMENTASSEMBLY('6aUkl32yn9qRSPvBJVyWYa',$,'A',$,$,#51,$,$,$,$);
#60=IFCELEMENTASSEMBLY('6bUkl32yn9qRSPvBJVyWYb',$,'B',$,$,#51,$,$,$,$);
#101=IFCRELAGGREGATES('6cUkl32yn9qRSPvBJVyWYc',$,$,$,#50,(#60));
#102=IFCRELAGGREGATES('6dUkl32yn9qRSPvBJVyWYd',$,$,$,#60,(#50));
ENDSEC;
END-ISO-10303-21;`;
    const sCycle = session(await parse(cycleShare));
    const bCycle = worldFrames(sCycle.store);
    expect(translateProduct(sCycle.store, sCycle.view, sCycle.editor, 50, [1, 0, 0]).ok).toBe(true);
    expect([...movedIds(bCycle, worldFrames(await parse(sCycle.text()))).keys()].sort((a, b) => a - b)).toEqual([50, 60]);
  });

  it('sole LP user carries all relative followers (tree+apples, road+markings, storey+space) on move and rotate, while shared LP/point/direction splits cleanly (#15403)', async () => {
    // 1. Tree (#50) alone on #51 -> Branch (#60 on #61->#51) -> Apple (#70 on #71->#61), no IFC relation.
    //    Also a stranger (#90) sharing ONLY #51's point (#53) and direction (#55) via its own #91/#92.
    const treeApples = `${HEADER}
#53=IFCCARTESIANPOINT((1.,2.,0.));
#54=IFCDIRECTION((0.,0.,1.));
#55=IFCDIRECTION((1.,0.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#51=IFCLOCALPLACEMENT($,#52);
#50=IFCBUILDINGELEMENTPROXY('7aUkl32yn9qRSPvBJVyWYa',$,'Tree',$,$,#51,$,$,$);
#61=IFCLOCALPLACEMENT(#51,#62);
#62=IFCAXIS2PLACEMENT3D(#63,#54,#55);
#63=IFCCARTESIANPOINT((0.,1.,0.));
#60=IFCBUILDINGELEMENTPROXY('7bUkl32yn9qRSPvBJVyWYb',$,'Branch',$,$,#61,$,$,$);
#71=IFCLOCALPLACEMENT(#61,#72);
#72=IFCAXIS2PLACEMENT3D(#73,#54,#55);
#73=IFCCARTESIANPOINT((0.5,0.,0.));
#70=IFCBUILDINGELEMENTPROXY('7cUkl32yn9qRSPvBJVyWYc',$,'Apple',$,$,#71,$,$,$);
#91=IFCLOCALPLACEMENT($,#92);
#92=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#90=IFCWALL('7dUkl32yn9qRSPvBJVyWYd',$,'StrangerSharingPointDir',$,$,#91,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;`;
    const sTree = session(await parse(treeApples));
    const bTree = worldFrames(sTree.store);
    const moveRes = translateProduct(sTree.store, sTree.view, sTree.editor, 50, [3, 0, 0]);
    expect(moveRes.ok).toBe(true);
    if (moveRes.ok) expect([...(moveRes.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
    const diffMove = movedIds(bTree, worldFrames(await parse(sTree.text())));
    expect([...diffMove.keys()].sort((a, b) => a - b)).toEqual([50, 60, 70]);
    expectVecClose(diffMove.get(70)!, [3, 0, 0]);

    // Rotate Tree -> Branch and Apple rotate along and are in carried, while Stranger #90 keeps its direction.
    const rotRes = rotateProductYaw(sTree.store, sTree.view, sTree.editor, 50, Math.PI / 2);
    expect(rotRes.ok).toBe(true);
    if (rotRes.ok) expect([...(rotRes.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
    const afterRot = worldFrames(await parse(sTree.text()));
    expectVecClose(afterRot.get(50)!.x, [0, 1, 0]);
    expectVecClose(afterRot.get(60)!.x, [0, 1, 0]);
    expectVecClose(afterRot.get(70)!.x, [0, 1, 0]);
    expectVecClose(afterRot.get(90)!.x, [1, 0, 0]);

    // 1b. Sole LP user (#50) whose relative child LP (#61) mixes an owned part (#60) with an unlinked follower (#70):
    //     #51 is NOT shared, so moving #50 still succeeds in place and carries both #60 and #70 (e.g. Site->Railway->Signal).
    const treeMixedSubtreeUnshared = treeApples.replace(
      'ENDSEC;\nEND-ISO',
      `#96=IFCRELAGGREGATES('7fUkl32yn9qRSPvBJVyWYf',$,$,$,#50,(#60));\nENDSEC;\nEND-ISO`,
    );
    const sMixedUnshared = session(await parse(treeMixedSubtreeUnshared));
    expect(sMixedUnshared.store.entityIndex.byId.has(96)).toBe(true);
    const bMixedUnshared = worldFrames(sMixedUnshared.store);
    const mixedUnsharedMove = translateProduct(sMixedUnshared.store, sMixedUnshared.view, sMixedUnshared.editor, 50, [2, 0, 0]);
    expect(mixedUnsharedMove.ok).toBe(true);
    if (mixedUnsharedMove.ok) expect([...(mixedUnsharedMove.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
    expect([...movedIds(bMixedUnshared, worldFrames(await parse(sMixedUnshared.text()))).keys()].sort((a, b) => a - b)).toEqual([50, 60, 70]);

    // 1c. String labels containing "#51" / "#51 West" on an unrelated or newly created product must never count as co-owners of #51.
    for (const label of ['#51', '#51 West']) {
      const sLabel = session(await parse(treeApples));
      const bLabel = worldFrames(sLabel.store);
      sLabel.editor.setAttribute(90, 'Name', label);
      sLabel.editor.addEntity('IfcWall', ['0gUkl32yn9qRSPvBJVyWYg', null, { literal: `'${label}'` }, null, null, null, null, null, '.STANDARD.']);
      const resLabel = translateProduct(sLabel.store, sLabel.view, sLabel.editor, 50, [3, 0, 0]);
      expect(resLabel.ok).toBe(true);
      if (resLabel.ok) {
        expect([...(resLabel.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
        expect(resolvePlacementChain(sLabel.store, sLabel.view, sLabel.editor, 50)?.localPlacementId).toBe(51);
      }
      const dLabel = movedIds(bLabel, worldFrames(await parse(sLabel.text())));
      expect([...dLabel.keys()].sort((a, b) => a - b)).toEqual([50, 60, 70]);
      expectVecClose(dLabel.get(70)!, [3, 0, 0]);
      const rotLabel = rotateProductYaw(sLabel.store, sLabel.view, sLabel.editor, 50, Math.PI / 2);
      expect(rotLabel.ok).toBe(true);
      if (rotLabel.ok) expect([...(rotLabel.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
      const afterRotLabel = worldFrames(await parse(sLabel.text()));
      expectVecClose(afterRotLabel.get(60)!.x, [0, 1, 0]);
      expectVecClose(afterRotLabel.get(70)!.x, [0, 1, 0]);
      expectVecClose(afterRotLabel.get(90)!.x, [1, 0, 0]);
    }

    // 1d. Retyped known products (`setEntityType(90, 'IfcSlab')`) with `Name='#51'` / `'#51 West'` or `Representation='#51'`
    //     must still check `ObjectPlacement` specifically, independent of warming the log cache before or after retype (#15403).
    for (const warmMode of ['cold', 'warm-before-retype', 'warm-before-move'] as const) {
      for (const label of ['#51', '#51 West']) {
        const sRetype = session(await parse(treeApples));
        const bRetype = worldFrames(sRetype.store);
        if (warmMode === 'warm-before-retype') {
          // Warm the mutation-log reference cache before retyping #90.
          expect(translateProduct(sRetype.store, sRetype.view, sRetype.editor, 90, [0.5, 0, 0]).ok).toBe(true);
          expect(translateProduct(sRetype.store, sRetype.view, sRetype.editor, 90, [-0.5, 0, 0]).ok).toBe(true);
        }
        sRetype.view.setEntityType(90, 'IfcSlab');
        sRetype.editor.setAttribute(90, 'Name', label);
        sRetype.editor.setAttribute(90, 'Representation', '#51');
        if (warmMode === 'warm-before-move') {
          expect(translateProduct(sRetype.store, sRetype.view, sRetype.editor, 90, [0.25, 0, 0]).ok).toBe(true);
          expect(translateProduct(sRetype.store, sRetype.view, sRetype.editor, 90, [-0.25, 0, 0]).ok).toBe(true);
        }
        const resRetype = translateProduct(sRetype.store, sRetype.view, sRetype.editor, 50, [3, 0, 0]);
        expect(resRetype.ok).toBe(true);
        if (resRetype.ok) {
          expect([...(resRetype.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
          expect(resRetype.leftBehind ?? []).toEqual([]);
          expect(resolvePlacementChain(sRetype.store, sRetype.view, sRetype.editor, 50)?.localPlacementId).toBe(51);
        }
        const dRetype = movedIds(bRetype, worldFrames(await parse(sRetype.text())));
        expect([...dRetype.keys()].sort((a, b) => a - b)).toEqual([50, 60, 70]);
        expectVecClose(dRetype.get(60)!, [3, 0, 0]);
        expectVecClose(dRetype.get(70)!, [3, 0, 0]);
      }
      // Conversely, a real historical ObjectPlacement (`@5 = '#51'` then back to `#91`) on a retyped product MUST split #51 regardless of warmMode.
      const sRealRef = session(await parse(treeApples));
      if (warmMode === 'warm-before-retype') {
        expect(translateProduct(sRealRef.store, sRealRef.view, sRealRef.editor, 90, [0.25, 0, 0]).ok).toBe(true);
      }
      sRealRef.editor.setPositionalAttribute(90, 5, '#51');
      sRealRef.editor.setPositionalAttribute(90, 5, '#91');
      if (warmMode === 'warm-before-move') {
        expect(translateProduct(sRealRef.store, sRealRef.view, sRealRef.editor, 90, [-0.25, 0, 0]).ok).toBe(true);
      }
      sRealRef.view.setEntityType(90, 'IfcSlab');
      const resRealRef = translateProduct(sRealRef.store, sRealRef.view, sRealRef.editor, 50, [3, 0, 0]);
      expect(resRealRef.ok).toBe(true);
      if (resRealRef.ok) {
        expect(resRealRef.carried ?? []).toEqual([]);
        expect([...(resRealRef.leftBehind ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
        expect(resolvePlacementChain(sRealRef.store, sRealRef.view, sRealRef.editor, 50)?.localPlacementId).not.toBe(51);
      }
    }

    // 2. Same tree with a direct Stranger (#95) on #51 itself -> #51 splits, Stranger and unowned apples stay on #51
    //    and `leftBehind` reports the unowned followers (#60, #70) so the UI can surface a non-silent notice.
    const treeSharedLp = treeApples.replace(
      'ENDSEC;\nEND-ISO',
      `#95=IFCWALL('7eUkl32yn9qRSPvBJVyWYe',$,'DirectStranger',$,$,#51,$,$,.STANDARD.);\nENDSEC;\nEND-ISO`,
    );
    const sSharedTree = session(await parse(treeSharedLp));
    expect(sSharedTree.store.entityIndex.byId.has(95)).toBe(true);
    const bSharedTree = worldFrames(sSharedTree.store);
    const sharedMove = translateProduct(sSharedTree.store, sSharedTree.view, sSharedTree.editor, 50, [3, 0, 0]);
    expect(sharedMove.ok).toBe(true);
    if (sharedMove.ok) {
      expect(sharedMove.carried ?? []).toEqual([]);
      expect([...(sharedMove.leftBehind ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
    }
    expect([...movedIds(bSharedTree, worldFrames(await parse(sSharedTree.text()))).keys()]).toEqual([50]);

    // 2b. Former co-owner (#95) moves off #51 FIRST: because #51 was originally shared with non-deleted #95,
    //     moving #50 still splits #51 and leaves unowned #60/#70 on #51 regardless of move order (owner == guest).
    const sFormer = session(await parse(treeSharedLp));
    expect(sFormer.store.entityIndex.byId.has(95)).toBe(true);
    const bFormer = worldFrames(sFormer.store);
    const firstMove95 = translateProduct(sFormer.store, sFormer.view, sFormer.editor, 95, [0, 5, 0]);
    expect(firstMove95.ok).toBe(true);
    if (firstMove95.ok) expect([...(firstMove95.leftBehind ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
    const treeAfterFormer = translateProduct(sFormer.store, sFormer.view, sFormer.editor, 50, [3, 0, 0]);
    expect(treeAfterFormer.ok).toBe(true);
    if (treeAfterFormer.ok) {
      expect(treeAfterFormer.carried ?? []).toEqual([]);
      expect([...(treeAfterFormer.leftBehind ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
    }
    const treeLpNow = resolvePlacementChain(sFormer.store, sFormer.view, sFormer.editor, 50)!.localPlacementId;
    expect(treeLpNow).not.toBe(51);
    expect(refId(readAttributes(sFormer.store, sFormer.view, sFormer.editor, 61)?.[0])).toBe(51);
    const orig51Axis = refId(readAttributes(sFormer.store, sFormer.view, sFormer.editor, 51)?.[1])!;
    const orig51Pt = refId(readAttributes(sFormer.store, sFormer.view, sFormer.editor, orig51Axis)?.[0])!;
    expectVecClose(readAttributes(sFormer.store, sFormer.view, sFormer.editor, orig51Pt)![0] as number[], [1, 2, 0]);
    const dFormer = movedIds(bFormer, worldFrames(await parse(sFormer.text())));
    expect([...dFormer.keys()].sort((a, b) => a - b)).toEqual([50, 95]);
    expectVecClose(dFormer.get(50)!, [3, 0, 0]);
    expectVecClose(dFormer.get(95)!, [0, 5, 0]);

    // 2b-del. Deleted co-owner (#95): #50 STILL clones #51 (so undoing #95's delete restores #95 at original #51),
    //         while rehanging and carrying #60/#70 onto #50's copy with empty leftBehind.
    const sDeletedCo = session(await parse(treeSharedLp));
    expect(sDeletedCo.store.entityIndex.byId.has(95)).toBe(true);
    const bDeletedCo = worldFrames(sDeletedCo.store);
    sDeletedCo.view.deleteEntity(95);
    const moveAfterDel = translateProduct(sDeletedCo.store, sDeletedCo.view, sDeletedCo.editor, 50, [3, 0, 0]);
    expect(moveAfterDel.ok).toBe(true);
    const delLpNow = resolvePlacementChain(sDeletedCo.store, sDeletedCo.view, sDeletedCo.editor, 50)!.localPlacementId;
    if (moveAfterDel.ok) {
      expect([...(moveAfterDel.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
      expect(moveAfterDel.leftBehind ?? []).toEqual([]);
      expect(delLpNow).not.toBe(51);
      expect(refId(readAttributes(sDeletedCo.store, sDeletedCo.view, sDeletedCo.editor, 61)?.[0])).toBe(delLpNow);
    }
    const del51Axis = refId(readAttributes(sDeletedCo.store, sDeletedCo.view, sDeletedCo.editor, 51)?.[1])!;
    const del51Pt = refId(readAttributes(sDeletedCo.store, sDeletedCo.view, sDeletedCo.editor, del51Axis)?.[0])!;
    expectVecClose(readAttributes(sDeletedCo.store, sDeletedCo.view, sDeletedCo.editor, del51Pt)![0] as number[], [1, 2, 0]);
    const dDel = movedIds(bDeletedCo, worldFrames(await parse(sDeletedCo.text())));
    expect([...dDel.keys()].sort((a, b) => a - b)).toEqual([50, 60, 70]);
    for (const id of [50, 60, 70]) expectVecClose(dDel.get(id)!, [3, 0, 0]);
    const rotAfterDel = rotateProductYaw(sDeletedCo.store, sDeletedCo.view, sDeletedCo.editor, 50, Math.PI / 2);
    expect(rotAfterDel.ok).toBe(true);
    if (rotAfterDel.ok) {
      expect([...(rotAfterDel.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
      expect(rotAfterDel.leftBehind ?? []).toEqual([]);
    }

    // 2b-owned. Owned direct sharer (`IfcRelAggregates(#50 -> #95)`) on #51 with unowned followers #60/#70:
    //   - With #95 live and NO unrelated sharer: #50 and #95 count as one user -> #51 edits in place (0 new entities),
    //     [50, 95, 60, 70] all move together, `leftBehind = []`.
    //   - With #95 live PLUS unrelated stranger #98 on #51: #51 clones ONCE, #50 and #95 move together (`carried=[95]`),
    //     unowned #60/#70 stay on #51 with `leftBehind=[60,70]`, and subsequent moves add 0 new entities.
    //   - With #95 deleted: #51 STILL clones once so original #51/#53 stay untouched (undoing #95's delete restores #95 undisplaced),
    //     while #60/#70 rehang onto #50's copy with empty `leftBehind`.
    const treeOwnedSharedLp = treeSharedLp.replace(
      'ENDSEC;\nEND-ISO',
      `#96=IFCRELAGGREGATES('7gUkl32yn9qRSPvBJVyWYg',$,$,$,#50,(#95));\nENDSEC;\nEND-ISO`,
    );
    const sOwnedLive = session(await parse(treeOwnedSharedLp));
    const bOwnedLive = worldFrames(sOwnedLive.store);
    const moveOwnedLive = translateProduct(sOwnedLive.store, sOwnedLive.view, sOwnedLive.editor, 50, [3, 0, 0]);
    expect(moveOwnedLive.ok).toBe(true);
    if (moveOwnedLive.ok) {
      expect([...(moveOwnedLive.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70, 95]);
      expect(moveOwnedLive.leftBehind ?? []).toEqual([]);
      expect(resolvePlacementChain(sOwnedLive.store, sOwnedLive.view, sOwnedLive.editor, 50)!.localPlacementId).toBe(51);
      expect(resolvePlacementChain(sOwnedLive.store, sOwnedLive.view, sOwnedLive.editor, 95)!.localPlacementId).toBe(51);
    }
    expect(sOwnedLive.view.getNewEntities().filter((e) => e.type.toUpperCase() === 'IFCLOCALPLACEMENT')).toHaveLength(0);
    const dOwnedLive = movedIds(bOwnedLive, worldFrames(await parse(sOwnedLive.text())));
    expect([...dOwnedLive.keys()].sort((a, b) => a - b)).toEqual([50, 60, 70, 95]);
    for (const id of [50, 60, 70, 95]) expectVecClose(dOwnedLive.get(id)!, [3, 0, 0]);

    const treeOwnedPlusStranger = treeOwnedSharedLp.replace(
      'ENDSEC;\nEND-ISO',
      `#98=IFCWALL('7hUkl32yn9qRSPvBJVyWYh',$,'Stranger98',$,$,#51,$,$,.STANDARD.);\nENDSEC;\nEND-ISO`,
    );
    const sOwnedStranger = session(await parse(treeOwnedPlusStranger));
    const bOwnedStranger = worldFrames(sOwnedStranger.store);
    const moveOwnedStr = translateProduct(sOwnedStranger.store, sOwnedStranger.view, sOwnedStranger.editor, 50, [3, 0, 0]);
    expect(moveOwnedStr.ok).toBe(true);
    if (moveOwnedStr.ok) {
      expect(moveOwnedStr.carried ?? []).toEqual([95]);
      expect([...(moveOwnedStr.leftBehind ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
      expect(resolvePlacementChain(sOwnedStranger.store, sOwnedStranger.view, sOwnedStranger.editor, 50)!.localPlacementId).not.toBe(51);
    }
    const newCountAfterFirst = sOwnedStranger.view.getNewEntities().length;
    for (let k = 0; k < 5; k++) expect(translateProduct(sOwnedStranger.store, sOwnedStranger.view, sOwnedStranger.editor, 50, [0.1, 0, 0]).ok).toBe(true);
    expect(sOwnedStranger.view.getNewEntities().length).toBe(newCountAfterFirst);
    const dOwnedStr = movedIds(bOwnedStranger, worldFrames(await parse(sOwnedStranger.text())));
    expect([...dOwnedStr.keys()].sort((a, b) => a - b)).toEqual([50, 95]);

    const sOwnedDel = session(await parse(treeOwnedSharedLp));
    const bOwnedDel = worldFrames(sOwnedDel.store);
    sOwnedDel.view.deleteEntity(95);
    const moveOwnedDel = translateProduct(sOwnedDel.store, sOwnedDel.view, sOwnedDel.editor, 50, [3, 0, 0]);
    expect(moveOwnedDel.ok).toBe(true);
    const ownedDelLp = resolvePlacementChain(sOwnedDel.store, sOwnedDel.view, sOwnedDel.editor, 50)!.localPlacementId;
    expect(ownedDelLp).not.toBe(51);
    if (moveOwnedDel.ok) {
      expect([...(moveOwnedDel.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
      expect(moveOwnedDel.leftBehind ?? []).toEqual([]);
    }
    expectVecClose(readAttributes(sOwnedDel.store, sOwnedDel.view, sOwnedDel.editor, 53)![0] as number[], [1, 2, 0]);
    expectVecClose(readAttributes(sOwnedDel.store, sOwnedDel.view, sOwnedDel.editor, 55)![0] as number[], [1, 0, 0]);
    const rotOwnedDel = rotateProductYaw(sOwnedDel.store, sOwnedDel.view, sOwnedDel.editor, 50, Math.PI / 2);
    expect(rotOwnedDel.ok).toBe(true);
    expectVecClose(readAttributes(sOwnedDel.store, sOwnedDel.view, sOwnedDel.editor, 55)![0] as number[], [1, 0, 0]);
    // Simulate undoing #95's deletion while #50's move/turn stands -> #95 returns to untouched #51 at original position and rotation.
    sOwnedDel.view.restoreFromTombstone(95);
    const afterRestoreOwned = worldFrames(await parse(sOwnedDel.text()));
    expectVecClose(afterRestoreOwned.get(95)!.o, bOwnedDel.get(95)!.o);
    expectVecClose(afterRestoreOwned.get(95)!.x, bOwnedDel.get(95)!.x);

    // 2b-authored-del. Deleted session-created product on #51 still forces copy-on-write isolation (not active sharing):
    //   covers restoreNewEntity, compound delete undo/redo, and snapshotOverlay/restoreOverlay (#15403).
    const HASH_AUTH = '0'.repeat(64);
    for (const mode of ['restoreNewEntity', 'compoundDeleteRedo', 'snapshotRestore'] as const) {
      const sAuth = session(await parse(treeApples));
      const createdWall = sAuth.view.createEntity('IfcWall', ['8aUkl32yn9qRSPvBJVyWY1', null, 'AuthW', null, null, '#51', null, null, '.STANDARD.']);
      if (mode === 'compoundDeleteRedo') {
        recordCompoundMutation(sAuth.view, (draft) => draft.deleteEntity(createdWall.expressId));
        undoRecordedMutationOperations(sAuth.view, 1, () => {});
        expect(sAuth.view.isDeleted(createdWall.expressId)).toBe(false);
        recordCompoundMutation(sAuth.view, (draft) => draft.deleteEntity(createdWall.expressId));
      } else {
        sAuth.view.deleteEntity(createdWall.expressId);
      }
      let targetSession = sAuth;
      if (mode === 'snapshotRestore') {
        const snap = snapshotOverlay(sAuth.view, { sourceContentHash: HASH_AUTH });
        targetSession = session(sAuth.store);
        restoreOverlay(targetSession.view, snap, { sourceContentHash: HASH_AUTH, replace: true });
      }
      const resAuth = translateProduct(targetSession.store, targetSession.view, targetSession.editor, 50, [3, 0, 0]);
      expect(resAuth.ok).toBe(true);
      if (resAuth.ok) {
        expect([...(resAuth.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
        expect(resAuth.leftBehind ?? []).toEqual([]);
        expect(resolvePlacementChain(targetSession.store, targetSession.view, targetSession.editor, 50)!.localPlacementId).not.toBe(51);
      }
      expectVecClose(readAttributes(targetSession.store, targetSession.view, targetSession.editor, 53)![0] as number[], [1, 2, 0]);
      targetSession.view.restoreNewEntity(createdWall!);
      const afterAuthRestore = worldFrames(await parse(targetSession.text()));
      expectVecClose(afterAuthRestore.get(createdWall!.expressId)!.o, [1, 2, 0]);
      expectVecClose(afterAuthRestore.get(50)!.o, [4, 2, 0]);
    }
    // Deleted authored wall with Name='#51' (not ObjectPlacement='#51') must NOT force a copy of #51.
    const sAuthName = session(await parse(treeApples));
    const authLabel = sAuthName.view.createEntity('IfcWall', ['8bUkl32yn9qRSPvBJVyWY2', null, { literal: '#51' }, null, null, '#91', null, null, '.STANDARD.']);
    sAuthName.view.deleteEntity(authLabel.expressId);
    const resAuthName = translateProduct(sAuthName.store, sAuthName.view, sAuthName.editor, 50, [3, 0, 0]);
    expect(resAuthName.ok).toBe(true);
    expect(resolvePlacementChain(sAuthName.store, sAuthName.view, sAuthName.editor, 50)!.localPlacementId).toBe(51);

    // 2b-journal-rewrite. Non-append journal rewrite preserving count and tail ID invalidates warm log cache (#15403).
    const runJournalRewriteScenario = async (warmFirst: boolean) => {
      const sRew = session(await parse(treeApples));
      const wallA = sRew.view.createEntity('IfcWall', ['8cUkl32yn9qRSPvBJVyWY3', null, 'A', null, null, '#91', null, null, '.STANDARD.']);
      sRew.view.setAttribute(wallA.expressId, 'Name', 'A1');
      sRew.view.setAttribute(wallA.expressId, 'Description', 'D1');
      const ptB = sRew.view.createEntity('IfcCartesianPoint', [[1, 2, 3]]);
      if (warmFirst) placementCore.ensureOwnedRecord(sRew.store, sRew.view, sRew.editor, 62, 61, 1);
      // Without querying in between: delete A and B, record #90 @5='#51' then '#91', restore B -> same count (4) and tail ID!
      sRew.view.deleteEntity(wallA.expressId);
      sRew.view.deleteEntity(ptB.expressId);
      sRew.view.setPositionalAttribute(90, 5, '#51');
      sRew.view.setPositionalAttribute(90, 5, '#91');
      sRew.view.restoreNewEntity(ptB);
      expect(sRew.view.getMutationCount()).toBe(4);
      expect(sRew.view.getMutations(3)[0]?.id).toBe(ptB.creationId);
      const res = translateProduct(sRew.store, sRew.view, sRew.editor, 50, [3, 0, 0]);
      expect(res.ok).toBe(true);
      return res.ok ? {
        carried: [...(res.carried ?? [])].sort((a, b) => a - b),
        leftBehind: [...(res.leftBehind ?? [])].sort((a, b) => a - b),
        lp50: resolvePlacementChain(sRew.store, sRew.view, sRew.editor, 50)!.localPlacementId,
      } : null;
    };
    const coldRew = await runJournalRewriteScenario(false);
    const warmRew = await runJournalRewriteScenario(true);
    expect(warmRew).toEqual(coldRew);
    expect(warmRew?.carried).toEqual([]);
    expect(warmRew?.leftBehind).toEqual([60, 70]);
    expect(warmRew?.lp50).not.toBe(51);

    // 2b-select. Non-product SELECT slot referencing '#51' (e.g. IfcPropertySingleValue.NominalValue) must not count as a co-owner.
    const sSelect = session(await parse(treeApples));
    const bSelect = worldFrames(sSelect.store);
    const pv = sSelect.editor.addEntity('IfcPropertySingleValue', ['Ref', null, { typed: { type: 'IFCLABEL', value: '#51' } }, null]).expressId;
    sSelect.editor.setPositionalAttribute(pv, 2, '#51');
    const resSelect = translateProduct(sSelect.store, sSelect.view, sSelect.editor, 50, [3, 0, 0]);
    expect(resSelect.ok).toBe(true);
    if (resSelect.ok) {
      expect([...(resSelect.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);
      expect(resSelect.leftBehind ?? []).toEqual([]);
      expect(resolvePlacementChain(sSelect.store, sSelect.view, sSelect.editor, 50)?.localPlacementId).toBe(51);
    }
    expect([...movedIds(bSelect, worldFrames(await parse(sSelect.text()))).keys()].sort((a, b) => a - b)).toEqual([50, 60, 70]);

    // 2b-unknown. Unknown/vendor class sharing #51 (not in schema tables) must still be protected as a co-owner.
    for (const unknownClass of ['IFCMADEUPTHING', 'ACMEROBOT']) {
      const unknownIfc = treeApples.replace(
        'ENDSEC;\nEND-ISO',
        `#95=${unknownClass}('7fUkl32yn9qRSPvBJVyWYf',$,'Custom',$,$,#51,$,$);\nENDSEC;\nEND-ISO`,
      );
      const sUnknown = session(await parse(unknownIfc));
      expect(sUnknown.store.entityIndex.byId.has(95)).toBe(true);
      const resUnknown = translateProduct(sUnknown.store, sUnknown.view, sUnknown.editor, 50, [3, 0, 0]);
      expect(resUnknown.ok).toBe(true);
      expect(resolvePlacementChain(sUnknown.store, sUnknown.view, sUnknown.editor, 50)!.localPlacementId).not.toBe(51);
      expectVecClose(readAttributes(sUnknown.store, sUnknown.view, sUnknown.editor, 53)![0] as number[], [1, 2, 0]);
    }

    // 2c. Followers placed by IfcLinearPlacement (including nested child LP) and IfcGridPlacement follow a sole owner
    //     of IfcLocalPlacement #51 (both in place and when #51 clones after a former co-owner moved off).
    const linearAndGridIfc = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('lin.ifc','2026-12-26T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4X3'));ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#53=IFCCARTESIANPOINT((1.,2.,0.));
#54=IFCDIRECTION((0.,0.,1.));
#55=IFCDIRECTION((1.,0.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#51=IFCLOCALPLACEMENT($,#52);
#50=IFCALIGNMENT('7aUkl32yn9qRSPvBJVyWYa',$,'Align',$,$,#51,$,$,$);
#62=IFCAXIS2PLACEMENTLINEAR(#4,$,$);
#61=IFCLINEARPLACEMENT(#51,#62,$);
#60=IFCSIGNAL('7bUkl32yn9qRSPvBJVyWYb',$,'Signal',$,$,#61,$,$,$);
#72=IFCAXIS2PLACEMENT3D(#4,$,$);
#71=IFCLOCALPLACEMENT(#61,#72);
#70=IFCREFERENT('7cUkl32yn9qRSPvBJVyWYc',$,'Ref',$,$,#71,$,$,$);
#82=IFCVIRTUALGRIDINTERSECTION((#4,#4),(0.,0.,0.));
#81=IFCGRIDPLACEMENT(#51,#82,$);
#80=IFCCOLUMN('7dUkl32yn9qRSPvBJVyWYd',$,'GridCol',$,$,#81,$,$,.COLUMN.);
ENDSEC;
END-ISO-10303-21;`;
    const sLin = session(await parse(linearAndGridIfc));
    const resLin = translateProduct(sLin.store, sLin.view, sLin.editor, 50, [3, 0, 0]);
    expect(resLin.ok).toBe(true);
    if (resLin.ok) {
      expect([...(resLin.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70, 80]);
      expect(resolvePlacementChain(sLin.store, sLin.view, sLin.editor, 50)?.localPlacementId).toBe(51);
    }
    expect(refId(readAttributes(sLin.store, sLin.view, sLin.editor, 61)?.[0])).toBe(51);
    expect(refId(readAttributes(sLin.store, sLin.view, sLin.editor, 81)?.[0])).toBe(51);
    expectVecClose(readAttributes(sLin.store, sLin.view, sLin.editor, 53)![0] as number[], [4, 2, 0]);

    // Former co-owner (#95) moves off #51 first -> #50 splits #51 and unowned #61/#81 stay on #51 with leftBehind reported.
    const linShared = linearAndGridIfc.replace(
      'ENDSEC;\nEND-ISO',
      `#95=IFCWALL('7eUkl32yn9qRSPvBJVyWYe',$,'Stranger',$,$,#51,$,$,.STANDARD.);\nENDSEC;\nEND-ISO`,
    );
    const sLinFormer = session(await parse(linShared));
    expect(sLinFormer.store.entityIndex.byId.has(95)).toBe(true);
    expect(translateProduct(sLinFormer.store, sLinFormer.view, sLinFormer.editor, 95, [0, 5, 0]).ok).toBe(true);
    const resLinFormer = translateProduct(sLinFormer.store, sLinFormer.view, sLinFormer.editor, 50, [3, 0, 0]);
    expect(resLinFormer.ok).toBe(true);
    if (resLinFormer.ok) {
      expect(resLinFormer.carried ?? []).toEqual([]);
      expect([...(resLinFormer.leftBehind ?? [])].sort((a, b) => a - b)).toEqual([60, 70, 80]);
    }
    const newAlignLp = resolvePlacementChain(sLinFormer.store, sLinFormer.view, sLinFormer.editor, 50)!.localPlacementId;
    expect(newAlignLp).not.toBe(51);
    expect(refId(readAttributes(sLinFormer.store, sLinFormer.view, sLinFormer.editor, 61)?.[0])).toBe(51);
    expect(refId(readAttributes(sLinFormer.store, sLinFormer.view, sLinFormer.editor, 81)?.[0])).toBe(51);

    // Deleted co-owner (#95): #50 clones #51 (preserving #51 for undo), rehangs #61/#81 (Linear + Grid), and carries #60/#70/#80 with no leftBehind.
    const sLinDel = session(await parse(linShared));
    sLinDel.view.deleteEntity(95);
    const resLinDel = translateProduct(sLinDel.store, sLinDel.view, sLinDel.editor, 50, [3, 0, 0]);
    expect(resLinDel.ok).toBe(true);
    const linDelLp = resolvePlacementChain(sLinDel.store, sLinDel.view, sLinDel.editor, 50)!.localPlacementId;
    if (resLinDel.ok) {
      expect([...(resLinDel.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70, 80]);
      expect(resLinDel.leftBehind ?? []).toEqual([]);
      expect(linDelLp).not.toBe(51);
      expect(refId(readAttributes(sLinDel.store, sLinDel.view, sLinDel.editor, 61)?.[0])).toBe(linDelLp);
      expect(refId(readAttributes(sLinDel.store, sLinDel.view, sLinDel.editor, 81)?.[0])).toBe(linDelLp);
    }
    expectVecClose(readAttributes(sLinDel.store, sLinDel.view, sLinDel.editor, 53)![0] as number[], [1, 2, 0]);

    // 3. Road (#50) with line markings (#60, #65) placed relative to #51 (no relation): both follow and are in carried.
    const roadMarkings = `${HEADER}
#51=IFCLOCALPLACEMENT($,#5);
#50=IFCBUILDINGELEMENTPROXY('8aUkl32yn9qRSPvBJVyWYa',$,'Asphalt',$,$,#51,$,$,$);
#60=IFCBUILDINGELEMENTPROXY('8bUkl32yn9qRSPvBJVyWYb',$,'Marking1',$,$,#61,$,$,$);
#61=IFCLOCALPLACEMENT(#51,#5);
#65=IFCBUILDINGELEMENTPROXY('8cUkl32yn9qRSPvBJVyWYc',$,'Marking2',$,$,#66,$,$,$);
#66=IFCLOCALPLACEMENT(#51,#5);
ENDSEC;
END-ISO-10303-21;`;
    const sRoad = session(await parse(roadMarkings));
    const bRoad = worldFrames(sRoad.store);
    const roadMove = translateProduct(sRoad.store, sRoad.view, sRoad.editor, 50, [2, 0, 0]);
    expect(roadMove.ok).toBe(true);
    if (roadMove.ok) expect([...(roadMove.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 65]);
    expect([...movedIds(bRoad, worldFrames(await parse(sRoad.text()))).keys()].sort((a, b) => a - b)).toEqual([50, 60, 65]);

    // 4. Storey (#40) with contained IfcSpace (#80) & IfcSpatialZone (#85), even when sharing #41 with Building (#30):
    //    moving Storey carries Space and SpatialZone while Building stays put.
    const storeySpace = `${HEADER}
#30=IFCBUILDING('9aUkl32yn9qRSPvBJVyWYa',$,'Bldg',$,$,#41,$,$,.ELEMENT.,$,$,$);
#40=IFCBUILDINGSTOREY('9bUkl32yn9qRSPvBJVyWYb',$,'L1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#80=IFCSPACE('9cUkl32yn9qRSPvBJVyWYc',$,'Room1',$,$,#81,$,$,.ELEMENT.,.INTERNAL.,$);
#81=IFCLOCALPLACEMENT(#41,#5);
#85=IFCSPATIALZONE('9dUkl32yn9qRSPvBJVyWYd',$,'Zone1',$,$,#86,$,$,.CONSTRUCTION.);
#86=IFCLOCALPLACEMENT(#41,#5);
#100=IFCRELAGGREGATES('9eUkl32yn9qRSPvBJVyWYe',$,$,$,#30,(#40));
#101=IFCRELCONTAINEDINSPATIALSTRUCTURE('9fUkl32yn9qRSPvBJVyWYf',$,$,$,(#80,#85),#40);
ENDSEC;
END-ISO-10303-21;`;
    const sStorey = session(await parse(storeySpace));
    const bStorey = worldFrames(sStorey.store);
    const storeyMove = translateProduct(sStorey.store, sStorey.view, sStorey.editor, 40, [4, 0, 0]);
    expect(storeyMove.ok).toBe(true);
    if (storeyMove.ok) expect([...(storeyMove.carried ?? [])].sort((a, b) => a - b)).toEqual([80, 85]);
    expect([...movedIds(bStorey, worldFrames(await parse(sStorey.text()))).keys()].sort((a, b) => a - b)).toEqual([40, 80, 85]);
  });

  it('historicalReferencers tracks temporary mutation-log references and stays fresh after undo/splice + new edit (#15403)', async () => {
    const baseIfc = `${HEADER}
#54=IFCDIRECTION((0.,0.,1.));
#70=IFCAXIS2PLACEMENT2D(#71,$);
#71=IFCCARTESIANPOINT((0.,0.));
#58=IFCEXTRUDEDAREASOLID(#59,#5,#54,3.);
#68=IFCEXTRUDEDAREASOLID(#69,#5,#54,3.);
#59=IFCRECTANGLEPROFILEDEF(.AREA.,'P1',#70,0.4,0.3);
#69=IFCRECTANGLEPROFILEDEF(.AREA.,'P2',#70,0.4,0.3);
ENDSEC;
END-ISO-10303-21;`;
    const s = session(await parse(baseIfc));
    const ensureOwnedRecord = placementCore.ensureOwnedRecord;
    // Warm the incremental log cache first.
    expect(ensureOwnedRecord(s.store, s.view, s.editor, 59, 58, 0)).toEqual({ ok: true, recordId: 59, copied: false });
    // Create a transient entity and delete it (splices its history), then add a new mutation so log length stays >= prior cursor.
    const temp = s.editor.addEntity('IfcCartesianPoint', [[1, 1, 1]]).expressId;
    s.view.deleteEntity(temp);
    const profX = s.editor.addEntity('IfcRectangleProfileDef', ['.AREA.', 'X', '#70', 0.5, 0.2]).expressId;
    const profY = s.editor.addEntity('IfcRectangleProfileDef', ['.AREA.', 'Y', '#70', 0.6, 0.2]).expressId;
    s.editor.setPositionalAttribute(58, 0, `#${profX}`);
    s.editor.setPositionalAttribute(68, 0, `#${profX}`);
    s.editor.setPositionalAttribute(68, 0, `#${profY}`);
    // #58 is now the only live user of session record profX, but #68 held it in the mutation log after the splice, so ensureOwnedRecord MUST clone it.
    const owned = ensureOwnedRecord(s.store, s.view, s.editor, profX, 58, 0);
    expect(owned.ok && owned.copied && owned.recordId !== profX).toBe(true);
  });

  it('repeated moves of a wall+opening or 300-wall storey do not leak dead placement records (#15403)', async () => {
    const countUnusedLocalPlacements = (stepText: string): number => {
      const lpIds: number[] = [];
      const referenced = new Set<number>();
      for (const line of stepText.split('\n')) {
        const m = /^#(\d+)=([A-Z0-9_]+)\((.*)\);/.exec(line.trim());
        if (!m) continue;
        const id = Number(m[1]);
        if (m[2] === 'IFCLOCALPLACEMENT') lpIds.push(id);
        for (const rm of m[3]!.matchAll(/#(\d+)/g)) referenced.add(Number(rm[1]));
      }
      return lpIds.filter((id) => !referenced.has(id)).length;
    };

    // 1. Wall #50 and its own Opening #60 directly on #51: 10 moves -> 0 new entities, 10 mutations, 0 unused placements.
    const wallWithOpening = `${HEADER}
#53=IFCCARTESIANPOINT((0.,0.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,$,$);
#51=IFCLOCALPLACEMENT($,#52);
#50=IFCWALL('5aUkl32yn9qRSPvBJVyWY0',$,'W',$,$,#51,$,$,.STANDARD.);
#60=IFCOPENINGELEMENT('5bUkl32yn9qRSPvBJVyWY1',$,'O',$,$,#51,$,$,.OPENING.);
#64=IFCRELVOIDSELEMENT('5cUkl32yn9qRSPvBJVyWY2',$,$,$,#50,#60);
ENDSEC;
END-ISO-10303-21;`;
    const s1 = session(await parse(wallWithOpening));
    for (let i = 0; i < 10; i++) expect(translateProduct(s1.store, s1.view, s1.editor, 50, [0.1, 0, 0]).ok).toBe(true);
    expect(s1.view.getNewEntities()).toHaveLength(0);
    expect(s1.view.getMutations()).toHaveLength(10);
    expect(countUnusedLocalPlacements(s1.text())).toBe(0);

    // 2. Same wall + opening + unrelated stranger #70 on #51: 10 moves -> clones once (3 new entities), 0 unused placements.
    const wallOpeningStranger = wallWithOpening.replace(
      'ENDSEC;\nEND-ISO',
      `#70=IFCWALL('5dUkl32yn9qRSPvBJVyWY3',$,'S',$,$,#51,$,$,.STANDARD.);\nENDSEC;\nEND-ISO`,
    );
    const s2 = session(await parse(wallOpeningStranger));
    for (let i = 0; i < 10; i++) expect(translateProduct(s2.store, s2.view, s2.editor, 50, [0.1, 0, 0]).ok).toBe(true);
    expect(s2.view.getNewEntities()).toHaveLength(3);
    expect(countUnusedLocalPlacements(s2.text())).toBe(0);

    // 3. Storey with 300 contained walls directly on its placement: 20 moves -> <= 23 mutations, 0 unused placements.
    const walls: string[] = [];
    const wallRefs: string[] = [];
    for (let i = 0; i < 300; i++) {
      const wid = 200 + i;
      walls.push(`#${wid}=IFCWALL('6${String(i).padStart(4, '0')}kl32yn9qRSPvBJVyW',$,'W${i}',$,$,#51,$,$,.STANDARD.);`);
      wallRefs.push(`#${wid}`);
    }
    const bigStorey = `${HEADER}
#53=IFCCARTESIANPOINT((0.,0.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,$,$);
#51=IFCLOCALPLACEMENT($,#52);
#40=IFCBUILDINGSTOREY('6aUkl32yn9qRSPvBJVyWY0',$,'L1',$,$,#51,$,$,.ELEMENT.,0.);
${walls.join('\n')}
#100=IFCRELCONTAINEDINSPATIALSTRUCTURE('6bUkl32yn9qRSPvBJVyWY1',$,$,$,(${wallRefs.join(',')}),#40);
ENDSEC;
END-ISO-10303-21;`;
    const s3 = session(await parse(bigStorey));
    for (let i = 0; i < 20; i++) expect(translateProduct(s3.store, s3.view, s3.editor, 40, [0.1, 0, 0]).ok).toBe(true);
    expect(s3.view.getNewEntities().length).toBeLessThanOrEqual(2);
    expect(s3.view.getMutations().length).toBeLessThanOrEqual(23);
    expect(countUnusedLocalPlacements(s3.text())).toBe(0);
  });

  it('detaches deleted creation body, avoids false copies from empty unknown-schema deletions, isolates live journal rows, and indexes forgotten bodies once (#15403)', async () => {
    const treeApples = `${HEADER}
#53=IFCCARTESIANPOINT((1.,2.,0.));
#54=IFCDIRECTION((0.,0.,1.));
#55=IFCDIRECTION((1.,0.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#51=IFCLOCALPLACEMENT($,#52);
#50=IFCBUILDINGELEMENTPROXY('1aUkl32yn9qRSPvBJVyWY0',$,'Tree',$,$,#51,$,$,$);
#63=IFCCARTESIANPOINT((0.,0.,1.));
#62=IFCAXIS2PLACEMENT3D(#63,$,$);
#61=IFCLOCALPLACEMENT(#51,#62);
#60=IFCBUILDINGELEMENTPROXY('1bUkl32yn9qRSPvBJVyWY1',$,'Apple1',$,$,#61,$,$,$);
#73=IFCCARTESIANPOINT((0.,1.,1.));
#72=IFCAXIS2PLACEMENT3D(#73,$,$);
#71=IFCLOCALPLACEMENT(#51,#72);
#70=IFCBUILDINGELEMENTPROXY('1cUkl32yn9qRSPvBJVyWY2',$,'Apple2',$,$,#71,$,$,$);
#93=IFCCARTESIANPOINT((10.,0.,0.));
#92=IFCAXIS2PLACEMENT3D(#93,$,$);
#91=IFCLOCALPLACEMENT($,#92);
#90=IFCWALL('1dUkl32yn9qRSPvBJVyWY3',$,'Other',$,$,#91,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;`;

    // 1. Mutating old NewEntity handle after deleteEntity must NOT drop isolation of #51 when restored copy returns.
    const s1 = session(await parse(treeApples));
    const w = s1.view.createEntity('IfcWall', ['1eUkl32yn9qRSPvBJVyWY4', null, 'W', null, null, '#51', null, null, '.STANDARD.']);
    const savedW = structuredClone(w);
    s1.view.deleteEntity(w.expressId);
    w.attributes[5] = '#91';
    expect(translateProduct(s1.store, s1.view, s1.editor, 50, [3, 0, 0]).ok).toBe(true);
    s1.view.restoreNewEntity(savedW);
    const frames1 = worldFrames(await parse(s1.text()));
    expectVecClose(frames1.get(savedW.expressId)!.o, [1, 2, 0]);
    expectVecClose(frames1.get(50)!.o, [4, 2, 0]);
    expectVecClose(frames1.get(60)!.o, [4, 2, 1]);

    // 2. Deleted empty unknown-schema entity (`ACMEROBOT([])`) must NOT trigger false cloning of #51/#52/#53;
    //    whereas a deleted unknown-schema entity that actually holds `'#51'` MUST still protect #51.
    const s2 = session(await parse(treeApples));
    const emptyBot = s2.view.createEntity('ACMEROBOT', []);
    s2.view.deleteEntity(emptyBot.expressId);
    const move2 = translateProduct(s2.store, s2.view, s2.editor, 50, [3, 0, 0]);
    expect(move2.ok).toBe(true);
    expect(s2.view.getNewEntities()).toHaveLength(0);
    if (move2.ok) expect([...(move2.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);

    const s2b = session(await parse(treeApples));
    const refBot = s2b.view.createEntity('ACMEROBOT', ['#51']);
    s2b.view.deleteEntity(refBot.expressId);
    expect(translateProduct(s2b.store, s2b.view, s2b.editor, 50, [3, 0, 0]).ok).toBe(true);
    expect(resolvePlacementChain(s2b.store, s2b.view, s2b.editor, 50)!.localPlacementId).not.toBe(51);
    expectVecClose(readAttributes(s2b.store, s2b.view, s2b.editor, 53)![0] as number[], [1, 2, 0]);

    // 3. Mutating returned setEntityType row is detached; mutating a live view.getMutations() row advances
    //    journalRewriteCount so warm and cold caches always agree (zero warm-vs-cold desync).
    const s3 = session(await parse(treeApples));
    const retType = s3.view.setEntityType(90, 'IfcSlab', null, 'IfcWall');
    expect(translateProduct(s3.store, s3.view, s3.editor, 90, [0.5, 0, 0]).ok).toBe(true);
    retType.oldValue = '#51';
    const move3Detached = translateProduct(s3.store, s3.view, s3.editor, 50, [3, 0, 0]);
    expect(move3Detached.ok).toBe(true);
    expect(resolvePlacementChain(s3.store, s3.view, s3.editor, 50)!.localPlacementId).toBe(51);
    if (move3Detached.ok) expect([...(move3Detached.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);

    // Warm vs cold parity when caller directly edits a live row from view.getMutations():
    const runTamperedJournal = async (warmFirst: boolean) => {
      const s = session(await parse(treeApples));
      s.view.setPositionalAttribute(90, 5, '#91');
      if (warmFirst) expect(translateProduct(s.store, s.view, s.editor, 90, [0.5, 0, 0]).ok).toBe(true);
      s.view.getMutations()[0]!.oldValue = '#51';
      const move = translateProduct(s.store, s.view, s.editor, 50, [3, 0, 0]);
      return {
        ok: move.ok,
        copiedLp: resolvePlacementChain(s.store, s.view, s.editor, 50)!.localPlacementId !== 51,
        carried: move.ok ? [...(move.carried ?? [])].sort((a, b) => a - b) : [],
        leftBehind: move.ok ? [...(move.leftBehind ?? [])].sort((a, b) => a - b) : [],
      };
    };
    const coldTampered = await runTamperedJournal(false);
    const warmTampered = await runTamperedJournal(true);
    expect(coldTampered.copiedLp).toBe(true);
    expect(warmTampered).toEqual(coldTampered);

    // Deleting a watched property cannot strip the barrier; shallow-frozen `[inner]` is deeply isolated before warming.
    const s3b = session(await parse(treeApples));
    s3b.view.setPositionalAttribute(90, 5, '#91');
    const row3b = s3b.view.getMutations()[0]!;
    expect(() => { delete (row3b as { oldValue?: unknown }).oldValue; }).toThrow(TypeError);
    const inner: string[] = ['#99'];
    const shallowOuter: string[][] = [inner];
    Object.freeze(shallowOuter);
    row3b.oldValue = shallowOuter;
    expect(translateProduct(s3b.store, s3b.view, s3b.editor, 90, [0.5, 0, 0]).ok).toBe(true);
    inner[0] = '#51';
    const move3b = translateProduct(s3b.store, s3b.view, s3b.editor, 50, [3, 0, 0]);
    expect(move3b.ok).toBe(true);
    expect(resolvePlacementChain(s3b.store, s3b.view, s3b.editor, 50)!.localPlacementId).toBe(51);
    if (move3b.ok) expect([...(move3b.carried ?? [])].sort((a, b) => a - b)).toEqual([60, 70]);

    // 4. Work-count check (#15403): moving 300 columns (runAtomic draft path) after 3,000 created-and-deleted points
    //    indexes the forgotten stash ONCE, adding 0 per-move structuredClones compared to 0 deleted points.
    const colLines: string[] = [];
    for (let i = 0; i < 300; i++) {
      const pId = 1000 + i * 4, aId = pId + 1, lpId = pId + 2, cId = pId + 3;
      colLines.push(
        `#${pId}=IFCCARTESIANPOINT((${i}.,0.,0.));`,
        `#${aId}=IFCAXIS2PLACEMENT3D(#${pId},$,$);`,
        `#${lpId}=IFCLOCALPLACEMENT($,#${aId});`,
        `#${cId}=IFCCOLUMN('7${String(i).padStart(4, '0')}kl32yn9qRSPvBJVyW',$,'C${i}',$,$,#${lpId},$,$,.COLUMN.);`,
      );
    }
    const colsStore = await parse(`${HEADER}\n${colLines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`);
    const countMoveClones = (deletedCount: number): { s: Session; clones: number } => {
      const s = session(colsStore);
      for (let i = 0; i < deletedCount; i++) {
        const pt = s.view.createEntity('IfcCartesianPoint', [[i, 0, 0]]);
        s.view.deleteEntity(pt.expressId);
      }
      const cloneSpy = vi.spyOn(globalThis, 'structuredClone');
      try {
        for (let i = 0; i < 300; i++) {
          expect(translateProduct(s.store, s.view, s.editor, 1000 + i * 4 + 3, [1, 0, 0]).ok).toBe(true);
        }
        return { s, clones: cloneSpy.mock.calls.length };
      } finally {
        cloneSpy.mockRestore();
      }
    };
    const baseClones = countMoveClones(0).clones;
    const { s: s4, clones: after3kClones } = countMoveClones(3000);
    expect(after3kClones).toBeLessThanOrEqual(baseClones + 10);
    // Adding and deleting a wall referencing column 0's LP (#1002) refreshes the index and protects #1002.
    const lateWall = s4.view.createEntity('IfcWall', ['7latekl32yn9qRSPvBJVyW', null, 'Late', null, null, '#1002', null, null, '.STANDARD.']);
    const savedLate = structuredClone(lateWall);
    s4.view.deleteEntity(lateWall.expressId);
    expect(translateProduct(s4.store, s4.view, s4.editor, 1003, [5, 0, 0]).ok).toBe(true);
    expect(resolvePlacementChain(s4.store, s4.view, s4.editor, 1003)!.localPlacementId).not.toBe(1002);
    s4.view.restoreNewEntity(savedLate);
    expectVecClose(worldFrames(s4.store, s4.view).get(savedLate.expressId)!.o, [1, 0, 0]);
  });

  it('owned part moved alone still follows its owner on later move or rotation while keeping its own offset (#15403)', async () => {
    const checkMoveAndRotate = async (label: string, ifc: string, ownerId: number, partId: number, otherIds: number[], partDelta: [number, number, number], ownerDelta: [number, number, number], strangerId?: number) => {
      const base = await parse(ifc);
      const s = session(base);
      const origFrames = worldFrames(base);
      const snap0 = snapshotOverlay(s.view, { sourceContentHash: '0'.repeat(64) });

      // 1. Move owned part alone: part moves by partDelta, owner & siblings stay put.
      const m1 = translateProduct(s.store, s.view, s.editor, partId, partDelta);
      expect(m1.ok, `${label} move part`).toBe(true);
      const snap1 = snapshotOverlay(s.view, { sourceContentHash: '0'.repeat(64) });
      const f1 = worldFrames(await parse(s.text()));
      expectVecClose(f1.get(ownerId)!.o, origFrames.get(ownerId)!.o);
      expectVecClose(f1.get(partId)!.o, [
        origFrames.get(partId)!.o[0] + partDelta[0],
        origFrames.get(partId)!.o[1] + partDelta[1],
        origFrames.get(partId)!.o[2] + partDelta[2],
      ]);

      // 2. Move owner: owner moves by ownerDelta, part follows (+partDelta + ownerDelta), siblings move by ownerDelta, stranger stays.
      const m2 = translateProduct(s.store, s.view, s.editor, ownerId, ownerDelta);
      expect(m2.ok, `${label} move owner`).toBe(true);
      if (m2.ok) {
        expect(m2.carried ?? [], `${label} owner carries moved part`).toContain(partId);
        for (const id of otherIds) expect(m2.carried ?? [], `${label} owner carries sibling #${id}`).toContain(id);
        expect(m2.leftBehind ?? [], `${label} no leftBehind`).toEqual([]);
      }
      const f2 = worldFrames(await parse(s.text()));
      expectVecClose(f2.get(ownerId)!.o, [
        origFrames.get(ownerId)!.o[0] + ownerDelta[0],
        origFrames.get(ownerId)!.o[1] + ownerDelta[1],
        origFrames.get(ownerId)!.o[2] + ownerDelta[2],
      ]);
      expectVecClose(f2.get(partId)!.o, [
        origFrames.get(partId)!.o[0] + partDelta[0] + ownerDelta[0],
        origFrames.get(partId)!.o[1] + partDelta[1] + ownerDelta[1],
        origFrames.get(partId)!.o[2] + partDelta[2] + ownerDelta[2],
      ]);
      for (const id of otherIds) {
        expectVecClose(f2.get(id)!.o, [
          origFrames.get(id)!.o[0] + ownerDelta[0],
          origFrames.get(id)!.o[1] + ownerDelta[1],
          origFrames.get(id)!.o[2] + ownerDelta[2],
        ]);
      }
      if (strangerId !== undefined) expectVecClose(f2.get(strangerId)!.o, origFrames.get(strangerId)!.o);

      // 3. Repeated moves of part or owner must NOT create dead records.
      const countBefore = s.view.getNewEntities().length;
      expect(translateProduct(s.store, s.view, s.editor, ownerId, [0.5, 0, 0]).ok).toBe(true);
      expect(translateProduct(s.store, s.view, s.editor, ownerId, [-0.5, 0, 0]).ok).toBe(true);
      expect(translateProduct(s.store, s.view, s.editor, partId, [0.25, 0, 0]).ok).toBe(true);
      expect(translateProduct(s.store, s.view, s.editor, partId, [-0.25, 0, 0]).ok).toBe(true);
      expect(s.view.getNewEntities().length, `${label} no dead record growth`).toBe(countBefore);

      // 4. Rotate owner by 90 deg: part rotates 90 deg AND orbits around owner's origin.
      const rOwner = rotateProductYaw(s.store, s.view, s.editor, ownerId, Math.PI / 2);
      expect(rOwner.ok, `${label} rotate owner`).toBe(true);
      if (rOwner.ok) expect(rOwner.carried ?? [], `${label} rotate carries part`).toContain(partId);
      const fRot = worldFrames(await parse(s.text()));
      const ownerO = f2.get(ownerId)!.o;
      const partOff = [f2.get(partId)!.o[0] - ownerO[0], f2.get(partId)!.o[1] - ownerO[1], f2.get(partId)!.o[2] - ownerO[2]];
      expectVecClose(fRot.get(partId)!.o, [ownerO[0] - partOff[1], ownerO[1] + partOff[0], ownerO[2] + partOff[2]]);
      expectVecClose(fRot.get(partId)!.x, [0, 1, 0]);
      if (strangerId !== undefined) expectVecClose(fRot.get(strangerId)!.x, origFrames.get(strangerId)!.x);

      // 5. Undo owner move -> restores snap1; undo part move -> restores original file.
      restoreOverlay(s.view, snap1, { sourceContentHash: '0'.repeat(64), replace: true });
      expectVecClose(worldFrames(await parse(s.text())).get(partId)!.o, f1.get(partId)!.o);
      restoreOverlay(s.view, snap0, { sourceContentHash: '0'.repeat(64), replace: true });
      expectVecClose(worldFrames(await parse(s.text())).get(partId)!.o, origFrames.get(partId)!.o);
      expectVecClose(worldFrames(await parse(s.text())).get(ownerId)!.o, origFrames.get(ownerId)!.o);
    };

    // Case 1: Storey #40 + contained walls #50, #95 on #51 (plus variant with stranger #99 also on #51).
    const storeyWalls = `${HEADER}
#53=IFCCARTESIANPOINT((2.,1.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,$,$);
#51=IFCLOCALPLACEMENT($,#52);
#40=IFCBUILDINGSTOREY('4aUkl32yn9qRSPvBJVyWY0',$,'L1',$,$,#51,$,$,.ELEMENT.,0.);
#50=IFCWALL('4bUkl32yn9qRSPvBJVyWY1',$,'W1',$,$,#51,$,$,.STANDARD.);
#95=IFCWALL('4cUkl32yn9qRSPvBJVyWY2',$,'W2',$,$,#51,$,$,.STANDARD.);
#100=IFCRELCONTAINEDINSPATIALSTRUCTURE('4dUkl32yn9qRSPvBJVyWY3',$,$,$,(#50,#95),#40);
ENDSEC;
END-ISO-10303-21;`;
    await checkMoveAndRotate('storey+walls', storeyWalls, 40, 50, [95], [1, 0, 0], [5, 0, 0]);
    const storeyWallsStranger = storeyWalls.replace(
      'ENDSEC;\nEND-ISO',
      "#99=IFCWALL('4eUkl32yn9qRSPvBJVyWY4',$,'Stranger',$,$,#51,$,$,.STANDARD.);\nENDSEC;\nEND-ISO",
    );
    await checkMoveAndRotate('storey+walls+stranger', storeyWallsStranger, 40, 50, [95], [1, 0, 0], [5, 0, 0], 99);

    // Case 2: Wall #50 + opening #60 on #51.
    const wallOpening = `${HEADER}
#53=IFCCARTESIANPOINT((2.,1.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,$,$);
#51=IFCLOCALPLACEMENT($,#52);
#50=IFCWALL('4fUkl32yn9qRSPvBJVyWY5',$,'W',$,$,#51,$,$,.STANDARD.);
#60=IFCOPENINGELEMENT('4gUkl32yn9qRSPvBJVyWY6',$,'O',$,$,#51,$,$,.OPENING.);
#100=IFCRELVOIDSELEMENT('4hUkl32yn9qRSPvBJVyWY7',$,$,$,#50,#60);
ENDSEC;
END-ISO-10303-21;`;
    await checkMoveAndRotate('wall+opening', wallOpening, 50, 60, [], [0, 0, 0.5], [3, 0, 0]);

    // Case 3: Assembly #98 + parts #50, #95 on #51.
    const assemblyParts = `${HEADER}
#53=IFCCARTESIANPOINT((2.,1.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,$,$);
#51=IFCLOCALPLACEMENT($,#52);
#98=IFCELEMENTASSEMBLY('4iUkl32yn9qRSPvBJVyWY8',$,'Asm',$,$,#51,$,$,$,.NOTDEFINED.);
#50=IFCWALL('4jUkl32yn9qRSPvBJVyWY9',$,'P1',$,$,#51,$,$,.STANDARD.);
#95=IFCWALL('4kUkl32yn9qRSPvBJVyWYa',$,'P2',$,$,#51,$,$,.STANDARD.);
#100=IFCRELAGGREGATES('4lUkl32yn9qRSPvBJVyWYb',$,$,$,#98,(#50,#95));
ENDSEC;
END-ISO-10303-21;`;
    await checkMoveAndRotate('assembly+parts', assemblyParts, 98, 50, [95], [1, 0, 0], [5, 0, 0]);

    // Case 4: Rotated + offset parent #51 (yaw 90 deg at (2, 1, 0)): moving/rotating part then owner preserves exact world frames.
    const rotatedParent = `${HEADER}
#53=IFCCARTESIANPOINT((2.,1.,0.));
#54=IFCDIRECTION((0.,0.,1.));
#55=IFCDIRECTION((0.,1.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#51=IFCLOCALPLACEMENT($,#52);
#40=IFCBUILDINGSTOREY('4mUkl32yn9qRSPvBJVyWYc',$,'L1',$,$,#51,$,$,.ELEMENT.,0.);
#50=IFCWALL('4nUkl32yn9qRSPvBJVyWYd',$,'W1',$,$,#51,$,$,.STANDARD.);
#100=IFCRELCONTAINEDINSPATIALSTRUCTURE('4oUkl32yn9qRSPvBJVyWYe',$,$,$,(#50),#40);
ENDSEC;
END-ISO-10303-21;`;
    const sRot = session(await parse(rotatedParent));
    expect(translateProduct(sRot.store, sRot.view, sRot.editor, 50, [1, 0, 0]).ok).toBe(true);
    expectVecClose(worldFrames(await parse(sRot.text())).get(50)!.o, [3, 1, 0]);
    expectVecClose(worldFrames(await parse(sRot.text())).get(50)!.x, [0, 1, 0]);
    expect(translateProduct(sRot.store, sRot.view, sRot.editor, 40, [5, 0, 0]).ok).toBe(true);
    expectVecClose(worldFrames(await parse(sRot.text())).get(40)!.o, [7, 1, 0]);
    expectVecClose(worldFrames(await parse(sRot.text())).get(50)!.o, [8, 1, 0]);
    expect(rotateProductYaw(sRot.store, sRot.view, sRot.editor, 50, Math.PI / 2).ok).toBe(true);
    expectVecClose(worldFrames(await parse(sRot.text())).get(50)!.x, [-1, 0, 0]);

    // Case 5: Independently placed contained wall (its own root LP #61, NOT #51) does NOT start following Storey #40.
    const independentWall = `${HEADER}
#53=IFCCARTESIANPOINT((2.,1.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,$,$);
#51=IFCLOCALPLACEMENT($,#52);
#63=IFCCARTESIANPOINT((5.,0.,0.));
#62=IFCAXIS2PLACEMENT3D(#63,$,$);
#61=IFCLOCALPLACEMENT($,#62);
#40=IFCBUILDINGSTOREY('4pUkl32yn9qRSPvBJVyWYf',$,'L1',$,$,#51,$,$,.ELEMENT.,0.);
#50=IFCWALL('4qUkl32yn9qRSPvBJVyWYg',$,'Indep',$,$,#61,$,$,.STANDARD.);
#100=IFCRELCONTAINEDINSPATIALSTRUCTURE('4rUkl32yn9qRSPvBJVyWYh',$,$,$,(#50),#40);
ENDSEC;
END-ISO-10303-21;`;
    const sIndep = session(await parse(independentWall));
    expect(translateProduct(sIndep.store, sIndep.view, sIndep.editor, 50, [1, 0, 0]).ok).toBe(true);
    expect(translateProduct(sIndep.store, sIndep.view, sIndep.editor, 40, [5, 0, 0]).ok).toBe(true);
    const fIndep = worldFrames(await parse(sIndep.text()));
    expectVecClose(fIndep.get(40)!.o, [7, 1, 0]);
    expectVecClose(fIndep.get(50)!.o, [6, 0, 0]);

    // Case 6: 3-level chain Storey #40 -> Wall #50 -> Opening #60 all on #51: move #60 (+0.2), #50 (+1), #40 (+5) -> +5, +6, +6.2.
    const chain3 = `${HEADER}
#53=IFCCARTESIANPOINT((0.,0.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,$,$);
#51=IFCLOCALPLACEMENT($,#52);
#40=IFCBUILDINGSTOREY('4sUkl32yn9qRSPvBJVyWYi',$,'L1',$,$,#51,$,$,.ELEMENT.,0.);
#50=IFCWALL('4tUkl32yn9qRSPvBJVyWYj',$,'W1',$,$,#51,$,$,.STANDARD.);
#60=IFCOPENINGELEMENT('4uUkl32yn9qRSPvBJVyWYk',$,'O1',$,$,#51,$,$,.OPENING.);
#100=IFCRELCONTAINEDINSPATIALSTRUCTURE('4vUkl32yn9qRSPvBJVyWYl',$,$,$,(#50),#40);
#101=IFCRELVOIDSELEMENT('4wUkl32yn9qRSPvBJVyWYm',$,$,$,#50,#60);
ENDSEC;
END-ISO-10303-21;`;
    const sChain = session(await parse(chain3));
    expect(translateProduct(sChain.store, sChain.view, sChain.editor, 60, [0.2, 0, 0]).ok).toBe(true);
    expect(translateProduct(sChain.store, sChain.view, sChain.editor, 50, [1, 0, 0]).ok).toBe(true);
    expect(translateProduct(sChain.store, sChain.view, sChain.editor, 40, [5, 0, 0]).ok).toBe(true);
    const fChain = worldFrames(await parse(sChain.text()));
    expectVecClose(fChain.get(40)!.o, [5, 0, 0]);
    expectVecClose(fChain.get(50)!.o, [6, 0, 0]);
    expectVecClose(fChain.get(60)!.o, [6.2, 0, 0]);

    // Case 7: Tilted shared owner (Axis=(0, 0.6, 0.8), Ref=(1, 0, 0)): yaw part by pi/4 keeps exact relative frame
    //         so translating owner afterward carries the part with its exact rotated frame; degenerate tilted yaw refuses with 0 writes.
    const tiltedOwner = `${HEADER}
#53=IFCCARTESIANPOINT((0.,0.,0.));
#54=IFCDIRECTION((0.,0.6,0.8));
#55=IFCDIRECTION((1.,0.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#51=IFCLOCALPLACEMENT($,#52);
#40=IFCBUILDINGSTOREY('4xUkl32yn9qRSPvBJVyWYn',$,'L1',$,$,#51,$,$,.ELEMENT.,0.);
#50=IFCWALL('4yUkl32yn9qRSPvBJVyWYo',$,'W1',$,$,#51,$,$,.STANDARD.);
#100=IFCRELCONTAINEDINSPATIALSTRUCTURE('4zUkl32yn9qRSPvBJVyWYp',$,$,$,(#50),#40);
ENDSEC;
END-ISO-10303-21;`;
    const sTilt = session(await parse(tiltedOwner));
    // Reference: unshared tilted placement rotated by pi/4 produces the exact target world frame.
    const unsharedTilt = tiltedOwner
      .replace("#40=IFCBUILDINGSTOREY('4xUkl32yn9qRSPvBJVyWYn',$,'L1',$,$,#51,", "#40=IFCBUILDINGSTOREY('4xUkl32yn9qRSPvBJVyWYn',$,'L1',$,$,#41,")
      .replace('ENDSEC;\nEND-ISO', '#41=IFCLOCALPLACEMENT($,#5);\nENDSEC;\nEND-ISO');
    const sTiltRef = session(await parse(unsharedTilt));
    expect(rotateProductYaw(sTiltRef.store, sTiltRef.view, sTiltRef.editor, 50, Math.PI / 4).ok).toBe(true);
    const wantTiltFrame = worldFrames(await parse(sTiltRef.text())).get(50)!;

    expect(rotateProductYaw(sTilt.store, sTilt.view, sTilt.editor, 50, Math.PI / 4).ok).toBe(true);
    const tiltAfterYaw = worldFrames(await parse(sTilt.text()));
    expectVecClose(tiltAfterYaw.get(50)!.x, wantTiltFrame.x);
    expectVecClose(tiltAfterYaw.get(50)!.z, wantTiltFrame.z);
    const tiltOwnerMove = translateProduct(sTilt.store, sTilt.view, sTilt.editor, 40, [5, 0, 0]);
    expect(tiltOwnerMove.ok).toBe(true);
    if (tiltOwnerMove.ok) expect(tiltOwnerMove.carried ?? []).toContain(50);
    const tiltAfterMove = worldFrames(await parse(sTilt.text()));
    expectVecClose(tiltAfterMove.get(40)!.o, [5, 0, 0]);
    expectVecClose(tiltAfterMove.get(50)!.o, [5, 0, 0]);
    expectVecClose(tiltAfterMove.get(50)!.x, wantTiltFrame.x);
    expectVecClose(tiltAfterMove.get(50)!.z, wantTiltFrame.z);

    // Degenerate tilted yaw (Axis=(0,1,0), Ref=(1,0,0), yaw pi/2 -> Ref parallel to Axis): refuses before any write.
    const degTilt = tiltedOwner.replace('#54=IFCDIRECTION((0.,0.6,0.8));', '#54=IFCDIRECTION((0.,1.,0.));');
    const sDeg = session(await parse(degTilt));
    const degRes = rotateProductYaw(sDeg.store, sDeg.view, sDeg.editor, 50, Math.PI / 2);
    expect(degRes.ok).toBe(false);
    if (!degRes.ok) expect(degRes.reason).toMatch(/^Cannot split shared IfcLocalPlacement/);
    expect(sDeg.view.getNewEntities()).toHaveLength(0);
    expect(sDeg.view.getMutations()).toHaveLength(0);

    // Case 8: Non-finite derived local coordinates on split (origin x=-1e308, setProductPosition x=1e308) refuses with 0 writes.
    const extremeOrigin = storeyWalls.replace('#53=IFCCARTESIANPOINT((2.,1.,0.));', '#53=IFCCARTESIANPOINT((-1.E+308,0.,0.));');
    const sOverflow = session(await parse(extremeOrigin));
    const overflowRes = setProductPosition(sOverflow.store, sOverflow.view, sOverflow.editor, 50, [1e308, 0, 0]);
    expect(overflowRes.ok).toBe(false);
    if (!overflowRes.ok) expect(overflowRes.reason).toMatch(/finite/i);
    expect(sOverflow.view.getNewEntities()).toHaveLength(0);
    expect(sOverflow.view.getMutations()).toHaveLength(0);
  });

  it('200-seed random sequences over sole/shared LPs, relations, retypes, deleted creations, journal rewrites (warm/cold per step), and record-growth bounds match ownership oracle (#15403)', async () => {
    const baseBody = (extraRels: string, entity50Type: 'IFCBUILDINGELEMENTPROXY' | 'IFCBUILDINGSTOREY' = 'IFCBUILDINGELEMENTPROXY') => `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('rand.ifc','2026-12-26T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4X3'));ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#53=IFCCARTESIANPOINT((0.,0.,0.));
#54=IFCDIRECTION((0.,0.,1.));
#55=IFCDIRECTION((1.,0.,0.));
#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#51=IFCLOCALPLACEMENT($,#52);
#50=${entity50Type}('0aUkl32yn9qRSPvBJVyWYa',$,'Tree',$,$,#51,$,$,${entity50Type === 'IFCBUILDINGSTOREY' ? '.ELEMENT.,0.' : '$'});
#61=IFCLOCALPLACEMENT(#51,#62);
#62=IFCAXIS2PLACEMENT3D(#63,$,$);
#63=IFCCARTESIANPOINT((1.,0.,0.));
#60=IFCBUILDINGELEMENTPROXY('0bUkl32yn9qRSPvBJVyWYb',$,'Branch',$,$,#61,$,$,$);
#72=IFCAXIS2PLACEMENTLINEAR(#4,$,$);
#71=IFCLINEARPLACEMENT(#61,#72,$);
#70=IFCSIGNAL('0cUkl32yn9qRSPvBJVyWYc',$,'Signal',$,$,#71,$,$,$);
#82=IFCVIRTUALGRIDINTERSECTION((#4,#4),(0.,0.,0.));
#81=IFCGRIDPLACEMENT(#51,#82,$);
#80=IFCCOLUMN('0dUkl32yn9qRSPvBJVyWYd',$,'GridCol',$,$,#81,$,$,.COLUMN.);
#91=IFCLOCALPLACEMENT($,#92);
#92=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#90=IFCWALL('0eUkl32yn9qRSPvBJVyWYe',$,'Stranger',$,$,#91,$,$,.STANDARD.);
#95=IFCWALL('0fUkl32yn9qRSPvBJVyWYf',$,'Roamer',$,$,#51,$,$,.STANDARD.);
#152=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#151=IFCLOCALPLACEMENT($,#152);
#150=IFCBUILDINGELEMENTPROXY('1aUkl32yn9qRSPvBJVyWYa',$,'SoleTree',$,$,#151,$,$,$);
#161=IFCLOCALPLACEMENT(#151,#162);
#162=IFCAXIS2PLACEMENT3D(#63,$,$);
#160=IFCBUILDINGELEMENTPROXY('1bUkl32yn9qRSPvBJVyWYb',$,'SoleBranch',$,$,#161,$,$,$);
#171=IFCLINEARPLACEMENT(#161,#72,$);
#170=IFCSIGNAL('1cUkl32yn9qRSPvBJVyWYc',$,'SoleSignal',$,$,#171,$,$,$);
#181=IFCGRIDPLACEMENT(#151,#82,$);
#180=IFCCOLUMN('1dUkl32yn9qRSPvBJVyWYd',$,'SoleGridCol',$,$,#181,$,$,.COLUMN.);
${extraRels}ENDSEC;
END-ISO-10303-21;`;

    interface Variant {
      name: string;
      store: IfcDataStore;
      baseFrames: ReturnType<typeof worldFrames>;
      /** Static ownership edges `parent -> children` in this variant (filtered for live non-deleted children at step time). */
      edges: ReadonlyMap<number, readonly number[]>;
    }
    const rawVariants: Array<{ name: string; rels: string; t50?: 'IFCBUILDINGSTOREY'; edges: Array<[number, number[]]> }> = [
      { name: 'none', rels: '', edges: [] },
      { name: 'agg-50-95', rels: "#200=IFCRELAGGREGATES('9aUkl32yn9qRSPvBJVyWY0',$,$,$,#50,(#95));\n", edges: [[50, [95]]] },
      { name: 'nests-50-95', rels: "#200=IFCRELNESTS('9bUkl32yn9qRSPvBJVyWY1',$,$,$,#50,(#95));\n", edges: [[50, [95]]] },
      {
        name: 'voids-fills-50-95-80',
        rels: "#200=IFCRELVOIDSELEMENT('9cUkl32yn9qRSPvBJVyWY2',$,$,$,#50,#95);\n#201=IFCRELFILLSELEMENT('9dUkl32yn9qRSPvBJVyWY3',$,$,$,#95,#80);\n",
        edges: [[50, [95]], [95, [80]]],
      },
      { name: 'agg-50-80', rels: "#200=IFCRELAGGREGATES('9eUkl32yn9qRSPvBJVyWY4',$,$,$,#50,(#80));\n", edges: [[50, [80]]] },
      {
        name: 'contained-50-95-80',
        rels: "#200=IFCRELCONTAINEDINSPATIALSTRUCTURE('9fUkl32yn9qRSPvBJVyWY5',$,$,$,(#95,#80),#50);\n",
        t50: 'IFCBUILDINGSTOREY',
        edges: [[50, [95, 80]]],
      },
    ];
    const variants: Variant[] = [];
    for (const rv of rawVariants) {
      const store = await parse(baseBody(rv.rels, rv.t50 ?? 'IFCBUILDINGELEMENTPROXY'));
      variants.push({ name: rv.name, store, baseFrames: worldFrames(store), edges: new Map(rv.edges) });
    }

    const products = [50, 60, 70, 80, 90, 95, 150, 160, 170, 180] as const;
    const localProducts = [50, 60, 90, 95, 150, 160] as const;
    const retypeTargets = [60, 90, 95, 160] as const;
    const retypeClasses = ['IfcSlab', 'IfcColumn', 'IfcBeam', 'IfcWall'] as const;
    const initialLpOf = new Map<number, number>([[50, 51], [60, 61], [70, 71], [80, 81], [90, 91], [95, 51], [150, 151], [160, 161], [170, 171], [180, 181]]);
    const HASH = '0'.repeat(64);

    // Plain ownership oracle:
    //   - Moved group = target + live owned direct users of targetLp (counts as ONE user).
    //   - mustCopy: any direct user EVER (incl. deleted/authored) outside the live moved group.
    //   - hasActiveUnrelated: any non-deleted direct user outside owned(target) -> unowned followers stay + notice.
    const oracleMove = (s: Session, variant: Variant, target: number, deletedAuthoredByLp: ReadonlyMap<number, ReadonlySet<number>>): { carried: Set<number>; leftBehind: Set<number>; mustCopy: boolean } => {
      const liveLpOf = new Map<number, number>();
      const everUsers = new Map<number, Set<number>>();
      const addEver = (lp: number, id: number) => {
        let set = everUsers.get(lp);
        if (!set) { set = new Set(); everUsers.set(lp, set); }
        set.add(id);
      };
      for (const id of products) {
        const initLp = initialLpOf.get(id);
        if (initLp !== undefined) addEver(initLp, id);
        if (s.view.isDeleted(id)) continue;
        const lp = refId(readAttributes(s.store, s.view, s.editor, id)?.[5]);
        if (lp !== null) { liveLpOf.set(id, lp); addEver(lp, id); }
      }
      for (const [lp, ids] of deletedAuthoredByLp) for (const authId of ids) addEver(lp, authId);
      for (const m of s.view.getMutations(0)) {
        if (m.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && m.attributeName === '@5') {
          const o = refId(m.oldValue), n = refId(m.newValue);
          if (o !== null) addEver(o, m.entityId);
          if (n !== null) addEver(n, m.entityId);
        }
      }
      const liveOwned = (ownerId: number): Set<number> => {
        const out = new Set<number>();
        const stack = [ownerId];
        while (stack.length > 0) {
          for (const child of variant.edges.get(stack.pop()!) ?? []) {
            if (s.view.isDeleted(child) || out.has(child)) continue;
            out.add(child);
            stack.push(child);
          }
        }
        return out;
      };
      const targetLp = liveLpOf.get(target)!;
      const directEver = [...(everUsers.get(targetLp) ?? [])].filter((id) => id !== target);
      const owned = liveOwned(target);
      const ownedLiveDirect = new Set<number>();
      for (const id of products) {
        if (id !== target && !s.view.isDeleted(id) && liveLpOf.get(id) === targetLp && owned.has(id)) {
          ownedLiveDirect.add(id);
        }
      }
      const stayingEver = directEver.filter((id) => !ownedLiveDirect.has(id));
      const activeUnrelated = directEver.filter((id) => !s.view.isDeleted(id) && !owned.has(id));
      const anyCompetingOwned = new Set<number>();
      for (const co of activeUnrelated) {
        for (const id of liveOwned(co)) anyCompetingOwned.add(id);
      }
      const carried = new Set<number>([target, ...ownedLiveDirect]);
      const leftBehind = new Set<number>();
      // Group relative descendants by their direct child LP under targetLp.
      const directChildLps = new Set<number>();
      const ownerOfChildLp = new Map<number, number[]>();
      for (const id of products) {
        if (id === target || s.view.isDeleted(id)) continue;
        let cur: number | null = liveLpOf.get(id) ?? null;
        let underTarget: number | null = null;
        for (let d = 0; d < 16 && cur !== null; d++) {
          const parent = refId(readAttributes(s.store, s.view, s.editor, cur)?.[0]);
          if (parent === targetLp) { underTarget = cur; break; }
          cur = parent;
        }
        if (underTarget !== null) {
          directChildLps.add(underTarget);
          const list = ownerOfChildLp.get(underTarget) ?? [];
          list.push(id);
          ownerOfChildLp.set(underTarget, list);
        }
      }
      for (const childLp of directChildLps) {
        const owners = ownerOfChildLp.get(childLp) ?? [];
        if (activeUnrelated.length === 0) {
          for (const id of owners) carried.add(id);
        } else if (owners.some((id) => owned.has(id))) {
          for (const id of owners) carried.add(id);
        } else {
          for (const id of owners) if (!anyCompetingOwned.has(id)) leftBehind.add(id);
        }
      }
      return { carried, leftBehind, mustCopy: stayingEver.length > 0 };
    };

    const unusedCreatedLpIds = (stepText: string, view: Session['view']): number[] => {
      const lpIds: number[] = [];
      const refs = new Set<number>();
      for (const line of stepText.split('\n')) {
        const m = /^#(\d+)=([A-Z0-9_]+)\((.*)\);/.exec(line.trim());
        if (!m) continue;
        const id = Number(m[1]);
        if (m[2] === 'IFCLOCALPLACEMENT' && view.hasNewEntity(id)) lpIds.push(id);
        for (const rm of m[3]!.matchAll(/#(\d+)/g)) refs.add(Number(rm[1]));
      }
      return lpIds.filter((id) => !refs.has(id));
    };

    const ensureOwnedRecord = placementCore.ensureOwnedRecord;
    const seedCount = Number(process.env.IFC_LITE_RANDOM_SEEDS ?? '200');
    const runSeed = async (seedIndex: number, preWarmLog: boolean): Promise<Array<{ carried: number[]; leftBehind: number[]; lpAfter: number }>> => {
      const variant = variants[seedIndex % variants.length]!;
      const s = session(variant.store);
      const trace: Array<{ carried: number[]; leftBehind: number[]; lpAfter: number }> = [];
      let seed = (0x51a7c3d9 ^ Math.imul(seedIndex + 1, 2654435761)) >>> 0;
      const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
      const snapshots: Array<{ snap: string; auth: Map<number, Set<number>>; orphaned: Set<number> }> = [];
      const orphanedCreatedLps = new Set<number>();
      const deletedAuthoredByLp = new Map<number, Set<number>>();
      const cloneAuthMap = () => new Map([...deletedAuthoredByLp].map(([lp, set]) => [lp, new Set(set)]));
      const recordDeletedAuth = (lp: number, id: number) => {
        let set = deletedAuthoredByLp.get(lp);
        if (!set) { set = new Set(); deletedAuthoredByLp.set(lp, set); }
        set.add(id);
      };
      let authoredWallSaved: ReturnType<typeof s.view.createEntity> | null = null;
      let authoredWallOrig: [number, number, number] | null = null;
      const initSnap = snapshotOverlay(s.view, { sourceContentHash: HASH });
      for (let step = 0; step < 8; step++) {
        const op = next() % 12;
        if (op === 0) {
          const who = products[next() % products.length];
          if (s.view.isDeleted(who)) continue;
          const tag = next() % 2 === 0 ? '#51' : '#51 West #151';
          const attr = next() % 3 === 0 ? 'Representation' : (next() % 2 === 0 ? 'Name' : 'Description');
          s.editor.setAttribute(who, attr, tag);
          // Outside journal tamper + empty unknown-schema deletion must never affect warm/cold parity or create false copies.
          const rows = s.view.getMutations();
          if (rows.length > 0) rows[0]!.oldValue = '#51';
          const bot = s.view.createEntity('ACMEROBOT', []);
          s.view.deleteEntity(bot.expressId);
          continue;
        }
        if (op === 1) {
          if (preWarmLog) ensureOwnedRecord?.(s.store, s.view, s.editor, 162, 161, 1);
          const who = retypeTargets[next() % retypeTargets.length];
          if (!s.view.isDeleted(who)) s.view.setEntityType(who, retypeClasses[next() % retypeClasses.length]);
          continue;
        }
        if (op === 2 && !s.view.isDeleted(95)) {
          const cur95 = resolvePlacementChain(s.store, s.view, s.editor, 95)!.localPlacementId;
          if (s.view.hasNewEntity(cur95)) orphanedCreatedLps.add(cur95);
          s.editor.setPositionalAttribute(95, 5, `#${cur95 === 51 ? 91 : 51}`);
          continue;
        }
        if (op === 3 && !s.view.isDeleted(95)) {
          snapshots.push({ snap: snapshotOverlay(s.view, { sourceContentHash: HASH }), auth: cloneAuthMap(), orphaned: new Set(orphanedCreatedLps) });
          const cur95 = resolvePlacementChain(s.store, s.view, s.editor, 95)!.localPlacementId;
          if (s.view.hasNewEntity(cur95)) orphanedCreatedLps.add(cur95);
          s.view.deleteEntity(95);
          continue;
        }
        if (op === 4 && snapshots.length > 0) {
          const prev = snapshots.pop()!;
          restoreOverlay(s.view, prev.snap, { sourceContentHash: HASH, replace: true });
          deletedAuthoredByLp.clear();
          for (const [lp, set] of prev.auth) deletedAuthoredByLp.set(lp, new Set(set));
          orphanedCreatedLps.clear();
          for (const id of prev.orphaned) orphanedCreatedLps.add(id);
          continue;
        }
        if (op === 5 && !authoredWallSaved) {
          // Create a new authored wall on #51, delete it (stashed in forgottenEntityOverlay), then tamper with the old handle.
          const rawAuth = s.view.createEntity('IfcWall', [`9${String(seedIndex).padStart(4, '0')}kl32yn9qRSPvBJVyW`, null, 'Auth', null, null, '#51', null, null, '.STANDARD.']);
          authoredWallSaved = structuredClone(rawAuth);
          authoredWallOrig = [...worldFrames(s.store, s.view).get(rawAuth.expressId)!.o];
          s.view.deleteEntity(rawAuth.expressId);
          rawAuth.attributes[5] = '#91';
          recordDeletedAuth(51, rawAuth.expressId);
          continue;
        }
        if (op === 6) {
          // Journal rewrite without querying in between (preserves length & tail ID).
          const tmpA = s.view.createEntity('IfcWall', [`8${String(step).padStart(4, '0')}kl32yn9qRSPvBJVyW`, null, 'TmpA', null, null, '#91', null, null, '.STANDARD.']);
          s.view.setAttribute(tmpA.expressId, 'Name', 'TmpA1');
          s.view.setAttribute(tmpA.expressId, 'Description', 'TmpD1');
          const tmpB = s.view.createEntity('IfcCartesianPoint', [[7, 8, 9]]);
          if (preWarmLog) ensureOwnedRecord?.(s.store, s.view, s.editor, 162, 161, 1);
          const cur90 = resolvePlacementChain(s.store, s.view, s.editor, 90)!.localPlacementId;
          s.view.deleteEntity(tmpA.expressId);
          recordDeletedAuth(91, tmpA.expressId);
          s.view.deleteEntity(tmpB.expressId);
          s.view.setPositionalAttribute(90, 5, '#51');
          s.view.setPositionalAttribute(90, 5, `#${cur90}`);
          s.view.restoreNewEntity(tmpB);
          continue;
        }
        const candidates = [50, 90, 150, ...(s.view.isDeleted(95) ? [] : [95])];
        const target = candidates[next() % candidates.length];
        const targetLpBefore = resolvePlacementChain(s.store, s.view, s.editor, target)!.localPlacementId;
        const { carried: expectedFollowers, leftBehind: expectedLeftBehind, mustCopy } = oracleMove(s, variant, target, deletedAuthoredByLp);
        const beforeFrames = worldFrames(s.store, s.view);
        const readerBefore = new AnchorEntityReader(s.store, s.view);
        const parentLpBefore = refId(readerBefore.entity(targetLpBefore)?.attributes[0]);
        const parentFrameBefore = parentLpBefore !== null ? placementInAncestor(readerBefore, parentLpBefore, null) : null;
        const newEntitiesBefore = s.view.getNewEntities().length;
        snapshots.push({ snap: snapshotOverlay(s.view, { sourceContentHash: HASH }), auth: cloneAuthMap(), orphaned: new Set(orphanedCreatedLps) });
        if (op % 2 === 1) {
          const dx = ((next() % 5) + 1) * 0.5;
          const worldDelta: [number, number, number] = parentFrameBefore
            ? [parentFrameBefore.x[0] * dx, parentFrameBefore.x[1] * dx, parentFrameBefore.x[2] * dx]
            : [dx, 0, 0];
          const res = translateProduct(s.store, s.view, s.editor, target, [dx, 0, 0]);
          expect(res.ok, `seed=${seedIndex} (${variant.name}) step=${step} move #${target}`).toBe(true);
          if (res.ok) {
            const carried = [...new Set([target, ...(res.carried ?? [])])].sort((a, b) => a - b);
            const leftBehind = [...(res.leftBehind ?? [])].sort((a, b) => a - b);
            expect(carried, `seed=${seedIndex} (${variant.name}) step=${step} carried`).toEqual([...expectedFollowers].sort((a, b) => a - b));
            expect(leftBehind, `seed=${seedIndex} (${variant.name}) step=${step} leftBehind`).toEqual([...expectedLeftBehind].sort((a, b) => a - b));
            const lpAfter = resolvePlacementChain(s.store, s.view, s.editor, target)!.localPlacementId;
            if (mustCopy) {
              expect(lpAfter, `seed=${seedIndex} (${variant.name}) step=${step} must clone #${targetLpBefore}`).not.toBe(targetLpBefore);
              if (targetLpBefore === 51) expectVecClose(readAttributes(s.store, s.view, s.editor, 53)![0] as number[], [0, 0, 0]);
            } else {
              expect(lpAfter, `seed=${seedIndex} (${variant.name}) step=${step} must NOT copy #${targetLpBefore}`).toBe(targetLpBefore);
              // Repeated move of an already-owned placement must not grow LP count.
              const afterEntities = s.view.getNewEntities().length;
              expect(afterEntities - newEntitiesBefore, `seed=${seedIndex} (${variant.name}) step=${step} no extra LP copy`).toBeLessThanOrEqual(2);
            }
            // Immediate second nudge of the same target must NEVER create another entity.
            const entitiesBeforeNudge = s.view.getNewEntities().length;
            expect(translateProduct(s.store, s.view, s.editor, target, [0.25, 0, 0]).ok).toBe(true);
            expect(s.view.getNewEntities().length, `seed=${seedIndex} (${variant.name}) step=${step} repeat nudge no entity growth`).toBe(entitiesBeforeNudge);
            expect(translateProduct(s.store, s.view, s.editor, target, [-0.25, 0, 0]).ok).toBe(true);
            expect(s.view.getNewEntities().length, `seed=${seedIndex} (${variant.name}) step=${step} repeat nudge back no entity growth`).toBe(entitiesBeforeNudge);
            trace.push({ carried, leftBehind, lpAfter });
          }
          const afterFrames = worldFrames(s.store, s.view);
          for (const id of localProducts) {
            if (s.view.isDeleted(id)) continue;
            const b = beforeFrames.get(id)!.o;
            const a = afterFrames.get(id)!.o;
            const want = expectedFollowers.has(id) ? worldDelta : [0, 0, 0];
            expectVecClose([a[0] - b[0], a[1] - b[1], a[2] - b[2]], want);
          }
        } else {
          const res = rotateProductYaw(s.store, s.view, s.editor, target, Math.PI / 2);
          expect(res.ok, `seed=${seedIndex} (${variant.name}) step=${step} rotate #${target}`).toBe(true);
          if (res.ok) {
            const carried = [...new Set([target, ...(res.carried ?? [])])].sort((a, b) => a - b);
            const leftBehind = [...(res.leftBehind ?? [])].sort((a, b) => a - b);
            expect(carried, `seed=${seedIndex} (${variant.name}) step=${step} rot carried`).toEqual([...expectedFollowers].sort((a, b) => a - b));
            expect(leftBehind, `seed=${seedIndex} (${variant.name}) step=${step} rot leftBehind`).toEqual([...expectedLeftBehind].sort((a, b) => a - b));
            const lpAfter = resolvePlacementChain(s.store, s.view, s.editor, target)!.localPlacementId;
            if (mustCopy) {
              expect(lpAfter, `seed=${seedIndex} (${variant.name}) step=${step} rot must clone #${targetLpBefore}`).not.toBe(targetLpBefore);
            } else {
              expect(lpAfter, `seed=${seedIndex} (${variant.name}) step=${step} rot must NOT copy #${targetLpBefore}`).toBe(targetLpBefore);
            }
            trace.push({ carried, leftBehind, lpAfter });
          }
          const afterFrames = worldFrames(s.store, s.view);
          for (const id of localProducts) {
            if (s.view.isDeleted(id)) continue;
            const bx = beforeFrames.get(id)!.x;
            const ax = afterFrames.get(id)!.x;
            const wantX: [number, number, number] = expectedFollowers.has(id) ? [-bx[1], bx[0], bx[2]] : bx;
            expectVecClose(ax, wantX);
          }
        }
      }
      if (seedIndex % 10 === 0) {
        // Restore deleted authored wall if created on #51 and verify it returns undisplaced to its exact pre-delete position.
        if (authoredWallSaved && authoredWallOrig && s.view.isDeleted(authoredWallSaved.expressId)) {
          s.view.restoreNewEntity(authoredWallSaved);
          const restoredAuth = worldFrames(s.store, s.view).get(authoredWallSaved.expressId)!;
          expectVecClose(restoredAuth.o, authoredWallOrig);
          s.view.deleteEntity(authoredWallSaved.expressId);
        }
        const exportedText = s.text('IFC4X3');
        const leakedLps = unusedCreatedLpIds(exportedText, s.view).filter((id) => !orphanedCreatedLps.has(id));
        expect(leakedLps, `seed=${seedIndex} (${variant.name}) no leaked created IfcLocalPlacement`).toEqual([]);
        const reopened = await parse(exportedText);
        const live = worldFrames(s.store, s.view);
        const exported = worldFrames(reopened);
        for (const id of localProducts) {
          if (s.view.isDeleted(id)) continue;
          expectVecClose(exported.get(id)!.o, live.get(id)!.o);
          expectVecClose(exported.get(id)!.x, live.get(id)!.x);
        }
        restoreOverlay(s.view, initSnap, { sourceContentHash: HASH, replace: true });
        const restored = worldFrames(await parse(s.text('IFC4X3')));
        for (const id of localProducts) {
          expectVecClose(restored.get(id)!.o, variant.baseFrames.get(id)!.o);
          expectVecClose(restored.get(id)!.x, variant.baseFrames.get(id)!.x);
        }
      }
      return trace;
    };

    for (let seedIndex = 0; seedIndex < seedCount; seedIndex++) {
      const coldTrace = await runSeed(seedIndex, false);
      // Compare warm vs cold log cache at every step on every 5th seed (100% parity required).
      if (seedIndex % 5 === 0) {
        const warmTrace = await runSeed(seedIndex, true);
        expect(warmTrace).toEqual(coldTrace);
      }
    }
  }, 60_000);
});

// Real-model proofs against tests/models (skipped cleanly when fixtures are absent).
const MODELS_DIR = process.env.IFC_LITE_MODELS_DIR ?? resolve(process.cwd(), '../../tests/models');

function modelPath(rel: string): string | null {
  for (const base of [MODELS_DIR, resolve(process.cwd(), 'tests/models')]) {
    const p = resolve(base, rel);
    if (existsSync(p)) return p;
  }
  return null;
}

describe('real-model shared placement proofs (#15403)', () => {
  const cases = [
    { name: 'duplex.ifc window #6426 (shared origin point)', file: 'ara3d/duplex.ifc', id: 6426, delta: [1, 0, 0] as [number, number, number], expectedMoved: [6426] },
    { name: 'example.ifc column #232 (shared origin point)', file: 'ara3d/example.ifc', id: 232, delta: [1000, 0, 0] as [number, number, number], expectedMoved: [232] },
    { name: '1007_roof wall #328 (shared origin point across site/building/storey)', file: 'issues/1007_roof_brep_opening_winding.ifc', id: 328, delta: [1, 0, 0] as [number, number, number], expectedMoved: [328] },
  ];

  for (const tc of cases) {
    const full = modelPath(tc.file);
    it.skipIf(!full)(tc.name, async () => {
      const content = await readFile(full!, 'utf8');
      const s = session(await parse(content));
      const before = worldFrames(s.store);
      const res = translateProduct(s.store, s.view, s.editor, tc.id, tc.delta, { refreshAttachedTops: false });
      expect(res.ok).toBe(true);
      const reopened = await parse(s.text());
      const diff = movedIds(before, worldFrames(reopened), 1e-4);
      // Every moved entity must be the moved element (or an opening/filling belonging to it).
      expect(diff.has(tc.id)).toBe(true);
      expectVecClose(diff.get(tc.id)!, tc.delta, 1e-4);
      for (const expectedId of tc.expectedMoved) expect(diff.has(expectedId)).toBe(true);
      // Specifically ensure none of the unrelated products/spatial containers shifted.
      for (const [id, d] of diff) {
        if (id === tc.id) continue;
        const type = reopened.entities.getTypeName(id).toUpperCase();
        expect(['IFCOPENINGELEMENT', 'IFCDOOR', 'IFCWINDOW']).toContain(type);
        expectVecClose(d, tc.delta, 1e-4);
      }
    });
  }

  const sharedLpFile = modelPath('issues/828_sectioned-solid.ifc');
  it.skipIf(!sharedLpFile)('828_sectioned-solid.ifc (24/24 elements on 2 shared IfcLocalPlacements)', async () => {
    const content = await readFile(sharedLpFile!, 'utf8');
    const s = session(await parse(content));
    const before = worldFrames(s.store);
    const targetId = [...before.keys()].find(id => !['IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY'].includes(s.store.entities.getTypeName(id).toUpperCase()))!;
    expect(targetId).toBeDefined();
    const res = translateProduct(s.store, s.view, s.editor, targetId, [1, 0, 0], { refreshAttachedTops: false });
    expect(res.ok).toBe(true);
    const diff = movedIds(before, worldFrames(await parse(s.text())), 1e-4);
    expect([...diff.keys()]).toEqual([targetId]);
    expectVecClose(diff.get(targetId)!, [1, 0, 0], 1e-4);
  });

  // Real shared-LP fixtures: every product (including building/storey/facility on parent LP) moves cleanly, and parents never move.
  const sharedParentLpFiles = [
    'test.ifc',
    'test-colors.ifc',
    'issues/828_sectioned-solid.ifc',
    'issues/832_opening_representations.ifc',
    'issues/860_solid_stratum.ifc',
  ].map((rel) => ({ rel, full: modelPath(rel) }));
  const presentSharedParentLp = sharedParentLpFiles.filter((f) => f.full !== null);
  it.skipIf(presentSharedParentLp.length === 0)('every product sharing an IfcLocalPlacement (including parent-sharing buildings/storeys/facilities) moves cleanly with parent untouched', async () => {
    let totalMoves = 0;
    for (const { rel, full } of presentSharedParentLp) {
      const content = await readFile(full!, 'utf8');
      const baseStore = await parse(content);
      const before = worldFrames(baseStore);
      const byLp = new Map<number, number[]>();
      const baseReader = new AnchorEntityReader(baseStore, null);
      for (const id of before.keys()) {
        const lp = refId(baseReader.entity(id)?.attributes[5]);
        if (lp !== null) {
          const list = byLp.get(lp);
          if (list) list.push(id);
          else byLp.set(lp, [id]);
        }
      }
      const parentOf = new Map<number, Set<number>>();
      const addParent = (child: number | null, parent: number | null) => {
        if (child === null || parent === null) return;
        const set = parentOf.get(child);
        if (set) set.add(parent);
        else parentOf.set(child, new Set([parent]));
      };
      for (const relId of baseStore.entities.expressId) {
        const t = baseStore.entities.getTypeName(relId).toUpperCase();
        const attrs = baseReader.entity(relId)?.attributes;
        if (!attrs) continue;
        if (t === 'IFCRELAGGREGATES' && Array.isArray(attrs[5])) {
          const p = refId(attrs[4]);
          for (const c of attrs[5]) addParent(refId(c), p);
        } else if (t === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' && Array.isArray(attrs[4])) {
          const p = refId(attrs[5]);
          for (const c of attrs[4]) addParent(refId(c), p);
        }
      }
      const hasAncestor = (child: number, cand: number): boolean => {
        const seen = new Set<number>([child]);
        const stack = [child];
        while (stack.length > 0) {
          for (const p of parentOf.get(stack.pop()!) ?? []) {
            if (p === cand) return true;
            if (!seen.has(p)) { seen.add(p); stack.push(p); }
          }
        }
        return false;
      };
      const exportSchema = baseStore.schemaVersion === 'IFC4X3' ? 'IFC4X3' : 'IFC4';
      for (const [, group] of byLp) {
        if (group.length < 2) continue;
        for (const id of group) {
          const s = session(baseStore);
          const ancestors = group.filter((other) => other !== id && hasAncestor(id, other));
          const res = translateProduct(s.store, s.view, s.editor, id, [1, 0, 0], { refreshAttachedTops: false });
          expect(res.ok, `${rel} #${id} (${baseStore.entities.getTypeName(id)}): ${res.ok ? '' : res.reason}`).toBe(true);
          const diff = movedIds(before, worldFrames(await parse(s.text(exportSchema))), 1e-4);
          expect(diff.has(id), `${rel} #${id} moved`).toBe(true);
          for (const anc of ancestors) {
            expect(diff.has(anc), `${rel} moving #${id} must not move ancestor #${anc}`).toBe(false);
          }
          totalMoves++;
        }
      }
    }
    expect(totalMoves).toBeGreaterThan(0);
  });
});
