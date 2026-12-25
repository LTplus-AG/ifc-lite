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

  it('closes H3 & H4 verifier gaps: added elements, convergent edits, unindexed rels, styles/layers/georef/mat-props, trimmed curves, predefined sets, duplicates, exact hints, and resolved conflicts', () => {
    const W = `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`;
    const C1 = `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`;
    const base = model([...INFRA2, W, C1]);
    const pset = (id: number, nm: string, props: Array<[string, string]>, rel: string, t = 'P1') => [
      ...props.map(([n, v], i) => `#${id + i}= IFCPROPERTYSINGLEVALUE('${n}',$,IFCLABEL('${v}'),$);`),
      `#${id + 8}= IFCPROPERTYSET('${guid(t)}',$,'${nm}',$,(${props.map((_, i) => `#${id + i}`).join(',')}));`,
      `#${id + 9}= IFCRELDEFINESBYPROPERTIES('${guid('R' + t)}',$,$,$,(${rel}),#${id + 8});`,
    ];

    // H3 #1a/1b/1c: added-by-one-side wall loses pset/material or has corrupted name
    const addedBase = [`#80= IFCWALL('${guid('NEWW')}',$,'W',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#80),#41);`];
    const addedFull = [...addedBase, ...pset(90, 'Pset_X', [['Fire', '1']], '#80'), "#110= IFCMATERIAL('Concrete',$,$);", `#111= IFCRELASSOCIATESMATERIAL('${guid('RM')}',$,$,$,(#80),#110);`];
    expect(verifyMergeResult({ base: parseStep(base), ours: parseStep(base), theirs: parseStep(model([...INFRA2, W, ...addedFull])), mergedStep: model([...INFRA2, W, ...addedBase]), conflicts: [] }).length).toBeGreaterThan(0);
    expect(verifyMergeResult({ base: parseStep(base), ours: parseStep(base), theirs: parseStep(model([...INFRA2, W, ...addedBase])), mergedStep: model([...INFRA2, W, `#80= IFCWALL('${guid('NEWW')}',$,'WRONG',$,$,#50,$,$,$);`, addedBase[1]]), conflicts: [] }).length).toBeGreaterThan(0);
    const renW = `#70= IFCWALL('${guid('WALA')}',$,'Ren',$,$,#50,$,$,$);`;
    expect(verifyMergeResult({ base: parseStep(base), ours: parseStep(model([...INFRA2, W, ...addedFull])), theirs: parseStep(model([...INFRA2, renW, C1])), mergedStep: model([...INFRA2, renW, ...addedBase]), conflicts: [] }).length).toBeGreaterThan(0);

    // H3 #2: convergent edit on both sides lost
    const ren = model([...INFRA2, `#70= IFCWALL('${guid('WALA')}',$,'New',$,$,#50,$,$,$);`, C1]);
    expect(verifyMergeResult({ base: parseStep(base), ours: parseStep(ren), theirs: parseStep(ren), mergedStep: base, conflicts: [] }).some((v) => v.detail.includes('convergent'))).toBe(true);

    // H3 #3a/3b: concurrent unindexed rels unreported; unchanged unindexed rel dropped
    const doc = (id: number, t: string) => [`#${id}= IFCDOCUMENTINFORMATION('${t}','S',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);`, `#${id + 1}= IFCRELASSOCIATESDOCUMENT('${guid(t)}',$,$,$,(#70),#${id});`];
    expect(verifyMergeResult({ base: parseStep(base), ours: parseStep(model([...INFRA2, W, C1, ...doc(80, 'DO')])), theirs: parseStep(model([...INFRA2, W, C1, ...doc(90, 'DT')])), mergedStep: model([...INFRA2, W, C1, ...doc(80, 'DO')]), conflicts: [] }).length).toBeGreaterThan(0);
    expect(verifyMergeResult({ base: parseStep(model([...INFRA2, W, C1, ...doc(80, 'DO')])), ours: parseStep(model([...INFRA2, W, C1, ...doc(80, 'DO')])), theirs: parseStep(model([...INFRA2, renW, C1, ...doc(80, 'DO')])), mergedStep: model([...INFRA2, renW, C1]), conflicts: [] }).length).toBeGreaterThan(0);

    // H3 #4a/4b/4c/4d/4e: style colour, style removal, layer rename, map conversion, material properties
    const geo = ['#60= IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));', '#61= IFCTRIANGULATEDFACESET(#60,$,$,((1,2,3)),$);', "#62= IFCSHAPEREPRESENTATION(#20,'Body','Tessellation',(#61));", '#63= IFCPRODUCTDEFINITIONSHAPE($,$,(#62));'];
    const sty = (c: string) => [`#64= IFCCOLOURRGB($,${c},0.,0.);`, '#65= IFCSURFACESTYLERENDERING(#64,0.,$,$,$,$,$,$,.FLAT.);', "#66= IFCSURFACESTYLE('S',.BOTH.,(#65));", '#67= IFCSTYLEDITEM(#61,(#66),$);'];
    const wg = `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,#63,$,$);`;
    const g = (c: string | null) => model([...INFRA2, ...geo, ...(c ? sty(c) : []), wg, C1]);
    expect(verifyMergeResult({ base: parseStep(g('1.')), ours: parseStep(g('1.')), theirs: parseStep(g('0.5')), mergedStep: g('1.'), conflicts: [] }).length).toBeGreaterThan(0);
    expect(verifyMergeResult({ base: parseStep(g('1.')), ours: parseStep(g('1.')), theirs: parseStep(g('1.')), mergedStep: g(null), conflicts: [] }).length).toBeGreaterThan(0);
    const lay = (n: string) => model([...INFRA2, ...geo, `#68= IFCPRESENTATIONLAYERASSIGNMENT('${n}',$,(#62),$);`, wg, C1]);
    expect(verifyMergeResult({ base: parseStep(lay('A')), ours: parseStep(lay('A')), theirs: parseStep(lay('B')), mergedStep: lay('A'), conflicts: [] }).length).toBeGreaterThan(0);
    const mc = (e: string) => model([...INFRA2, "#24= IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);", `#25= IFCMAPCONVERSION(#20,#24,${e},0.,0.,1.,0.,1.);`, W, C1]);
    expect(verifyMergeResult({ base: parseStep(mc('100.')), ours: parseStep(mc('100.')), theirs: parseStep(mc('900.')), mergedStep: mc('100.'), conflicts: [] }).length).toBeGreaterThan(0);
    const mp = (v: string) => model([...INFRA2, W, C1, "#110= IFCMATERIAL('Concrete',$,$);", `#111= IFCRELASSOCIATESMATERIAL('${guid('RM')}',$,$,$,(#70),#110);`, `#112= IFCPROPERTYSINGLEVALUE('Density',$,IFCREAL(${v}),$);`, "#113= IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#112),#110);"]);
    expect(verifyMergeResult({ base: parseStep(mp('1.')), ours: parseStep(mp('1.')), theirs: parseStep(mp('2.')), mergedStep: mp('1.'), conflicts: [] }).length).toBeGreaterThan(0);

    // H3 #5a: mixed ref+scalar slot (IfcTrimmedCurve trim parameter)
    const trim = (v: string) => model([...INFRA2, '#100= IFCCIRCLE(#101,1.);', '#101= IFCAXIS2PLACEMENT2D(#102,$);', '#102= IFCCARTESIANPOINT((0.,0.));', '#103= IFCCARTESIANPOINT((1.,0.));', `#104= IFCTRIMMEDCURVE(#100,(#103,IFCPARAMETERVALUE(0.)),(#102,IFCPARAMETERVALUE(${v})),.T.,.PARAMETER.);`, "#105= IFCSHAPEREPRESENTATION(#20,'Axis','Curve2D',(#104));", '#106= IFCPRODUCTDEFINITIONSHAPE($,$,(#105));', `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,#106,$,$);`, C1]);
    expect(verifyMergeResult({ base: parseStep(trim('1.57')), ours: parseStep(trim('1.57')), theirs: parseStep(trim('3.14')), mergedStep: trim('1.57'), conflicts: [] }).length).toBeGreaterThan(0);

    // H3 #6: predefined property set (IfcDoorLiningProperties)
    const door = (d: string) => model([...INFRA2, W, C1, `#80= IFCDOORLININGPROPERTIES('${guid('DL')}',$,'Lin',$,${d},$,$,$,$,$,$,$,$,$,$,$,$);`, `#81= IFCDOORTYPE('${guid('DT')}',$,'T',$,$,(#80),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);`]);
    expect(verifyMergeResult({ base: parseStep(door('0.1')), ours: parseStep(door('0.1')), theirs: parseStep(door('0.2')), mergedStep: door('0.1'), conflicts: [] }).length).toBeGreaterThan(0);

    // H3 #7a/7b/7c: wall in two storeys; old+new same-named set; invented element
    const c2 = `#72= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C2')}',$,$,$,(#70),#42);`;
    expect(verifyMergeResult({ base: parseStep(base), ours: parseStep(base), theirs: parseStep(model([...INFRA2, W, c2])), mergedStep: model([...INFRA2, W, C1, c2]), conflicts: [] }).some((v) => v.code === 'invalid-relation')).toBe(true);
    const ps = (v: string) => model([...INFRA2, W, C1, ...pset(80, 'PS', [['A', v]], '#70')]);
    expect(verifyMergeResult({ base: parseStep(ps('1')), ours: parseStep(ps('1')), theirs: parseStep(ps('2')), mergedStep: model([...INFRA2, W, C1, ...pset(80, 'PS', [['A', '1']], '#70'), ...pset(100, 'PS', [['A', '2']], '#70', 'P2')]), conflicts: [] }).length).toBeGreaterThan(0);
    expect(verifyMergeResult({ base: parseStep(base), ours: parseStep(ren), theirs: parseStep(base), mergedStep: model([...INFRA2, `#70= IFCWALL('${guid('WALA')}',$,'New',$,$,#50,$,$,$);`, `#80= IFCWALL('${guid('GHOST')}',$,'Ghost',$,$,#50,$,$,$);`, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#80),#41);`]), conflicts: [] }).some((v) => v.entityKey === guid('GHOST'))).toBe(true);

    // H4 #8a/8b/8c/8d: placement conflict != Name; Width2 != Width; context conflict != wall geometry; resolvedConflicts must match chosen side
    expect(verifyMergeResult({ base: parseStep(base), ours: parseStep(base), theirs: parseStep(ren), mergedStep: base, conflicts: [{ kind: 'concurrent-edit', globalId: guid('WALA'), ifcType: 'IfcWall', componentKey: 'placement' }] }).length).toBeGreaterThan(0);
    const twoW = (w1: string, w2: string) => model([...INFRA2, W, C1, ...pset(80, 'PS', [['Width', w1], ['Width2', w2]], '#70')]);
    expect(verifyMergeResult({ base: parseStep(twoW('1', '1')), ours: parseStep(twoW('1', '2')), theirs: parseStep(twoW('9', '3')), mergedStep: twoW('1', '2'), conflicts: [{ kind: 'concurrent-edit', globalId: guid('WALA'), ifcType: 'IfcWall', componentKey: 'pset:PS:Width2' }] }).length).toBeGreaterThan(0);
    const twoGeo = (rep: string) => model([...INFRA2, `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,${rep},$,$);`, C1, ...geo, '#160= IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(9.,0.,0.),(0.,1.,0.)));', '#161= IFCTRIANGULATEDFACESET(#160,$,$,((1,2,3)),$);', "#162= IFCSHAPEREPRESENTATION(#20,'Body','Tessellation',(#161));", '#163= IFCPRODUCTDEFINITIONSHAPE($,$,(#162));']);
    expect(verifyMergeResult({ base: parseStep(twoGeo('#63')), ours: parseStep(twoGeo('#63')), theirs: parseStep(twoGeo('#163')), mergedStep: twoGeo('#63'), conflicts: [{ kind: 'concurrent-edit', globalId: guid('PROJ'), ifcType: 'IfcProject', componentKey: 'context:ctx:Model|' }] }).length).toBeGreaterThan(0);
    const oWall = model([...INFRA2, `#70= IFCWALL('${guid('WALA')}',$,'O',$,$,#50,$,$,$);`, C1]);
    const tWall = model([...INFRA2, `#70= IFCWALL('${guid('WALA')}',$,'T',$,$,#50,$,$,$);`, C1]);
    expect(verifyMergeResult({ base: parseStep(base), ours: parseStep(oWall), theirs: parseStep(tWall), mergedStep: oWall, conflicts: [], resolve: 'theirs', resolvedConflicts: [{ kind: 'concurrent-edit', globalId: guid('WALA'), ifcType: 'IfcWall', componentKey: 'attr:Name' }] }).length).toBeGreaterThan(0);

    // H3 #9: ours indexed relation Name edit lost
    const rm = (n: string) => model([...INFRA2, W, C1, "#110= IFCMATERIAL('C',$,$);", `#111= IFCRELASSOCIATESMATERIAL('${guid('RM')}',$,'${n}',$,(#70),#110);`]);
    expect(verifyMergeResult({ base: parseStep(rm('A')), ours: parseStep(rm('B')), theirs: parseStep(rm('A')), mergedStep: rm('A'), conflicts: [] }).some((v) => v.code === 'missing-rel-attr-change')).toBe(true);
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
        // Inject single-value / single-record drops one at a time (including on added elements, H5).
        const mutations: string[] = [];
        // 1. Corrupt ONE wall Name (prefer an added wall if present, else Wall A).
        const addedWall = [...oursWalls, ...theirsWalls].find((w) => w.guid.startsWith('N'));
        if (addedWall && res.mergedStep.includes(`'${addedWall.name}'`)) {
          mutations.push(res.mergedStep.replace(`'${addedWall.name}'`, "'CorruptedAddedName'"));
        } else if (res.mergedStep.includes(`'${theirsWalls[0].name}'`)) {
          mutations.push(res.mergedStep.replace(`'${theirsWalls[0].name}'`, "'CorruptedSingleName'"));
        }
        // 2. Drop ONE single FireRating property value (corrupting it to a bogus rating).
        const fireMatch = /IFCPROPERTYSINGLEVALUE\('FireRating',\$,IFCLABEL\('([^']+)'\),\$\);/.exec(res.mergedStep);
        if (fireMatch) {
          mutations.push(res.mergedStep.replace(fireMatch[0], "IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('WRONG_RATING'),$);"));
        }
        // 3. Drop ONE IfcRelDefinesByProperties line (a single pset attachment).
        const relPropLine = res.mergedStep.split('\n').find((l) => l.includes('IFCRELDEFINESBYPROPERTIES('));
        if (relPropLine) {
          mutations.push(res.mergedStep.replace(`${relPropLine}\n`, ''));
        }
        expect(mutations.length).toBeGreaterThan(0);
        const allCaught = mutations.every(
          (mutated) =>
            verifyMergeResult({
              base: parseStep(baseTxt),
              ours: parseStep(oursTxt),
              theirs: parseStep(theirsTxt),
              mergedStep: mutated,
              conflicts: [],
            }).length > 0,
        );
        if (allCaught) caughtInjectedDrops += 1;
      }
    }

    expect(cleanCount).toBeGreaterThan(10);
    expect(caughtInjectedDrops).toBe(cleanCount);
  }, 60_000);

  it('catches multi-type (V1), multi-assembly (V2), retype unchanged-slot corruption (V3), sibling unindexed-rel drops (V4), and unresolved ours drops (V6)', () => {
    const W = `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`;
    const WB = `#75= IFCWALL('${guid('WALB')}',$,'B',$,$,#50,$,$,$);`;
    const C1 = `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#75),#41);`;
    const base = model([...INFRA1, W, WB, C1]);

    // V1: merged gives Wall A two type assignments
    const twoTypesMerged = model([
      ...INFRA1, W, WB, C1,
      `#80= IFCWALLTYPE('${guid('TY1')}',$,'T1',$,$,$,$,$,$,.SOLIDWALL.);`,
      `#81= IFCWALLTYPE('${guid('TY2')}',$,'T2',$,$,$,$,$,$,.SOLIDWALL.);`,
      `#82= IFCRELDEFINESBYTYPE('${guid('RT1')}',$,$,$,(#70),#80);`,
      `#83= IFCRELDEFINESBYTYPE('${guid('RT2')}',$,$,$,(#70),#81);`,
    ]);
    const v1 = verifyMergeResult({ base: parseStep(base), ours: parseStep(base), theirs: parseStep(base), mergedStep: twoTypesMerged, conflicts: [] });
    expect(v1.some((v) => v.code === 'invalid-relation' && v.detail.includes('type assignments'))).toBe(true);

    // V2: merged puts Wall A in two assemblies
    const twoAssembliesMerged = model([
      ...INFRA1, W, WB, C1,
      `#80= IFCELEMENTASSEMBLY('${guid('AS1')}',$,'A1',$,$,#50,$,$,$,.NOTDEFINED.,.USERDEFINED.);`,
      `#81= IFCELEMENTASSEMBLY('${guid('AS2')}',$,'A2',$,$,#50,$,$,$,.NOTDEFINED.,.USERDEFINED.);`,
      `#82= IFCRELAGGREGATES('${guid('RA1')}',$,$,$,#80,(#70));`,
      `#83= IFCRELAGGREGATES('${guid('RA2')}',$,$,$,#81,(#70));`,
    ]);
    const v2 = verifyMergeResult({ base: parseStep(base), ours: parseStep(base), theirs: parseStep(base), mergedStep: twoAssembliesMerged, conflicts: [] });
    expect(v2.some((v) => v.code === 'invalid-relation' && v.detail.includes('aggregating parents'))).toBe(true);

    // V3: retype from IFCWALL to IFCWALLSTANDARDCASE while nobody touched Name, but merged corrupted Name
    const theirsRetyped = model([...INFRA1, `#70= IFCWALLSTANDARDCASE('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`, WB, C1]);
    const corruptRetype = model([...INFRA1, `#70= IFCWALLSTANDARDCASE('${guid('WALA')}',$,'WRONG',$,$,#50,$,$,$);`, WB, C1]);
    const v3 = verifyMergeResult({ base: parseStep(base), ours: parseStep(base), theirs: parseStep(theirsRetyped), mergedStep: corruptRetype, conflicts: [] });
    expect(v3.some((v) => v.code === 'missing-attribute-change' && v.detail.includes('retype corrupted unchanged Name'))).toBe(true);

    // V4: doc conflict on A (D1) must NOT mask a lost doc edit on B (D2)
    const docBase = model([
      ...INFRA1, W, WB, C1,
      "#90= IFCDOCUMENTINFORMATION('D1','S1',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);",
      `#91= IFCRELASSOCIATESDOCUMENT('${guid('DOC1')}',$,$,$,(#70),#90);`,
      "#92= IFCDOCUMENTINFORMATION('D2','S2',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);",
      `#93= IFCRELASSOCIATESDOCUMENT('${guid('DOC2')}',$,$,$,(#75),#92);`,
    ]);
    const docOurs = docBase.replace("'S1'", "'S1O'");
    const docTheirs = docBase.replace("'S1'", "'S1T'").replace("'S2'", "'S2T'");
    const v4 = verifyMergeResult({
      base: parseStep(docBase),
      ours: parseStep(docOurs),
      theirs: parseStep(docTheirs),
      mergedStep: docOurs, // kept ours D1 (covered by conflict) but dropped theirs D2!
      conflicts: [{ kind: 'concurrent-edit', globalId: guid('PROJ'), ifcType: 'IfcProject', componentKey: `rel:IFCRELASSOCIATESDOCUMENT:${guid('DOC1')}` }],
    });
    expect(v4.some((v) => v.code === 'missing-relation-change' && v.detail.includes(guid('WALB')) && v.detail.includes('content count mismatch'))).toBe(true);

    // V6: unresolved conflict on attr:Name must still preserve ours value in mergedStep
    const nameOurs = base.replace("'W'", "'O'");
    const nameTheirs = base.replace("'W'", "'T'");
    const v6 = verifyMergeResult({
      base: parseStep(base),
      ours: parseStep(nameOurs),
      theirs: parseStep(nameTheirs),
      mergedStep: base, // reverted to base 'W' instead of preserving ours 'O'
      conflicts: [{ kind: 'concurrent-edit', globalId: guid('WALA'), ifcType: 'IfcWall', componentKey: 'attr:Name' }],
    });
    expect(v6.some((v) => v.code === 'missing-attribute-change' && v.detail.includes('did not preserve ours value'))).toBe(true);

    // I4 verifier checks (GlobalId-free content multiset):
    // 1. Resurrected deleted connection with a new GlobalId (`x7`) is caught.
    const conBase = model([...INFRA1, W, WB, C1, `#90= IFCRELCONNECTSPATHELEMENTS('${guid('CBASE')}',$,$,$,$,#70,#75,(),(),.ATEND.,.ATSTART.);`]);
    const conTheirsNewGuid = model([...INFRA1, W, WB, C1, `#90= IFCRELCONNECTSPATHELEMENTS('${guid('CTHRS')}',$,$,$,$,#70,#75,(),(),.ATEND.,.ATSTART.);`]);
    const vResurrect = verifyMergeResult({
      base: parseStep(conBase), ours: parseStep(base), theirs: parseStep(conTheirsNewGuid),
      mergedStep: conTheirsNewGuid, conflicts: [],
    });
    expect(vResurrect.some((v) => v.code === 'missing-relation-change' && v.detail.includes('expected 0, got 1'))).toBe(true);

    // 2. Duplicated identical connection under two different GlobalIds (`x1`/`x4`) is caught.
    const dupConMerged = model([
      ...INFRA1, W, WB, C1,
      `#90= IFCRELCONNECTSPATHELEMENTS('${guid('CONO')}',$,$,$,$,#70,#75,(),(),.ATEND.,.ATSTART.);`,
      `#91= IFCRELCONNECTSPATHELEMENTS('${guid('CONT')}',$,$,$,$,#70,#75,(),(),.ATEND.,.ATSTART.);`,
    ]);
    const vDupCon = verifyMergeResult({
      base: parseStep(base),
      ours: parseStep(model([...INFRA1, W, WB, C1, `#90= IFCRELCONNECTSPATHELEMENTS('${guid('CONO')}',$,$,$,$,#70,#75,(),(),.ATEND.,.ATSTART.);`])),
      theirs: parseStep(model([...INFRA1, W, WB, C1, `#90= IFCRELCONNECTSPATHELEMENTS('${guid('CONT')}',$,$,$,$,#70,#75,(),(),.ATEND.,.ATSTART.);`])),
      mergedStep: dupConMerged,
      conflicts: [],
    });
    expect(vDupCon.some((v) => v.code === 'missing-relation-change' && v.detail.includes('expected 1, got 2'))).toBe(true);

    // 3. I5 group-member invariant: --resolve ours must never resurrect a member removed by ours.
    const gDef = `#200= IFCGROUP('${guid('GR1')}',$,'g1',$,$);`;
    const gBase = model([...INFRA1, W, WB, C1, gDef, `#201= IFCRELASSIGNSTOGROUP('${guid('RG1')}',$,$,$,(#70,#75),$,#200);`]);
    const gOurs = model([...INFRA1, W, WB, C1, gDef, `#201= IFCRELASSIGNSTOGROUP('${guid('RG1')}',$,$,$,(#70),$,#200);`]);
    const gTheirs = model([...INFRA1, W, WB, C1, gDef, `#201= IFCRELASSIGNSTOGROUP('${guid('TG1')}',$,$,$,(#70,#75),$,#200);`, `#202= IFCRELASSIGNSTOGROUP('${guid('TG2')}',$,$,$,(#75),$,#200);`]);
    const gBuggyMerged = model([...INFRA1, W, WB, C1, gDef, `#201= IFCRELASSIGNSTOGROUP('${guid('RG1')}',$,$,$,(#70),$,#200);`, `#202= IFCRELASSIGNSTOGROUP('${guid('TG1')}',$,$,$,(#70,#75),$,#200);`]);
    const vResurrectMember = verifyMergeResult({
      base: parseStep(gBase), ours: parseStep(gOurs), theirs: parseStep(gTheirs),
      mergedStep: gBuggyMerged, conflicts: [],
      resolvedConflicts: [{ kind: 'concurrent-edit', globalId: guid('PROJ'), ifcType: 'IfcProject', componentKey: `rel:IFCRELASSIGNSTOGROUP:${guid('RG1')}` }],
      resolve: 'ours',
    });
    expect(vResurrectMember.some((v) => v.code === 'missing-relation-change' && v.detail.includes('resurrected group member') && v.entityKey === guid('WALB'))).toBe(true);
  });
});
