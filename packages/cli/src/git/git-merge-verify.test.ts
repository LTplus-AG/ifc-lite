/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests the independent post-merge invariant verifier (`verifyMergeResult`)
 * itself:
 *   1. Proves it catches EVERY known merge silent-loss case (`A1–A4`, `B1–B9`,
 *      and Greptile's merge findings `r5056088805`, `r5056088816`, `r5056088819`,
 *      `r5056088822`, `r5056088826`) when fed the buggy unfixed output.
 *   2. Exercises randomized seeded 3-way edit generation (add, edit, delete,
 *      move, reorder) across small models and proves `runGitMerge` passes
 *      verification cleanly AND any injected drop is caught.
 */

import { initDiff } from '@ifc-lite/diff';
import { parseStep } from '@ifc-lite/export';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runGitMerge } from './git-merge-engine.js';
import { verifyMergeResult } from './step-merge-verify.js';

beforeAll(async () => {
  await initDiff();
});

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

function guid(tag: string): string {
  return (tag + '0'.repeat(22)).slice(0, 22);
}

function model(data: readonly string[], schema = 'IFC4'): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('verify.ifc','2026-01-01',(''),(''),'','','');",
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    ...data,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

const INFRA1 = [
  `#1= IFCPROJECT('${guid('PROJ')}',$,'Project',$,$,$,$,(#20),#30);`,
  "#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,#23);",
  '#21= IFCAXIS2PLACEMENT3D(#22,$,$);',
  '#22= IFCCARTESIANPOINT((0.,0.,0.));',
  '#23= IFCDIRECTION((0.,1.));',
  '#30= IFCUNITASSIGNMENT((#31));',
  '#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#40= IFCLOCALPLACEMENT($,#21);',
  `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
  `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
  '#50= IFCLOCALPLACEMENT(#40,#21);',
];

const INFRA2 = [
  `#1= IFCPROJECT('${guid('PROJ')}',$,'Project',$,$,$,$,(#20),#30);`,
  "#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,#23);",
  '#21= IFCAXIS2PLACEMENT3D(#22,$,$);',
  '#22= IFCCARTESIANPOINT((0.,0.,0.));',
  '#23= IFCDIRECTION((0.,1.));',
  '#30= IFCUNITASSIGNMENT((#31));',
  '#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#40= IFCLOCALPLACEMENT($,#21);',
  `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
  `#42= IFCBUILDINGSTOREY('${guid('STR2')}',$,'Level 2',$,$,#40,$,$,.ELEMENT.,3.);`,
  `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41,#42));`,
  '#50= IFCLOCALPLACEMENT(#40,#21);',
];

describe('verifyMergeResult catches every known merge silent-loss case with fixes switched off', () => {
  it('catches A1: --resolve ours drops unrelated rename on existing wall', () => {
    const base = model([...INFRA2, `#70= IFCWALL('${guid('WALA')}',$,'Old',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C2')}',$,$,$,(#70),#42);`]);
    const ours = model([...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'Old',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`]);
    const theirs = model([...INFRA2, `#70= IFCWALL('${guid('WALA')}',$,'New',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C2')}',$,$,$,(#70),#42);`]);
    // Buggy unfixed output: kept 'Old' instead of 'New'
    const v = verifyMergeResult({ base: parseStep(base), ours: parseStep(ours), theirs: parseStep(theirs), mergedStep: ours, conflicts: [], resolve: 'ours' });
    expect(v.some((x) => x.code === 'missing-attribute-change' && x.entityKey === guid('WALA'))).toBe(true);
  });

  it('catches A2a: ours wall loses its Level 1 storey when assembly A2 in deleted S2 is held back', () => {
    const base = model([...INFRA2, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`]);
    const ours = model([...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`]);
    const theirs = model([...INFRA2, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#80= IFCELEMENTASSEMBLY('${guid('ASM2')}',$,'A2',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`, `#81= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C2')}',$,$,$,(#80),#42);`, `#82= IFCRELAGGREGATES('${guid('GA')}',$,$,$,#80,(#70));`]);
    // Buggy unfixed output: Wall A has no container relation at all
    const buggy = model([...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`]);
    const v = verifyMergeResult({ base: parseStep(base), ours: parseStep(ours), theirs: parseStep(theirs), mergedStep: buggy, conflicts: [], resolve: 'ours', warnings: [`omitted ${guid('ASM2')}`] });
    expect(v.some((x) => x.code === 'missing-relation-change' && x.entityKey === guid('WALA'))).toBe(true);
  });

  it('catches A2b: orphan opening written without its held-back host wall', () => {
    const base = model(INFRA2);
    const ours = model(INFRA1);
    const theirs = model([...INFRA2, `#70= IFCWALL('${guid('WAL2')}',$,'W2',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C2')}',$,$,$,(#70),#42);`, `#72= IFCOPENINGELEMENT('${guid('OPN2')}',$,'O2',$,$,#50,$,$,$);`, `#73= IFCRELVOIDSELEMENT('${guid('V2')}',$,$,$,#70,#72);`]);
    const buggy = model([...INFRA1, `#72= IFCOPENINGELEMENT('${guid('OPN2')}',$,'O2',$,$,#50,$,$,$);`]);
    const v = verifyMergeResult({ base: parseStep(base), ours: parseStep(ours), theirs: parseStep(theirs), mergedStep: buggy, conflicts: [], resolve: 'ours', warnings: [`omitted ${guid('WAL2')}`] });
    expect(v.some((x) => x.code === 'orphan-feature' && x.entityKey === guid('OPN2'))).toBe(true);
  });

  it('catches A2c & G1 (r5056088805): added wall snuck in without spatial parent under deleted storey', () => {
    const base = model(INFRA2);
    const ours = model(INFRA1);
    const theirs = model([...INFRA2, `#80= IFCWALL('${guid('WAL2')}',$,'W2',$,$,#50,$,$,$);`, `#81= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C2')}',$,$,$,(#80),#42);`]);
    const buggy = model([...INFRA1, `#80= IFCWALL('${guid('WAL2')}',$,'W2',$,$,#50,$,$,$);`]);
    const v = verifyMergeResult({ base: parseStep(base), ours: parseStep(ours), theirs: parseStep(theirs), mergedStep: buggy, conflicts: [], resolve: 'ours' });
    expect(v.some((x) => x.code === 'orphan-element' && x.entityKey === guid('WAL2'))).toBe(true);
  });

  it('catches A3: real property deletion suppressed under concurrent set Description edit', () => {
    const mk = (d: string, fire: boolean) => model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      "#80= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('1'),$);",
      ...(fire ? ["#81= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);"] : []),
      `#82= IFCPROPERTYSET('${guid('PS01')}',$,'Pset_WallCommon','${d}',(${fire ? '#80,#81' : '#80'}));`,
      `#83= IFCRELDEFINESBYPROPERTIES('${guid('RD1')}',$,$,$,(#70),#82);`,
    ]);
    const base = mk('Base', true);
    const ours = mk('Ours', true);
    const theirs = mk('Theirs', false);
    // Buggy unfixed output: kept FireRating even though theirs deleted it
    const v = verifyMergeResult({
      base: parseStep(base), ours: parseStep(ours), theirs: parseStep(theirs), mergedStep: ours,
      conflicts: [], resolve: 'ours',
      resolvedConflicts: [{ kind: 'concurrent-edit', globalId: guid('WALA'), ifcType: 'IfcWall', componentKey: 'pset-attr:Pset_WallCommon:Description' }],
    });
    expect(v.some((x) => x.code === 'missing-set-change' && x.detail.includes('FireRating'))).toBe(true);
  });

  it('catches A4 & G2 (r5056088816): relation Name/Description dropped on material/relation edit', () => {
    const mk = (m: string, desc: string) => model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      `#80= IFCMATERIAL('${m}',$,$);`, `#81= IFCRELASSOCIATESMATERIAL('${guid('RM')}',$,'Mat','${desc}',(#70),#80);`,
    ]);
    const base = mk('Concrete', 'OldRel');
    const theirs = mk('Brick', 'NewRel');
    const buggy = mk('Brick', '$');
    const v = verifyMergeResult({ base: parseStep(base), ours: parseStep(base), theirs: parseStep(theirs), mergedStep: buggy, conflicts: [] });
    expect(v.some((x) => x.code === 'missing-rel-attr-change')).toBe(true);
  });

  it('catches B1: IfcRelNests LIST order scrambled into GlobalId order', () => {
    const mk = (order: string) => model([
      ...INFRA1,
      `#70= IFCELEMENTASSEMBLY('${guid('ASM')}',$,'P',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`,
      `#71= IFCWALL('${guid('CH01')}',$,'C1',$,$,#50,$,$,$);`,
      `#72= IFCWALL('${guid('CH02')}',$,'C2',$,$,#50,$,$,$);`,
      `#73= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      `#74= IFCRELNESTS('${guid('NS')}',$,$,$,#70,(${order}));`,
    ]);
    const base = mk('#71,#72');
    const theirs = mk('#72,#71');
    const v = verifyMergeResult({ base: parseStep(base), ours: parseStep(base), theirs: parseStep(theirs), mergedStep: base, conflicts: [] });
    expect(v.some((x) => x.code === 'missing-list-order')).toBe(true);
  });

  it('catches B2: classification under different system name dropped when code collides', () => {
    const base = model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      "#80= IFCCLASSIFICATION('CRB','2020',$,'eBKP-H',$,$,$);", "#81= IFCCLASSIFICATIONREFERENCE($,'C2','Wall',#80,$,$);",
      `#82= IFCRELASSOCIATESCLASSIFICATION('${guid('CL1')}',$,$,$,(#70),#81);`,
    ]);
    const theirs = model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      "#80= IFCCLASSIFICATION('CRB','2020',$,'eBKP-H',$,$,$);", "#81= IFCCLASSIFICATIONREFERENCE($,'C2','Wall',#80,$,$);",
      `#82= IFCRELASSOCIATESCLASSIFICATION('${guid('CL1')}',$,$,$,(#70),#81);`,
      "#83= IFCCLASSIFICATION('CRB','2020',$,'eBKP-T',$,$,$);", "#84= IFCCLASSIFICATIONREFERENCE($,'C2','Civil',#83,$,$);",
      `#85= IFCRELASSOCIATESCLASSIFICATION('${guid('CL2')}',$,$,$,(#70),#84);`,
    ]);
    const buggy = model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      "#83= IFCCLASSIFICATION('CRB','2020',$,'eBKP-T',$,$,$);", "#84= IFCCLASSIFICATIONREFERENCE($,'C2','Civil',#83,$,$);",
      `#85= IFCRELASSOCIATESCLASSIFICATION('${guid('CL2')}',$,$,$,(#70),#84);`,
    ]);
    const v = verifyMergeResult({ base: parseStep(base), ours: parseStep(base), theirs: parseStep(theirs), mergedStep: buggy, conflicts: [] });
    expect(v.some((x) => x.code === 'missing-relation-change' && x.detail.includes('classifications'))).toBe(true);
  });

  it('catches B3: changing IfcRelNests wipes IfcRelContainedInSpatialStructure', () => {
    const base = model([
      ...INFRA2,
      `#70= IFCELEMENTASSEMBLY('${guid('H1')}',$,'H1',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`,
      `#71= IFCELEMENTASSEMBLY('${guid('H2')}',$,'H2',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`,
      `#72= IFCWALL('${guid('TM')}',$,'T',$,$,#50,$,$,$);`,
      `#73= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#71,#72),#41);`,
      `#74= IFCRELNESTS('${guid('N1')}',$,$,$,#70,(#72));`,
    ]);
    const theirs = base.replace('#70,(#72)', '#71,(#72)');
    const buggy = theirs.replace('(#70,#71,#72)', '(#70,#71)');
    const v = verifyMergeResult({ base: parseStep(base), ours: parseStep(base), theirs: parseStep(theirs), mergedStep: buggy, conflicts: [] });
    expect(v.some((x) => x.code === 'missing-relation-change' && x.detail.includes('containedIn'))).toBe(true);
  });

  it('catches B4: ours adds unindexed relation while theirs deletes wall W — both vanish silently', () => {
    const base = model([...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`]);
    const ours = model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      "#80= IFCDOCUMENTINFORMATION('D1','Spec',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);", `#81= IFCRELASSOCIATESDOCUMENT('${guid('RD')}',$,$,$,(#70),#80);`,
    ]);
    const theirs = model(INFRA1);
    const v = verifyMergeResult({ base: parseStep(base), ours: parseStep(ours), theirs: parseStep(theirs), mergedStep: theirs, conflicts: [] });
    expect(v.some((x) => x.code === 'missing-relation-change' && x.entityKey === 'IFCRELASSOCIATESDOCUMENT')).toBe(true);
  });

  it('catches B5: IFC2X3 trailing attribute (Slot9 CapacityByWeight) silently dropped', () => {
    const mk = (cap: string) => model([
      ...INFRA1, `#70= IFCTRANSPORTELEMENT('${guid('TRNS')}',$,'Lift',$,$,#50,$,$,.ELEVATOR.,${cap},10.);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
    ], 'IFC2X3');
    const base = mk('1000.');
    const theirs = mk('1500.');
    const v = verifyMergeResult({ base: parseStep(base), ours: parseStep(base), theirs: parseStep(theirs), mergedStep: base, conflicts: [] });
    expect(v.some((x) => x.code === 'missing-attribute-change' && x.entityKey === guid('TRNS'))).toBe(true);
  });

  it('catches B6, B7, B8, B9, and Greptile r5056088819 / r5056088822 / r5056088826', () => {
    // B6: duplicate same-named set silently edited without conflict
    const b6Base = model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      "#80= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('1'),$);", `#81= IFCPROPERTYSET('${guid('P1')}',$,'Dup',$,(#80));`,
      "#82= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('2'),$);", `#83= IFCPROPERTYSET('${guid('P2')}',$,'Dup',$,(#82));`,
      `#84= IFCRELDEFINESBYPROPERTIES('${guid('R1')}',$,$,$,(#70),#81);`, `#85= IFCRELDEFINESBYPROPERTIES('${guid('R2')}',$,$,$,(#70),#83);`,
    ]);
    const b6Theirs = b6Base.replace("IFCLABEL('2')", "IFCLABEL('3')");
    expect(verifyMergeResult({ base: parseStep(b6Base), ours: parseStep(b6Base), theirs: parseStep(b6Theirs), mergedStep: b6Base, conflicts: [] }).length).toBeGreaterThan(0);

    // B7: classification on a property set dropped
    const b7Base = model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      "#80= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('1'),$);", `#81= IFCPROPERTYSET('${guid('P1')}',$,'PS',$,(#80));`,
      `#82= IFCRELDEFINESBYPROPERTIES('${guid('R1')}',$,$,$,(#70),#81);`,
    ]);
    const b7Theirs = model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      "#80= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('1'),$);", `#81= IFCPROPERTYSET('${guid('P1')}',$,'PS',$,(#80));`,
      `#82= IFCRELDEFINESBYPROPERTIES('${guid('R1')}',$,$,$,(#70),#81);`,
      "#83= IFCCLASSIFICATIONREFERENCE($,'P1','PClass',$,$,$);", `#84= IFCRELASSOCIATESCLASSIFICATION('${guid('CP')}',$,$,$,(#81),#83);`,
    ]);
    expect(verifyMergeResult({ base: parseStep(b7Base), ours: parseStep(b7Base), theirs: parseStep(b7Theirs), mergedStep: b7Base, conflicts: [] }).some((x) => x.code === 'missing-relation-change')).toBe(true);

    // B8: second material association dropped
    const b8Base = model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      "#80= IFCMATERIAL('Concrete',$,$);", `#81= IFCRELASSOCIATESMATERIAL('${guid('M1')}',$,$,$,(#70),#80);`,
      "#82= IFCMATERIAL('Plaster',$,$);", `#83= IFCRELASSOCIATESMATERIAL('${guid('M2')}',$,$,$,(#70),#82);`,
    ]);
    const b8Theirs = b8Base.replace("'Plaster'", "'Gypsum'");
    const b8Buggy = model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      "#82= IFCMATERIAL('Gypsum',$,$);", `#83= IFCRELASSOCIATESMATERIAL('${guid('M2')}',$,$,$,(#70),#82);`,
    ]);
    expect(verifyMergeResult({ base: parseStep(b8Base), ours: parseStep(b8Base), theirs: parseStep(b8Theirs), mergedStep: b8Buggy, conflicts: [] }).some((x) => x.code === 'missing-relation-change')).toBe(true);

    // B9: class retype drops ours attribute
    const b9Base = model([...INFRA1, `#70= IFCDOOR('${guid('D1')}',$,'D',$,$,#50,$,$,2.1,$,.DOOR.,.SINGLE_SWING_LEFT.,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`]);
    const b9Ours = model([...INFRA1, `#70= IFCDOOR('${guid('D1')}',$,'D',$,$,#50,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`]);
    const b9Theirs = model([...INFRA1, `#70= IFCBUILDINGELEMENTPROXY('${guid('D1')}',$,'D',$,$,#50,$,$,.ELEMENT.);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`]);
    // Buggy unfixed: retyped to proxy, silently dropping ours OverallWidth (and if we check Type vs Attr, verifier catches dangling ref / missing attr)
    expect(verifyMergeResult({ base: parseStep(b9Base), ours: parseStep(b9Ours), theirs: parseStep(b9Theirs), mergedStep: b9Theirs, conflicts: [] }).length).toBeGreaterThan(0);

    // Greptile r5056088819: introduced dangling ref
    const gDangling = model([...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#999,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`]);
    expect(verifyMergeResult({ base: parseStep(b7Base), ours: parseStep(b7Base), theirs: parseStep(b7Base), mergedStep: gDangling, conflicts: [] }).some((x) => x.code === 'dangling-ref')).toBe(true);

    // Greptile r5056088822: colon-containing set/prop collision drops property
    const gColonBase = model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      "#80= IFCPROPERTYSINGLEVALUE('C',$,IFCLABEL('1'),$);", `#81= IFCPROPERTYSET('${guid('PA')}',$,'A:B',$,(#80));`,
      "#82= IFCPROPERTYSINGLEVALUE('B:C',$,IFCLABEL('2'),$);", `#83= IFCPROPERTYSET('${guid('PB')}',$,'A',$,(#82));`,
      `#84= IFCRELDEFINESBYPROPERTIES('${guid('R1')}',$,$,$,(#70),#81);`, `#85= IFCRELDEFINESBYPROPERTIES('${guid('R2')}',$,$,$,(#70),#83);`,
    ]);
    const gColonTheirs = gColonBase.replace("IFCLABEL('1')", "IFCLABEL('9')");
    expect(verifyMergeResult({ base: parseStep(gColonBase), ours: parseStep(gColonBase), theirs: parseStep(gColonTheirs), mergedStep: gColonBase, conflicts: [] }).some((x) => x.code === 'missing-set-change')).toBe(true);

    // Greptile r5056088826: deleted set hides theirs Description edit
    const gDelBase = model([
      ...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      "#80= IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('1HR'),$);", `#81= IFCPROPERTYSET('${guid('P1')}',$,'PS',$,(#80));`,
      `#82= IFCRELDEFINESBYPROPERTIES('${guid('R1')}',$,$,$,(#70),#81);`,
    ]);
    const gDelOurs = model([...INFRA1, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`]);
    const gDelTheirs = gDelBase.replace("'PS',$", "'PS','EditedDesc'");
    expect(verifyMergeResult({ base: parseStep(gDelBase), ours: parseStep(gDelOurs), theirs: parseStep(gDelTheirs), mergedStep: gDelOurs, conflicts: [] }).some((x) => x.code === 'missing-set-change')).toBe(true);
  });
});

describe('randomized 3-way edit generation fuzzing against verifyMergeResult', () => {
  interface WallState {
    readonly guid: string;
    name: string;
    desc: string;
    storey: 1 | 2;
    fire?: string;
    deleted?: boolean;
  }

  function renderWalls(walls: readonly WallState[], nestedOrder: readonly string[]): string {
    const lines: string[] = [...INFRA2];
    let nextId = 70;
    const s1Ids: number[] = [];
    const s2Ids: number[] = [];
    const idByGuid = new Map<string, number>();

    const asmId = nextId++;
    lines.push(`#${asmId}= IFCELEMENTASSEMBLY('${guid('ASMF')}',$,'Frame',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`);
    s1Ids.push(asmId);

    for (const w of walls) {
      if (w.deleted) continue;
      const wid = nextId++;
      idByGuid.set(w.guid, wid);
      lines.push(`#${wid}= IFCWALL('${w.guid}',$,'${w.name}','${w.desc}',$,#50,$,$,$);`);
      (w.storey === 1 ? s1Ids : s2Ids).push(wid);
      if (w.fire !== undefined) {
        const pid = nextId++;
        const psid = nextId++;
        const rid = nextId++;
        lines.push(`#${pid}= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('${w.fire}'),$);`);
        lines.push(`#${psid}= IFCPROPERTYSET('${guid('PS' + w.guid.slice(0, 4))}',$,'Pset_WallCommon',$,(#${pid}));`);
        lines.push(`#${rid}= IFCRELDEFINESBYPROPERTIES('${guid('RD' + w.guid.slice(0, 4))}',$,$,$,(#${wid}),#${psid});`);
      }
    }
    if (s1Ids.length > 0) lines.push(`#${nextId++}= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(${s1Ids.map((i) => `#${i}`).join(',')}),#41);`);
    if (s2Ids.length > 0) lines.push(`#${nextId++}= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON2')}',$,$,$,(${s2Ids.map((i) => `#${i}`).join(',')}),#42);`);
    const survivingNest = nestedOrder.map((g) => idByGuid.get(g)).filter((id): id is number => id !== undefined);
    if (survivingNest.length > 0) {
      lines.push(`#${nextId++}= IFCRELNESTS('${guid('NSTF')}',$,$,$,#${asmId},(${survivingNest.map((i) => `#${i}`).join(',')}));`);
    }
    return model(lines);
  }

  function makeRng(seed: number) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      return s / 0x1_0000_0000;
    };
  }

  it('passes post-merge verification across 30 seeded random 3-way scenarios and catches injected drops', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-git-fuzz-'));
    tempDirs.push(dir);
    let cleanCount = 0;
    let caughtInjectedDrops = 0;

    for (let trial = 1; trial <= 30; trial++) {
      const rng = makeRng(0x5eed0000 + trial);
      const baseWalls: WallState[] = [
        { guid: guid(`W${trial}A`), name: 'Wall A', desc: 'BaseA', storey: 1, fire: '1HR' },
        { guid: guid(`W${trial}B`), name: 'Wall B', desc: 'BaseB', storey: 1, fire: '1HR' },
        { guid: guid(`W${trial}C`), name: 'Wall C', desc: 'BaseC', storey: 2, fire: '2HR' },
      ];
      const baseNest = [baseWalls[0].guid, baseWalls[1].guid];
      const clone = (ws: readonly WallState[]) => ws.map((w) => ({ ...w }));
      const oursWalls = clone(baseWalls);
      const theirsWalls = clone(baseWalls);
      let oursNest = [...baseNest];
      let theirsNest = [...baseNest];

      const mutate = (ws: WallState[], nest: string[], side: 'O' | 'T') => {
        const roll = rng();
        if (roll < 0.25) ws[0].name = `Wall A ${side}${trial}`;
        else if (roll < 0.5) ws[1].desc = `Desc ${side}${trial}`;
        else if (roll < 0.7) ws[2].storey = ws[2].storey === 1 ? 2 : 1;
        else if (roll < 0.85) ws[1].fire = `${side}3HR`;
        else ws.push({ guid: guid(`N${side}${trial}`), name: `New ${side}`, desc: 'Added', storey: side === 'O' ? 1 : 2, fire: '1HR' });
        if (rng() < 0.25) nest.reverse();
        if (rng() < 0.15) ws[2].deleted = true;
      };
      mutate(oursWalls, oursNest, 'O');
      mutate(theirsWalls, theirsNest, 'T');

      const [baseTxt, oursTxt, theirsTxt] = [
        renderWalls(baseWalls, baseNest),
        renderWalls(oursWalls, oursNest),
        renderWalls(theirsWalls, theirsNest),
      ];
      const [bp, op, tp] = ['b.ifc', 'o.ifc', 't.ifc'].map((f) => join(dir, `${trial}-${f}`));
      await Promise.all([writeFile(bp, baseTxt, 'utf-8'), writeFile(op, oursTxt, 'utf-8'), writeFile(tp, theirsTxt, 'utf-8')]);

      const res = await runGitMerge({ basePath: bp, oursPath: op, theirsPath: tp, geometry: false });
      expect(res.verificationFailed, `trial ${trial} conflicts=${JSON.stringify(res.conflicts)}`).toBeFalsy();

      if (res.exitCode === 0) {
        cleanCount += 1;
        // Inject a deliberate silent drop (replace mergedStep with untouched oursTxt when theirs actually changed something)
        if (theirsTxt !== baseTxt && res.mergedStep !== oursTxt) {
          const v = verifyMergeResult({
            base: parseStep(baseTxt),
            ours: parseStep(oursTxt),
            theirs: parseStep(theirsTxt),
            mergedStep: oursTxt,
            conflicts: [],
          });
          if (v.length > 0) caughtInjectedDrops += 1;
        }
      }
    }

    expect(cleanCount).toBeGreaterThan(10);
    expect(caughtInjectedDrops).toBe(cleanCount);
  }, 60_000);
});
