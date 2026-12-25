/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression suite for every silent-loss, orphan, conflict, and safety finding
 * from the cross-family merge audit (A1–A4, B1–B9, C warnings/zip, D named rels).
 */

import { initDiff } from '@ifc-lite/diff';
import { parseStep, type ParsedStep } from '@ifc-lite/export';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { formatGitMergeConflicts, runGitMerge, type GitMergeInput } from './index.js';
import { parseStepRecordSlots, slotRefId, slotRefList } from './step-graph.js';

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
    "FILE_NAME('audit.ifc','2026-01-01',(''),(''),'','','');",
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    ...data,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

const INFRA_TWO_STOREYS = [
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

const INFRA_ONE_STOREY = [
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

async function mergeThree(
  baseText: string,
  oursText: string,
  theirsText: string,
  opts: Partial<GitMergeInput> = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-git-audit-'));
  tempDirs.push(dir);
  const [basePath, oursPath, theirsPath] = ['base.ifc', 'ours.ifc', 'theirs.ifc'].map((f) => join(dir, f));
  await Promise.all([
    writeFile(basePath, baseText, 'utf-8'),
    writeFile(oursPath, oursText, 'utf-8'),
    writeFile(theirsPath, theirsText, 'utf-8'),
  ]);
  return runGitMerge({ basePath, oursPath, theirsPath, displayPath: 'audit.ifc', geometry: false, ...opts });
}

function byGuid(parsed: ParsedStep, g: string) {
  for (const rec of parsed.instances.values()) {
    const slots = parseStepRecordSlots(rec);
    if (slots[0]?.trim() === `'${g}'`) return rec;
  }
  return undefined;
}

function parentOf(parsed: ParsedStep, childId: number, relType: string): number | null {
  const parentSlot = relType === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' ? 5 : 4;
  const childSlot = relType === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' ? 4 : 5;
  for (const rec of parsed.instances.values()) {
    if (rec.type !== relType) continue;
    const slots = parseStepRecordSlots(rec);
    const list = slotRefList(slots[childSlot] ?? '') ?? [];
    if (list.includes(childId)) return slotRefId(slots[parentSlot] ?? '');
  }
  return null;
}

describe('git-merge cross-family audit regressions (A1–A4, B1–B9, C, D)', () => {
  it('A1: --resolve ours keeps unrelated edits on an existing wall when ours deleted its old storey and moved it', async () => {
    const base = model([
      ...INFRA_TWO_STOREYS,
      `#70= IFCWALL('${guid('WALA')}',$,'Old Wall',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON2')}',$,$,$,(#70),#42);`,
    ]);
    // Ours deletes Level 2 and moves Wall A into Level 1.
    const ours = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Old Wall',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
    ]);
    // Theirs only renames Wall A (still in Level 2 in theirs).
    const theirs = model([
      ...INFRA_TWO_STOREYS,
      `#70= IFCWALL('${guid('WALA')}',$,'Renamed Wall',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON2')}',$,$,$,(#70),#42);`,
    ]);

    const res = await mergeThree(base, ours, theirs, { resolve: 'ours' });
    expect(res.exitCode).toBe(0);
    const merged = parseStep(res.mergedStep);
    const wall = byGuid(merged, guid('WALA'))!;
    expect(wall.body).toContain("'Renamed Wall'");
    const s1 = byGuid(merged, guid('STR1'))!;
    expect(parentOf(merged, wall.id, 'IFCRELCONTAINEDINSPATIALSTRUCTURE')).toBe(s1.id);
    expect(byGuid(merged, guid('STR2'))).toBeUndefined();
  });

  it('A2a: transitive hold-back — ours deletes S2, theirs adds assembly A2 in S2 and moves wall W from S1 into A2', async () => {
    const base = model([
      ...INFRA_TWO_STOREYS,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
    ]);
    const ours = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
    ]);
    const theirs = model([
      ...INFRA_TWO_STOREYS,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#80= IFCELEMENTASSEMBLY('${guid('ASM2')}',$,'Assembly 2',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`,
      `#81= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON2')}',$,$,$,(#80),#42);`,
      `#82= IFCRELAGGREGATES('${guid('AGA2')}',$,$,$,#80,(#70));`,
    ]);

    const res = await mergeThree(base, ours, theirs, { resolve: 'ours' });
    expect(res.exitCode).toBe(0);
    const merged = parseStep(res.mergedStep);
    const wall = byGuid(merged, guid('WALA'))!;
    const s1 = byGuid(merged, guid('STR1'))!;
    // Assembly 2 is held back because S2 was deleted; our wall MUST keep its Level 1 storey!
    expect(byGuid(merged, guid('ASM2'))).toBeUndefined();
    expect(parentOf(merged, wall.id, 'IFCRELCONTAINEDINSPATIALSTRUCTURE')).toBe(s1.id);
    expect(res.warnings.some((w) => w.includes(guid('ASM2')))).toBe(true);
  });

  it('A2b: transitive hold-back — ours deletes S2, theirs adds wall W2 in S2 with an opening O2', async () => {
    const base = model(INFRA_TWO_STOREYS);
    const ours = model(INFRA_ONE_STOREY);
    const theirs = model([
      ...INFRA_TWO_STOREYS,
      `#70= IFCWALL('${guid('WAL2')}',$,'Wall 2',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON2')}',$,$,$,(#70),#42);`,
      `#72= IFCOPENINGELEMENT('${guid('OPN2')}',$,'Opening 2',$,$,#50,$,$,$);`,
      `#73= IFCRELVOIDSELEMENT('${guid('VOD2')}',$,$,$,#70,#72);`,
    ]);

    const res = await mergeThree(base, ours, theirs, { resolve: 'ours' });
    expect(res.exitCode).toBe(0);
    const merged = parseStep(res.mergedStep);
    expect(byGuid(merged, guid('WAL2'))).toBeUndefined();
    expect(byGuid(merged, guid('OPN2'))).toBeUndefined();
  });

  it('A2c: transitive hold-back — ours deletes S2, theirs adds W2 in S2 and an IfcRelConnectsPathElements using W2', async () => {
    const base = model([
      ...INFRA_TWO_STOREYS,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
    ]);
    const ours = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
    ]);
    const theirs = model([
      ...INFRA_TWO_STOREYS,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      `#80= IFCWALL('${guid('WAL2')}',$,'Wall 2',$,$,#50,$,$,$);`,
      `#81= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON2')}',$,$,$,(#80),#42);`,
      `#82= IFCRELCONNECTSPATHELEMENTS('${guid('CPTH')}',$,$,$,$,#70,#80,(),(),.ATEND.,.ATSTART.);`,
    ]);

    const res = await mergeThree(base, ours, theirs, { resolve: 'ours' });
    expect(res.exitCode).toBe(0);
    const merged = parseStep(res.mergedStep);
    // W2 must NOT sneak back in as an uncontained orphan via IfcRelConnectsPathElements!
    expect(byGuid(merged, guid('WAL2'))).toBeUndefined();
    expect([...merged.instances.values()].filter((r) => r.type === 'IFCRELCONNECTSPATHELEMENTS')).toHaveLength(0);
  });

  it('A3: concurrent pset Description edit does not suppress theirs deleting a property under --resolve ours', async () => {
    const make = (desc: string, includeFire: boolean) => model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      "#80= IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('45dB'),$);",
      ...(includeFire ? ["#81= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);"] : []),
      `#82= IFCPROPERTYSET('${guid('PS01')}',$,'Pset_WallCommon','${desc}',(${includeFire ? '#80,#81' : '#80'}));`,
      `#83= IFCRELDEFINESBYPROPERTIES('${guid('RDP1')}',$,$,$,(#70),#82);`,
    ]);

    const res = await mergeThree(make('Base desc', true), make('Ours desc', true), make('Theirs desc', false), { resolve: 'ours' });
    expect(res.exitCode).toBe(0);
    const merged = parseStep(res.mergedStep);
    const pset = [...merged.instances.values()].find((r) => r.type === 'IFCPROPERTYSET')!;
    expect(pset.body).toContain("'Ours desc'");
    expect(res.mergedStep).not.toContain("'FireRating'");
    expect(res.mergedStep).toContain("'AcousticRating'");
  });

  it('A4: preserves relation Name/Description when theirs changes single-member material and also edits rel Description', async () => {
    const make = (matName: string, relDesc: string) => model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      `#80= IFCMATERIAL('${matName}',$,$);`,
      `#81= IFCRELASSOCIATESMATERIAL('${guid('RMAT')}',$,'MatRel','${relDesc}',(#70),#80);`,
    ]);

    const base = make('Concrete', 'Base rel');
    const ours = base.replace("'Wall A'", "'Wall A Ours'");
    const theirs = make('Brick', 'Updated rel');
    const res = await mergeThree(base, ours, theirs);
    expect(res.exitCode).toBe(0);
    const merged = parseStep(res.mergedStep);
    const matRel = [...merged.instances.values()].find((r) => r.type === 'IFCRELASSOCIATESMATERIAL')!;
    expect(matRel.body).toContain("'Updated rel'");
    expect(res.mergedStep).toContain("'Brick'");
  });

  it('B1: preserves LIST order of IfcRelNests when theirs reorders or appends nested children', async () => {
    const base = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCELEMENTASSEMBLY('${guid('ASMB')}',$,'Parent',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`,
      `#71= IFCWALL('${guid('CH01')}',$,'Child 1',$,$,#50,$,$,$);`,
      `#72= IFCWALL('${guid('CH02')}',$,'Child 2',$,$,#50,$,$,$);`,
      `#73= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      `#74= IFCRELNESTS('${guid('NEST')}',$,$,$,#70,(#71,#72));`,
    ]);
    // Ours renames Child 1 only.
    const ours = base.replace("'Child 1'", "'Child 1 Renamed'");
    // Theirs reverses order (#72,#71) and inserts Child 3 (`CH00` — lexically BEFORE CH01!) at the END!
    const theirs = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCELEMENTASSEMBLY('${guid('ASMB')}',$,'Parent',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`,
      `#71= IFCWALL('${guid('CH01')}',$,'Child 1',$,$,#50,$,$,$);`,
      `#72= IFCWALL('${guid('CH02')}',$,'Child 2',$,$,#50,$,$,$);`,
      `#75= IFCWALL('${guid('CH00')}',$,'Child 3',$,$,#50,$,$,$);`,
      `#73= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      `#74= IFCRELNESTS('${guid('NEST')}',$,$,$,#70,(#72,#71,#75));`,
    ]);

    const res = await mergeThree(base, ours, theirs);
    expect(res.exitCode).toBe(0);
    const merged = parseStep(res.mergedStep);
    const nest = [...merged.instances.values()].find((r) => r.type === 'IFCRELNESTS')!;
    const childIds = slotRefList(parseStepRecordSlots(nest)[5] ?? '') ?? [];
    const childGuids = childIds.map((id) => parseStepRecordSlots(merged.instances.get(id)!)[0]?.replace(/'/g, ''));
    expect(childGuids).toEqual([guid('CH02'), guid('CH01'), guid('CH00')]);
  });

  it('B2: distinguishes classifications with same code and publisher under different IFCCLASSIFICATION.Name (slot 3)', async () => {
    const base = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      "#80= IFCCLASSIFICATION('CRB','2020',$,'eBKP-H',$,$,$);",
      "#81= IFCCLASSIFICATIONREFERENCE($,'C2','Wall',#80,$,$);",
      `#82= IFCRELASSOCIATESCLASSIFICATION('${guid('CLS1')}',$,$,$,(#70),#81);`,
    ]);
    const ours = base.replace("'Wall A'", "'Wall A Ours'");
    const theirs = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      "#80= IFCCLASSIFICATION('CRB','2020',$,'eBKP-H',$,$,$);",
      "#81= IFCCLASSIFICATIONREFERENCE($,'C2','Wall',#80,$,$);",
      `#82= IFCRELASSOCIATESCLASSIFICATION('${guid('CLS1')}',$,$,$,(#70),#81);`,
      "#83= IFCCLASSIFICATION('CRB','2020',$,'eBKP-T',$,$,$);",
      "#84= IFCCLASSIFICATIONREFERENCE($,'C2','Civil',#83,$,$);",
      `#85= IFCRELASSOCIATESCLASSIFICATION('${guid('CLS2')}',$,$,$,(#70),#84);`,
    ]);

    const res = await mergeThree(base, ours, theirs);
    expect(res.exitCode).toBe(0);
    expect(res.mergedStep).toContain("'eBKP-H'");
    expect(res.mergedStep).toContain("'eBKP-T'");
    const merged = parseStep(res.mergedStep);
    expect([...merged.instances.values()].filter((r) => r.type === 'IFCRELASSOCIATESCLASSIFICATION')).toHaveLength(2);
  });

  it('B3: keeps IfcRelContainedInSpatialStructure and IfcRelNests independent on the same element', async () => {
    const base = model([
      ...INFRA_TWO_STOREYS,
      `#70= IFCELEMENTASSEMBLY('${guid('HST1')}',$,'Host 1',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`,
      `#71= IFCELEMENTASSEMBLY('${guid('HST2')}',$,'Host 2',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`,
      `#72= IFCWALL('${guid('TERM')}',$,'Terminal',$,$,#50,$,$,$);`,
      `#73= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70,#71,#72),#41);`,
      `#74= IFCRELNESTS('${guid('NST1')}',$,$,$,#70,(#72));`,
    ]);
    // Ours moves Terminal to Storey 2 (keeps Host 1 nest).
    const ours = model([
      ...INFRA_TWO_STOREYS,
      `#70= IFCELEMENTASSEMBLY('${guid('HST1')}',$,'Host 1',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`,
      `#71= IFCELEMENTASSEMBLY('${guid('HST2')}',$,'Host 2',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`,
      `#72= IFCWALL('${guid('TERM')}',$,'Terminal',$,$,#50,$,$,$);`,
      `#73= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70,#71),#41);`,
      `#75= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON2')}',$,$,$,(#72),#42);`,
      `#74= IFCRELNESTS('${guid('NST1')}',$,$,$,#70,(#72));`,
    ]);
    // Theirs moves Terminal's nest to Host 2 (keeps Storey 1 containment).
    const theirs = model([
      ...INFRA_TWO_STOREYS,
      `#70= IFCELEMENTASSEMBLY('${guid('HST1')}',$,'Host 1',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`,
      `#71= IFCELEMENTASSEMBLY('${guid('HST2')}',$,'Host 2',$,$,#50,$,$,.ELEMENT.,.NOTDEFINED.);`,
      `#72= IFCWALL('${guid('TERM')}',$,'Terminal',$,$,#50,$,$,$);`,
      `#73= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70,#71,#72),#41);`,
      `#74= IFCRELNESTS('${guid('NST2')}',$,$,$,#71,(#72));`,
    ]);

    const res = await mergeThree(base, ours, theirs);
    expect(res.exitCode).toBe(0);
    const merged = parseStep(res.mergedStep);
    const term = byGuid(merged, guid('TERM'))!;
    const s2 = byGuid(merged, guid('STR2'))!;
    const h2 = byGuid(merged, guid('HST2'))!;
    expect(parentOf(merged, term.id, 'IFCRELCONTAINEDINSPATIALSTRUCTURE')).toBe(s2.id);
    expect(parentOf(merged, term.id, 'IFCRELNESTS')).toBe(h2.id);
  });

  it('B4: reports conflict when ours adds an unindexed relation to wall W while theirs deletes wall W', async () => {
    const base = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
    ]);
    const ours = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      "#80= IFCDOCUMENTINFORMATION('D1','Spec',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);",
      `#81= IFCRELASSOCIATESDOCUMENT('${guid('RDOC')}',$,$,$,(#70),#80);`,
    ]);
    const theirs = model(INFRA_ONE_STOREY);

    const res = await mergeThree(base, ours, theirs);
    expect(res.exitCode).toBe(1);
    expect(res.conflicts.length).toBeGreaterThan(0);
    // Wall A and our document relation must survive when keeping ours on conflict.
    const merged = parseStep(res.mergedStep);
    expect(byGuid(merged, guid('WALA'))).toBeDefined();
    expect([...merged.instances.values()].filter((r) => r.type === 'IFCRELASSOCIATESDOCUMENT')).toHaveLength(1);
  });

  it('B5: applies edits to schema attributes absent from the IFC4 list (e.g. IFC2X3 IfcTransportElement CapacityByWeight)', async () => {
    const make = (cap: string) => model([
      ...INFRA_ONE_STOREY,
      // IFC2X3 IfcTransportElement: OperationType (8), CapacityByWeight (9), CapacityByNumber (10)
      `#70= IFCTRANSPORTELEMENT('${guid('TRNS')}',$,'Lift',$,$,#50,$,$,.ELEVATOR.,${cap},10.);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
    ], 'IFC2X3');

    const base = make('1000.');
    const ours = base.replace("'Lift'", "'Lift Ours'");
    const theirs = make('1500.');
    const res = await mergeThree(base, ours, theirs);
    expect(res.exitCode).toBe(0);
    const merged = parseStep(res.mergedStep);
    const trns = byGuid(merged, guid('TRNS'))!;
    expect(trns.body).toContain('1500.');
  });

  it('B6: refuses or conflicts on duplicate same-named property sets on one element instead of silently overwriting', async () => {
    const base = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      "#80= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('1'),$);",
      `#81= IFCPROPERTYSET('${guid('PS01')}',$,'DupSet',$,(#80));`,
      "#82= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('2'),$);",
      `#83= IFCPROPERTYSET('${guid('PS02')}',$,'DupSet',$,(#82));`,
      `#84= IFCRELDEFINESBYPROPERTIES('${guid('RD01')}',$,$,$,(#70),#81);`,
      `#85= IFCRELDEFINESBYPROPERTIES('${guid('RD02')}',$,$,$,(#70),#83);`,
    ]);
    const ours = base.replace("'Wall A'", "'Wall A Ours'");
    const theirs = base.replace("IFCLABEL('2')", "IFCLABEL('3')");

    // Either rejected as invalid-step (exit 2) or reported as conflict (exit 1) — never silent exit 0 dropping edits!
    let exitCode = 0;
    try {
      const res = await mergeThree(base, ours, theirs);
      exitCode = res.exitCode;
    } catch (err: unknown) {
      exitCode = (err as { exitCode?: number }).exitCode ?? 2;
    }
    expect(exitCode).not.toBe(0);
  });

  it('B7: carries over or reports an IfcRelAssociatesClassification attached to a property set', async () => {
    const base = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      "#80= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);",
      `#81= IFCPROPERTYSET('${guid('PS01')}',$,'Pset_WallCommon',$,(#80));`,
      `#82= IFCRELDEFINESBYPROPERTIES('${guid('RDP1')}',$,$,$,(#70),#81);`,
    ]);
    const ours = base.replace("'Wall A'", "'Wall A Ours'");
    const theirs = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      "#80= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);",
      `#81= IFCPROPERTYSET('${guid('PS01')}',$,'Pset_WallCommon',$,(#80));`,
      `#82= IFCRELDEFINESBYPROPERTIES('${guid('RDP1')}',$,$,$,(#70),#81);`,
      "#83= IFCCLASSIFICATIONREFERENCE($,'P1','PsetClass',$,$,$);",
      `#84= IFCRELASSOCIATESCLASSIFICATION('${guid('CLSP')}',$,$,$,(#81),#83);`,
    ]);

    const res = await mergeThree(base, ours, theirs);
    // Must either carry over the classification on the pset OR report a conflict — never silently drop!
    if (res.exitCode === 0) {
      expect(res.mergedStep).toContain("'PsetClass'");
    } else {
      expect(res.conflicts.length).toBeGreaterThan(0);
    }
  });

  it('B8: does not silently drop a second material association when an element has two IfcRelAssociatesMaterial records', async () => {
    const base = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      "#80= IFCMATERIAL('Concrete',$,$);",
      `#81= IFCRELASSOCIATESMATERIAL('${guid('RM01')}',$,$,$,(#70),#80);`,
      "#82= IFCMATERIAL('Plaster',$,$);",
      `#83= IFCRELASSOCIATESMATERIAL('${guid('RM02')}',$,$,$,(#70),#82);`,
    ]);
    const ours = base.replace("'Wall A'", "'Wall A Ours'");
    const theirs = base.replace("'Plaster'", "'Gypsum'");

    let res: Awaited<ReturnType<typeof mergeThree>> | undefined;
    let thrownExit: number | undefined;
    try {
      res = await mergeThree(base, ours, theirs);
    } catch (err: unknown) {
      thrownExit = (err as { exitCode?: number }).exitCode;
    }
    if (thrownExit !== undefined) {
      expect(thrownExit).toBe(2);
    } else if (res!.exitCode === 0) {
      const merged = parseStep(res!.mergedStep);
      expect([...merged.instances.values()].filter((r) => r.type === 'IFCRELASSOCIATESMATERIAL')).toHaveLength(2);
      expect(res!.mergedStep).toContain("'Concrete'");
      expect(res!.mergedStep).toContain("'Gypsum'");
    } else {
      expect(res!.conflicts.length).toBeGreaterThan(0);
    }
  });

  it('B9: reports conflict instead of dropping ours door OverallWidth when theirs retypes door to IfcBuildingElementProxy', async () => {
    const base = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCDOOR('${guid('DOR1')}',$,'Door 1',$,$,#50,$,$,2.1,$,.DOOR.,.SINGLE_SWING_LEFT.,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
    ]);
    // Ours fills OverallWidth = 0.9.
    const ours = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCDOOR('${guid('DOR1')}',$,'Door 1',$,$,#50,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
    ]);
    // Theirs retypes Door 1 to IfcBuildingElementProxy (which has no OverallWidth slot!).
    const theirs = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCBUILDINGELEMENTPROXY('${guid('DOR1')}',$,'Door 1',$,$,#50,$,$,.ELEMENT.);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
    ]);

    const res = await mergeThree(base, ours, theirs);
    expect(res.exitCode).toBe(1);
    expect(res.conflicts.length).toBeGreaterThan(0);
  });

  it('C: refuses zipped .ifczip inputs in git-merge instead of overwriting archive with plain STEP', async () => {
    const { deflateRawSync } = await import('node:zlib');
    const makeZip = (entries: Array<{ name: string; data: Buffer }>): Buffer => {
      const locals: Buffer[] = [];
      const centrals: Buffer[] = [];
      let offset = 0;
      for (const e of entries) {
        const nameBuf = Buffer.from(e.name, 'utf-8');
        const comp = deflateRawSync(e.data);
        const lh = Buffer.alloc(30 + nameBuf.length);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(8, 8);
        lh.writeUInt32LE(comp.length, 18);
        lh.writeUInt32LE(e.data.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        nameBuf.copy(lh, 30);
        const cd = Buffer.alloc(46 + nameBuf.length);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(8, 10);
        cd.writeUInt32LE(comp.length, 20);
        cd.writeUInt32LE(e.data.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt32LE(offset, 42);
        nameBuf.copy(cd, 46);
        locals.push(lh, comp);
        centrals.push(cd);
        offset += lh.length + comp.length;
      }
      const cdBuf = Buffer.concat(centrals);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(entries.length, 8);
      eocd.writeUInt16LE(entries.length, 10);
      eocd.writeUInt32LE(cdBuf.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...locals, cdBuf, eocd]);
    };
    const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-git-zip-'));
    tempDirs.push(dir);
    const plain = model(INFRA_ONE_STOREY);
    const plainPath = join(dir, 'plain.ifc');
    const zipPath = join(dir, 'model.ifczip');
    await writeFile(plainPath, plain, 'utf-8');
    await writeFile(zipPath, makeZip([
      { name: 'model.ifc', data: Buffer.from(plain, 'utf-8') },
      { name: 'texture.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
    ]));
    await expect(
      runGitMerge({ basePath: plainPath, oursPath: zipPath, theirsPath: plainPath, geometry: false }),
    ).rejects.toThrow(/ifczip|zip/i);
  });

  it('D: does not emit a false conflict when theirs adds a brand-new named relationship', async () => {
    const base = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
    ]);
    const ours = base.replace("'Wall A'", "'Wall A Ours'");
    const theirs = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CON1')}',$,$,$,(#70),#41);`,
      "#80= IFCMATERIAL('Steel',$,$);",
      `#81= IFCRELASSOCIATESMATERIAL('${guid('RMAT')}',$,'StructuralMaterial','Added by exporter',(#70),#80);`,
    ]);

    const res = await mergeThree(base, ours, theirs);
    expect(res.exitCode).toBe(0);
    expect(res.conflicts).toHaveLength(0);
    const merged = parseStep(res.mergedStep);
    const matRel = [...merged.instances.values()].find((r) => r.type === 'IFCRELASSOCIATESMATERIAL')!;
    expect(matRel.body).toContain("'StructuralMaterial'");
    expect(matRel.body).toContain("'Added by exporter'");
  });

  it('C-warnings: formatGitMergeConflicts includes sanitized warnings and omits --resolve advice when verificationFailed', () => {
    const formatted = formatGitMergeConflicts({
      status: 'conflict',
      exitCode: 1,
      path: 'bad\x1b[31m\npath.ifc',
      mergedStep: '',
      encoding: 'utf-8',
      entityCount: 0,
      stats: { touched: 1, autoMerged: 0, conflicting: 1 },
      conflicts: [{ kind: 'concurrent-edit', globalId: guid('WALA'), ifcType: 'IfcWall', componentKey: 'attr:Name' }],
      contentAlignments: [],
      warnings: ['deleted \x1b[31mWALL\x07 as in theirs.'],
    });
    expect(formatted).not.toContain('\x1b');
    expect(formatted).not.toContain('\x07');
    expect(formatted).toContain('Warning:');
    expect(formatted).toContain('deleted');
    expect(formatted).toContain('--resolve ours');

    const failedFormatted = formatGitMergeConflicts({
      status: 'conflict',
      exitCode: 1,
      path: 'model.ifc',
      mergedStep: '',
      encoding: 'utf-8',
      entityCount: 0,
      stats: { touched: 1, autoMerged: 0, conflicting: 1 },
      conflicts: [{ kind: 'concurrent-edit', globalId: guid('WALA'), ifcType: 'IfcWall', componentKey: 'verification:missing-attribute-change' }],
      contentAlignments: [],
      warnings: [],
      verificationFailed: true,
    });
    expect(failedFormatted).toContain('NOT written');
    expect(failedFormatted).not.toContain('--resolve ours');
  });

  it('H1: reports conflict when a single property set contains duplicate property names (new wall, added set, and edited first duplicate)', async () => {
    const W = `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`;
    const C1 = `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`;
    const base = model([...INFRA_ONE_STOREY, W, C1]);
    const ours = model([...INFRA_ONE_STOREY, `#70= IFCWALL('${guid('WALA')}',$,'N',$,$,#50,$,$,$);`, C1]);

    // A3: newly added wall with duplicate property name 'A' in one set
    const theirsA3 = model([
      ...INFRA_ONE_STOREY, W, `#80= IFCWALL('${guid('NEWW')}',$,'NW',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#80),#41);`,
      "#90= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('v1'),$);",
      "#94= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('v2'),$);",
      `#91= IFCPROPERTYSET('${guid('P1')}',$,'S',$,(#90,#94));`,
      `#92= IFCRELDEFINESBYPROPERTIES('${guid('RP1')}',$,$,$,(#80),#91);`,
    ]);
    const resA3 = await mergeThree(base, ours, theirsA3);
    expect(resA3.exitCode).toBe(1);
    expect(resA3.verificationFailed).toBeFalsy();
    expect(resA3.conflicts.some((c) => c.globalId === guid('NEWW') && c.componentKey?.includes('__dup_member__'))).toBe(true);

    // A4: existing wall where theirs adds a set with duplicate property name 'A'
    const theirsA4 = model([
      ...INFRA_ONE_STOREY, W, C1,
      "#90= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('v1'),$);",
      "#94= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('v2'),$);",
      `#91= IFCPROPERTYSET('${guid('P1')}',$,'S',$,(#90,#94));`,
      `#92= IFCRELDEFINESBYPROPERTIES('${guid('RP1')}',$,$,$,(#70),#91);`,
    ]);
    const resA4 = await mergeThree(base, ours, theirsA4);
    expect(resA4.exitCode).toBe(1);
    expect(resA4.verificationFailed).toBeFalsy();
    expect(resA4.conflicts.some((c) => c.globalId === guid('WALA') && c.componentKey?.includes('__dup_member__'))).toBe(true);

    // A6: existing set with duplicate 'A'='1' and 'A'='2', theirs edits the FIRST 'A' to '99'
    const baseA6 = model([
      ...INFRA_ONE_STOREY, W, C1,
      "#90= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('1'),$);",
      "#94= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('2'),$);",
      `#91= IFCPROPERTYSET('${guid('P1')}',$,'S',$,(#90,#94));`,
      `#92= IFCRELDEFINESBYPROPERTIES('${guid('RP1')}',$,$,$,(#70),#91);`,
    ]);
    const resA6 = await mergeThree(
      baseA6,
      baseA6.replace("'W'", "'N'"),
      baseA6.replace("IFCLABEL('1')", "IFCLABEL('99')"),
    );
    expect(resA6.exitCode).toBe(1);
    expect(resA6.verificationFailed).toBeFalsy();
    expect(resA6.conflicts.some((c) => c.globalId === guid('WALA') && c.componentKey?.includes('__dup_member__'))).toBe(true);
  });

  it('H2: completes cleanly when ours or theirs re-GUIDs a content-matched element (including --resolve ours)', async () => {
    const base = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Alpha',$,$,#50,$,$,$);`,
      `#80= IFCWALL('${guid('WALB')}',$,'Beta',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#80),#41);`,
    ]);
    // G1: ours re-GUIDs Wall A, theirs renames Wall B
    const resG1 = await mergeThree(base, base.replace(guid('WALA'), guid('WALX')), base.replace("'Beta'", "'Beta2'"));
    expect(resG1.exitCode).toBe(0);
    expect(resG1.verificationFailed).toBeFalsy();
    expect(resG1.mergedStep).toContain(guid('WALX'));
    expect(resG1.mergedStep).toContain("'Beta2'");

    // G2: theirs re-GUIDs Wall A, ours renames Wall B
    const resG2 = await mergeThree(base, base.replace("'Beta'", "'Beta2'"), base.replace(guid('WALA'), guid('WALX')));
    expect(resG2.exitCode).toBe(0);
    expect(resG2.verificationFailed).toBeFalsy();
    expect(resG2.mergedStep).toContain(guid('WALA'));
    expect(resG2.mergedStep).toContain("'Beta2'");

    // O1: ours re-GUIDs Wall A and theirs edits Wall A's Name (both default and --resolve ours)
    const baseSingle = model([
      ...INFRA_ONE_STOREY,
      `#70= IFCWALL('${guid('WALA')}',$,'Alpha',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
    ]);
    for (const opts of [{}, { resolve: 'ours' as const }]) {
      const resO1 = await mergeThree(
        baseSingle,
        baseSingle.replace(guid('WALA'), guid('WALX')),
        baseSingle.replace("'Alpha'", "'Alpha2'"),
        opts,
      );
      expect(resO1.exitCode).toBe(0);
      expect(resO1.verificationFailed).toBeFalsy();
      expect(resO1.mergedStep).toContain(guid('WALX'));
      expect(resO1.mergedStep).toContain("'Alpha2'");
    }
  });

  it('should-fix #2 & #4: copies multi-set/multi-material on brand-new wall cleanly and warns on duplicate spatial containers', async () => {
    const W = `#70= IFCWALL('${guid('WALA')}',$,'W',$,$,#50,$,$,$);`;
    const C1 = `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`;
    const base = model([...INFRA_TWO_STOREYS, W, C1]);
    const ours = model([...INFRA_TWO_STOREYS, `#70= IFCWALL('${guid('WALA')}',$,'N',$,$,#50,$,$,$);`, C1]);

    // A1 + A5: brand-new wall with two same-named sets AND two materials merges cleanly
    const theirsMulti = model([
      ...INFRA_TWO_STOREYS, W,
      `#80= IFCWALL('${guid('NEWW')}',$,'NW',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#80),#41);`,
      "#90= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('v1'),$);",
      `#91= IFCPROPERTYSET('${guid('P1')}',$,'Dup',$,(#90));`,
      `#92= IFCRELDEFINESBYPROPERTIES('${guid('RP1')}',$,$,$,(#80),#91);`,
      "#94= IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('v2'),$);",
      `#95= IFCPROPERTYSET('${guid('P2')}',$,'Dup',$,(#94));`,
      `#96= IFCRELDEFINESBYPROPERTIES('${guid('RP2')}',$,$,$,(#80),#95);`,
      "#110= IFCMATERIAL('Ma',$,$);", `#111= IFCRELASSOCIATESMATERIAL('${guid('M1')}',$,$,$,(#80),#110);`,
      "#112= IFCMATERIAL('Mb',$,$);", `#113= IFCRELASSOCIATESMATERIAL('${guid('M2')}',$,$,$,(#80),#112);`,
    ]);
    const resMulti = await mergeThree(base, ours, theirsMulti);
    expect(resMulti.exitCode).toBe(0);
    expect(resMulti.conflicts).toHaveLength(0);
    expect(resMulti.mergedStep).toContain("'v1'");
    expect(resMulti.mergedStep).toContain("'v2'");
    expect(resMulti.mergedStep).toContain("'Ma'");
    expect(resMulti.mergedStep).toContain("'Mb'");

    // X1: theirs puts Wall A into TWO storeys -> emits a clear warning
    const theirsTwoStoreys = model([
      ...INFRA_TWO_STOREYS, W, C1,
      `#72= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C2')}',$,$,$,(#70),#42);`,
    ]);
    const resX1 = await mergeThree(base, ours, theirsTwoStoreys);
    expect(resX1.exitCode).toBe(0);
    expect(resX1.warnings.some((w) => w.includes(guid('WALA')) && w.includes('IFCRELCONTAINEDINSPATIALSTRUCTURE'))).toBe(true);
  });

  it('I1/I2 & GlobalId warning: merges per-record unindexed rels cleanly, resolves R3/g4/g5/c2/c3/A3 without verifier failure, and warns when theirs re-GUIDs', async () => {
    const WA = `#70= IFCWALL('${guid('WALA')}',$,'A',$,$,#50,$,$,$);`;
    const WB = `#75= IFCWALL('${guid('WALB')}',$,'B',$,$,#50,$,$,$);`;
    const WC = `#76= IFCWALL('${guid('WALC')}',$,'C',$,$,#50,$,$,$);`;
    const WD = `#77= IFCWALL('${guid('WALD')}',$,'D',$,$,#50,$,$,$);`;
    const base = model([...INFRA_ONE_STOREY, WA, WB, WC, WD, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#75,#76,#77),#41);`]);

    // R3: ours adds doc on A+B, theirs deletes A -> --resolve theirs keeps doc on B with exit 0
    const oursR3 = model([
      ...INFRA_ONE_STOREY, WA, WB, WC, WD,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#75,#76,#77),#41);`,
      "#90= IFCDOCUMENTINFORMATION('D','S',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);",
      `#91= IFCRELASSOCIATESDOCUMENT('${guid('DOC0')}',$,$,$,(#70,#75),#90);`,
    ]);
    const theirsDelA = model([
      ...INFRA_ONE_STOREY, WB, WC, WD,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#75,#76,#77),#41);`,
    ]);
    const resR3Theirs = await mergeThree(base, oursR3, theirsDelA, { resolve: 'theirs' });
    expect(resR3Theirs.exitCode).toBe(0);
    expect(resR3Theirs.verificationFailed).toBeFalsy();
    expect(resR3Theirs.mergedStep).not.toContain(guid('WALA'));
    expect(resR3Theirs.mergedStep).toContain(guid('DOC0'));

    // w1 & w2: per-record IFCRELASSOCIATESDOCUMENT merges independent additions cleanly and preserves DT on B when DO on A conflicts
    const theirsW1 = model([
      ...INFRA_ONE_STOREY, WB, WC, WD,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#75,#76,#77),#41);`,
      "#92= IFCDOCUMENTINFORMATION('DT','T',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);",
      `#93= IFCRELASSOCIATESDOCUMENT('${guid('DOCT')}',$,$,$,(#75),#92);`,
    ]);
    const oursW1 = model([
      ...INFRA_ONE_STOREY, WA, WB, WC, WD,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#75,#76,#77),#41);`,
      "#90= IFCDOCUMENTINFORMATION('DO','O',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);",
      `#91= IFCRELASSOCIATESDOCUMENT('${guid('DOCO')}',$,$,$,(#70),#90);`,
    ]);
    const resW1Ours = await mergeThree(base, oursW1, theirsW1, { resolve: 'ours' });
    expect(resW1Ours.exitCode).toBe(0);
    expect(resW1Ours.verificationFailed).toBeFalsy();
    expect(resW1Ours.mergedStep).toContain(guid('DOCO'));
    expect(resW1Ours.mergedStep).toContain(guid('DOCT'));
    const resW1Theirs = await mergeThree(base, oursW1, theirsW1, { resolve: 'theirs' });
    expect(resW1Theirs.exitCode).toBe(0);
    expect(resW1Theirs.verificationFailed).toBeFalsy();
    expect(resW1Theirs.mergedStep).not.toContain(guid('DOCO'));
    expect(resW1Theirs.mergedStep).toContain(guid('DOCT'));

    // g1 & g3: per-record IFCRELASSIGNSTOGROUP merges independent groups cleanly and carries over group2 when group1 conflicts
    const baseGroups = model([
      ...INFRA_ONE_STOREY, WA, WB, WC, WD,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#75,#76,#77),#41);`,
      `#80= IFCGROUP('${guid('GR1')}',$,'g1',$,$);`,
      `#81= IFCRELASSIGNSTOGROUP('${guid('RGR1')}',$,$,$,(#70),$,#80);`,
      `#82= IFCGROUP('${guid('GR2')}',$,'g2',$,$);`,
      `#83= IFCRELASSIGNSTOGROUP('${guid('RGR2')}',$,$,$,(#75),$,#82);`,
    ]);
    const oursG3 = baseGroups.replace('(#70),$,#80', '(#70,#77),$,#80');
    const theirsG3 = baseGroups.replace('(#70),$,#80', '(#70,#76),$,#80').replace('(#75),$,#82', '(#75,#76),$,#82');
    const resG3Ours = await mergeThree(baseGroups, oursG3, theirsG3, { resolve: 'ours' });
    expect(resG3Ours.exitCode).toBe(0);
    expect(resG3Ours.verificationFailed).toBeFalsy();
    // Group 1 keeps ours (#70,#77); undisputed Group 2 carries over theirs (#75,#76)!
    const parsedG3 = parseStep(resG3Ours.mergedStep);
    const rgr2 = [...parsedG3.instances.values()].find((r) => r.body.includes(guid('RGR2')))!;
    expect(slotRefList(parseStepRecordSlots(rgr2)[4])).toHaveLength(2);

    // c1 & c3: independent connections merge cleanly; deleted wall A removes CA while keeping CC
    const oursC3 = model([
      ...INFRA_ONE_STOREY, WA, WB, WC, WD,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#75,#76,#77),#41);`,
      `#90= IFCRELCONNECTSPATHELEMENTS('${guid('CONA')}',$,$,$,$,#70,#76,(),(),.ATEND.,.ATSTART.);`,
      `#91= IFCRELCONNECTSPATHELEMENTS('${guid('CONC')}',$,$,$,$,#76,#77,(),(),.ATEND.,.ATSTART.);`,
    ]);
    const resC3Theirs = await mergeThree(base, oursC3, theirsDelA, { resolve: 'theirs' });
    expect(resC3Theirs.exitCode).toBe(0);
    expect(resC3Theirs.verificationFailed).toBeFalsy();
    expect(resC3Theirs.mergedStep).not.toContain(guid('CONA'));
    expect(resC3Theirs.mergedStep).toContain(guid('CONC'));

    // A3 --resolve ours: brand-new wall carrying duplicate property names omits the set with an explicit warning and exit 0
    const theirsA3 = model([
      ...INFRA_ONE_STOREY, WA, WB, WC, WD,
      `#85= IFCWALL('${guid('NEWW')}',$,'NW',$,$,#50,$,$,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#75,#76,#77,#85),#41);`,
      "#90= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('1'),$);",
      "#91= IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('2'),$);",
      `#92= IFCPROPERTYSET('${guid('PDUP')}',$,'S',$,(#90,#91));`,
      `#93= IFCRELDEFINESBYPROPERTIES('${guid('RDUP')}',$,$,$,(#85),#92);`,
    ]);
    const resA3Ours = await mergeThree(base, base.replace("'A'", "'A1'"), theirsA3, { resolve: 'ours' });
    expect(resA3Ours.exitCode).toBe(0);
    expect(resA3Ours.verificationFailed).toBeFalsy();
    expect(resA3Ours.mergedStep).toContain(guid('NEWW'));
    expect(resA3Ours.mergedStep).not.toContain(guid('PDUP'));
    expect(resA3Ours.warnings.some((w) => w.includes('duplicate-member') && w.includes(guid('NEWW')))).toBe(true);

    // GlobalId warning when theirs re-GUIDs an element aligned by content
    const resReGuid = await mergeThree(
      base,
      base.replace("'B'", "'B2'"),
      base.replace(guid('WALA'), guid('WALZ')),
    );
    expect(resReGuid.exitCode).toBe(0);
    expect(resReGuid.warnings.some((w) => w.includes('re-GUIDed') && w.includes(guid('WALA')) && w.includes(guid('WALZ')))).toBe(true);
  });

  it('I4 & should-fixes: aligns re-exported relation GlobalIds (x1, x2 all modes, x4, x6, x7), handles duplicate rel GlobalIds (x8–x10), and warns on --resolve relation drops', async () => {
    const WA = `#70= IFCWALL('${guid('WALA')}',$,'A',$,$,#50,$,$,$);`;
    const WB = `#75= IFCWALL('${guid('WALB')}',$,'B',$,$,#50,$,$,$);`;
    const WC = `#76= IFCWALL('${guid('WALC')}',$,'C',$,$,#50,$,$,$);`;
    const WD = `#77= IFCWALL('${guid('WALD')}',$,'D',$,$,#50,$,$,$);`;
    const baseWalls = [...INFRA_ONE_STOREY, WA, WB, WC, WD, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#75,#76,#77),#41);`];
    const mk = (...extra: string[]) => model([...baseWalls, ...extra]);
    const con = (id: number, tag: string, a: number, b: number, end = '.ATEND.') =>
      `#${id}= IFCRELCONNECTSPATHELEMENTS('${guid(tag)}',$,$,$,$,#${a},#${b},(),(),${end},.ATSTART.);`;
    const grp = (tag: string, relTag: string, members: string) => [
      `#200= IFCGROUP('${guid(tag)}',$,'g1',$,$);`,
      `#201= IFCRELASSIGNSTOGROUP('${guid(relTag)}',$,$,$,(${members}),$,#200);`,
    ];

    // x1: both re-export with new relation GlobalIds -> single copy, exit 0
    const resX1 = await mergeThree(
      mk(con(220, 'BA', 70, 75), ...grp('GR1', 'RGR1', '#70,#75')),
      mk(con(220, 'OA', 70, 75), ...grp('GR1', 'ORG1', '#70,#75')).replace("'B'", "'B9'"),
      mk(con(220, 'TA', 70, 75), ...grp('GR1', 'TRG1', '#70,#75')).replace("'C'", "'C9'"),
    );
    expect(resX1.exitCode).toBe(0);
    expect(resX1.verificationFailed).toBeFalsy();
    expect([...parseStep(resX1.mergedStep).instances.values()].filter((r) => r.type === 'IFCRELCONNECTSPATHELEMENTS')).toHaveLength(1);
    expect([...parseStep(resX1.mergedStep).instances.values()].filter((r) => r.type === 'IFCRELASSIGNSTOGROUP')).toHaveLength(1);

    // x2: ours removes B from group; theirs re-exports with new relation id -> B stays removed in all 3 modes
    const bX2 = mk(...grp('GR1', 'RGR1', '#70,#75'));
    const oX2 = mk(...grp('GR1', 'RGR1', '#70'));
    const tX2 = mk(...grp('GR1', 'TRG1', '#70,#75')).replace("'C'", "'C9'");
    for (const resolve of [undefined, 'ours' as const, 'theirs' as const]) {
      const r = await mergeThree(bX2, oX2, tX2, resolve ? { resolve } : {});
      expect(r.exitCode).toBe(0);
      expect(r.verificationFailed).toBeFalsy();
      const rels = [...parseStep(r.mergedStep).instances.values()].filter((rec) => rec.type === 'IFCRELASSIGNSTOGROUP');
      expect(rels).toHaveLength(1);
      expect(slotRefList(parseStepRecordSlots(rels[0])[4])).toHaveLength(1);
    }

    // x4: both add identical connection with different ids -> single copy, exit 0
    const resX4 = await mergeThree(mk(), mk(con(220, 'OA', 70, 75)), mk(con(220, 'TA', 70, 75)));
    expect(resX4.exitCode).toBe(0);
    expect([...parseStep(resX4.mergedStep).instances.values()].filter((r) => r.type === 'IFCRELCONNECTSPATHELEMENTS')).toHaveLength(1);

    // x6: both flip same connection differently and re-export ids -> conflict, exit 1
    const resX6 = await mergeThree(mk(con(220, 'BA', 70, 75)), mk(con(220, 'OA', 70, 75, '.ATPATH.')), mk(con(220, 'TA', 70, 75, '.ATSTART.')));
    expect(resX6.exitCode).toBe(1);
    expect(resX6.verificationFailed).toBeFalsy();
    expect(resX6.conflicts.some((c) => c.componentKey?.startsWith('rel:IFCRELCONNECTSPATHELEMENTS'))).toBe(true);

    // x7: ours deletes connection; theirs re-exports with new id + rename -> stays deleted, exit 0
    const resX7 = await mergeThree(mk(con(220, 'BA', 70, 75)), mk(), mk(con(220, 'TA', 70, 75)).replace("'C'", "'C9'"));
    expect(resX7.exitCode).toBe(0);
    expect(resX7.verificationFailed).toBeFalsy();
    expect([...parseStep(resX7.mergedStep).instances.values()].filter((r) => r.type === 'IFCRELCONNECTSPATHELEMENTS')).toHaveLength(0);

    // x8 & x10: duplicate relation GlobalIds merge cleanly without verifier failure
    const resX8 = await mergeThree(
      mk(con(220, 'SA', 70, 75), con(221, 'SA', 75, 76)),
      mk(con(220, 'SA', 70, 75), con(221, 'SA', 75, 76)).replace("'D'", "'D9'"),
      mk(con(220, 'SA', 70, 75), con(221, 'SA', 75, 76), con(222, 'SA', 76, 77)),
    );
    expect(resX8.exitCode).toBe(0);
    expect([...parseStep(resX8.mergedStep).instances.values()].filter((r) => r.type === 'IFCRELCONNECTSPATHELEMENTS')).toHaveLength(3);

    const resX10 = await mergeThree(
      mk(con(220, 'BA', 70, 75)),
      mk(con(220, 'BA', 70, 75, '.ATPATH.')),
      mk(con(220, 'BA', 70, 75), con(221, 'BA', 76, 77)),
    );
    expect(resX10.exitCode).toBe(0);
    expect(resX10.mergedStep).toContain('.ATPATH.');
    expect([...parseStep(resX10.mergedStep).instances.values()].filter((r) => r.type === 'IFCRELCONNECTSPATHELEMENTS')).toHaveLength(2);

    // Resolution warning when --resolve theirs replaces ours group edit (g5) or drops ours relation to deleted wall (c3)
    const g5Res = await mergeThree(
      mk(...grp('GR1', 'RGR1', '#70,#76')),
      mk(...grp('GR1', 'RGR1', '#70,#75,#76')),
      model([...INFRA_ONE_STOREY, WB, WC, WD, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#75,#76,#77),#41);`, ...grp('GR1', 'RGR1', '#76')]),
      { resolve: 'theirs' },
    );
    expect(g5Res.exitCode).toBe(0);
    expect(g5Res.warnings.some((w) => w.includes('--resolve theirs') && w.includes('IFCRELASSIGNSTOGROUP'))).toBe(true);
  });

  it('I5: merges multi-relation anchor units cleanly across all 3 modes (y1, y2, y2b, y3, y4, y6, y7)', async () => {
    const WA = `#70= IFCWALL('${guid('WALA')}',$,'A',$,$,#50,$,$,$);`;
    const WB = `#75= IFCWALL('${guid('WALB')}',$,'B',$,$,#50,$,$,$);`;
    const WC = `#76= IFCWALL('${guid('WALC')}',$,'C',$,$,#50,$,$,$);`;
    const WD = `#77= IFCWALL('${guid('WALD')}',$,'D',$,$,#50,$,$,$);`;
    const baseWalls = [...INFRA_ONE_STOREY, WA, WB, WC, WD, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#75,#76,#77),#41);`];
    const mk = (...extra: string[]) => model([...baseWalls, ...extra]);
    const g = `#200= IFCGROUP('${guid('GR1')}',$,'g1',$,$);`;
    const relG = (id: number, tag: string, members: string) => `#${id}= IFCRELASSIGNSTOGROUP('${guid(tag)}',$,$,$,(${members}),$,#200);`;
    const con = (id: number, tag: string, a: number, b: number, end = '.ATEND.') =>
      `#${id}= IFCRELCONNECTSPATHELEMENTS('${guid(tag)}',$,$,$,$,#${a},#${b},(),(),${end},.ATSTART.);`;
    const groupMemberGuids = (step: string): string[] => {
      const parsed = parseStep(step);
      const out = new Set<string>();
      for (const r of parsed.instances.values()) {
        if (r.type !== 'IFCRELASSIGNSTOGROUP') continue;
        for (const id of slotRefList(parseStepRecordSlots(r)[4]) ?? []) {
          const target = parsed.instances.get(id);
          if (target) out.add(parseStepRecordSlots(target)[0].replace(/^'|'$/g, ''));
        }
      }
      return [...out].sort();
    };

    // y1, y2, y2b, y3: conflict without --resolve; ours keeps ours (B stays removed in y1/y2/y2b); theirs takes theirs.
    const groupCases: Array<{
      name: string;
      b: string;
      o: string;
      t: string;
      oursCount: number;
      theirsCount: number;
      oursHasB: boolean;
    }> = [
      {
        name: 'y1',
        b: mk(g, relG(201, 'R1', '#70,#75'), relG(202, 'R2', '#76')),
        o: mk(g, relG(201, 'R1', '#70'), relG(202, 'R2', '#76')),
        t: mk(g, relG(201, 'T1', '#70,#75,#77'), relG(202, 'T2', '#76,#77')),
        oursCount: 2, theirsCount: 2, oursHasB: false,
      },
      {
        name: 'y2',
        b: mk(g, relG(201, 'R1', '#70,#75,#76')),
        o: mk(g, relG(201, 'R1', '#70,#76')),
        t: mk(g, relG(201, 'T1', '#70,#75'), relG(202, 'T2', '#76')),
        oursCount: 1, theirsCount: 2, oursHasB: false,
      },
      {
        name: 'y2b',
        b: mk(g, relG(201, 'R1', '#70,#75'), relG(202, 'R2', '#76')),
        o: mk(g, relG(201, 'R1', '#70'), relG(202, 'R2', '#76')),
        t: mk(g, relG(201, 'T1', '#70,#75,#76')),
        oursCount: 2, theirsCount: 1, oursHasB: false,
      },
      {
        name: 'y3',
        b: mk(g, relG(201, 'R1', '#70,#75'), relG(202, 'R2', '#76')),
        o: mk(g, relG(201, 'O1', '#70'), relG(202, 'O2', '#76,#75')),
        t: mk(g, relG(201, 'T1', '#70,#75,#77'), relG(202, 'T2', '#76,#77')),
        oursCount: 2, theirsCount: 2, oursHasB: true,
      },
    ];

    for (const tc of groupCases) {
      const def = await mergeThree(tc.b, tc.o, tc.t);
      expect(def.exitCode, `${tc.name} default`).toBe(1);
      expect(def.verificationFailed, `${tc.name} default verif`).toBeFalsy();
      expect([...parseStep(def.mergedStep).instances.values()].filter((r) => r.type === 'IFCRELASSIGNSTOGROUP')).toHaveLength(tc.oursCount);

      const oursRes = await mergeThree(tc.b, tc.o, tc.t, { resolve: 'ours' });
      expect(oursRes.exitCode, `${tc.name} ours`).toBe(0);
      expect(oursRes.verificationFailed, `${tc.name} ours verif`).toBeFalsy();
      expect(oursRes.warnings.some((w) => w.includes('--resolve ours'))).toBe(true);
      expect([...parseStep(oursRes.mergedStep).instances.values()].filter((r) => r.type === 'IFCRELASSIGNSTOGROUP')).toHaveLength(tc.oursCount);
      expect(groupMemberGuids(oursRes.mergedStep).includes(guid('WALB'))).toBe(tc.oursHasB);

      const theirsRes = await mergeThree(tc.b, tc.o, tc.t, { resolve: 'theirs' });
      expect(theirsRes.exitCode, `${tc.name} theirs`).toBe(0);
      expect(theirsRes.verificationFailed, `${tc.name} theirs verif`).toBeFalsy();
      expect(theirsRes.warnings.some((w) => w.includes('--resolve theirs'))).toBe(true);
      expect([...parseStep(theirsRes.mergedStep).instances.values()].filter((r) => r.type === 'IFCRELASSIGNSTOGROUP')).toHaveLength(tc.theirsCount);
    }

    // y4: two connections between same walls; ours deletes one, theirs re-exports and edits both.
    const bY4 = mk(con(210, 'B1', 70, 75), con(211, 'B2', 70, 75, '.ATPATH.'));
    const oY4 = mk(con(211, 'B2', 70, 75, '.ATPATH.'));
    const tY4 = mk(con(210, 'T1', 70, 75, '.NOTDEFINED.'), con(211, 'T2', 70, 75, '.ATSTART.'));
    const defY4 = await mergeThree(bY4, oY4, tY4);
    expect(defY4.exitCode).toBe(1);
    expect(defY4.verificationFailed).toBeFalsy();
    expect([...parseStep(defY4.mergedStep).instances.values()].filter((r) => r.type === 'IFCRELCONNECTSPATHELEMENTS')).toHaveLength(1);
    expect(defY4.mergedStep).toContain('.ATPATH.');

    const oursY4 = await mergeThree(bY4, oY4, tY4, { resolve: 'ours' });
    expect(oursY4.exitCode).toBe(0);
    expect(oursY4.verificationFailed).toBeFalsy();
    expect([...parseStep(oursY4.mergedStep).instances.values()].filter((r) => r.type === 'IFCRELCONNECTSPATHELEMENTS')).toHaveLength(1);

    const theirsY4 = await mergeThree(bY4, oY4, tY4, { resolve: 'theirs' });
    expect(theirsY4.exitCode).toBe(0);
    expect(theirsY4.verificationFailed).toBeFalsy();
    expect([...parseStep(theirsY4.mergedStep).instances.values()].filter((r) => r.type === 'IFCRELCONNECTSPATHELEMENTS')).toHaveLength(2);

    // y6: ambiguous group edits + theirs deletes wall B -> rescues B on default/ours, switches cleanly on theirs.
    const noB = (...extra: string[]) => model([
      ...INFRA_ONE_STOREY, WA, WC, WD, `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70,#76,#77),#41);`, ...extra,
    ]);
    const bY6 = mk(g, relG(201, 'R1', '#70,#75'), relG(202, 'R2', '#76'));
    const oY6 = mk(g, relG(201, 'O1', '#70,#75,#77'), relG(202, 'O2', '#76,#75'));
    const tY6 = noB(g, relG(201, 'T1', '#70,#77'), relG(202, 'T2', '#76,#77'));
    const defY6 = await mergeThree(bY6, oY6, tY6);
    expect(defY6.exitCode).toBe(1);
    expect(defY6.verificationFailed).toBeFalsy();
    expect(defY6.mergedStep).toContain(guid('WALB'));
    const oursY6 = await mergeThree(bY6, oY6, tY6, { resolve: 'ours' });
    expect(oursY6.exitCode).toBe(0);
    expect(oursY6.verificationFailed).toBeFalsy();
    expect(oursY6.mergedStep).toContain(guid('WALB'));
    const theirsY6 = await mergeThree(bY6, oY6, tY6, { resolve: 'theirs' });
    expect(theirsY6.exitCode).toBe(0);
    expect(theirsY6.verificationFailed).toBeFalsy();
    expect(theirsY6.mergedStep).not.toContain(guid('WALB'));

    // y7 guard: only theirs edits two relations with new ids -> clean merge in all 3 modes.
    const bY7 = mk(g, relG(201, 'R1', '#70,#75'), relG(202, 'R2', '#76'));
    const tY7 = mk(g, relG(201, 'T1', '#70'), relG(202, 'T2', '#76,#77'));
    for (const resolve of [undefined, 'ours' as const, 'theirs' as const]) {
      const r = await mergeThree(bY7, bY7, tY7, resolve ? { resolve } : {});
      expect(r.exitCode).toBe(0);
      expect(r.verificationFailed).toBeFalsy();
      expect(r.warnings).toHaveLength(0);
      expect(groupMemberGuids(r.mergedStep)).toEqual([guid('WALA'), guid('WALC'), guid('WALD')].sort());
    }
  });

  it('I6: handles anchor delete/edit, moved relation GlobalIds, contradictory same-group edits, and fuzz seeds 90/145/1016 across all 3 modes', async () => {
    const W = ['WALA', 'WALB', 'WALC', 'WALD', 'WALE'] as const;
    const ids = [70, 75, 76, 77, 78] as const;
    const walls = W.map((tag, i) => `#${ids[i]}= IFCWALL('${guid(tag)}',$,'${tag}',$,$,#50,$,$,$);`);
    const baseHeader = [
      ...INFRA_ONE_STOREY, ...walls,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(${ids.map((i) => `#${i}`).join(',')}),#41);`,
      `#200= IFCGROUP('${guid('GR1')}',$,'g1',$,$);`,
      `#300= IFCGROUP('${guid('GR2')}',$,'g2',$,$);`,
    ];
    const mk = (...extra: string[]) => model([...baseHeader, ...extra]);
    const relG = (id: number, tag: string, members: string, grp = 200) =>
      `#${id}= IFCRELASSIGNSTOGROUP('${guid(tag)}',$,$,$,(${members}),$,#${grp});`;
    const con = (id: number, tag: string, a: number, b: number, end = '.ATEND.') =>
      `#${id}= IFCRELCONNECTSPATHELEMENTS('${guid(tag)}',$,$,$,$,#${a},#${b},(),(),${end},.ATSTART.);`;
    const relsOf = (step: string, type: string) => [...parseStep(step).instances.values()].filter((r) => r.type === type);

    // z1: ours edits connection, theirs deletes it -> conflict; ours warns & keeps; theirs warns & deletes.
    const bZ1 = mk(con(210, 'B1', 70, 75));
    const oZ1 = mk(con(210, 'B1', 70, 75, '.ATPATH.'));
    const tZ1 = mk();
    const z1Def = await mergeThree(bZ1, oZ1, tZ1);
    expect(z1Def.exitCode).toBe(1);
    expect(z1Def.verificationFailed).toBeFalsy();
    expect(relsOf(z1Def.mergedStep, 'IFCRELCONNECTSPATHELEMENTS')).toHaveLength(1);
    const z1Ours = await mergeThree(bZ1, oZ1, tZ1, { resolve: 'ours' });
    expect(z1Ours.exitCode).toBe(0);
    expect(z1Ours.verificationFailed).toBeFalsy();
    expect(z1Ours.warnings.some((w) => w.includes('--resolve ours') && w.includes('deletion'))).toBe(true);
    expect(relsOf(z1Ours.mergedStep, 'IFCRELCONNECTSPATHELEMENTS')).toHaveLength(1);
    const z1Theirs = await mergeThree(bZ1, oZ1, tZ1, { resolve: 'theirs' });
    expect(z1Theirs.exitCode).toBe(0);
    expect(z1Theirs.verificationFailed).toBeFalsy();
    expect(z1Theirs.warnings.some((w) => w.includes('--resolve theirs'))).toBe(true);
    expect(relsOf(z1Theirs.mergedStep, 'IFCRELCONNECTSPATHELEMENTS')).toHaveLength(0);

    // z1g: ours removes member from group, theirs dissolves relation -> conflict; ours warns & keeps; theirs deletes.
    const bZ1g = mk(relG(201, 'R1', '#70,#75'));
    const oZ1g = mk(relG(201, 'R1', '#70'));
    const tZ1g = mk();
    const z1gDef = await mergeThree(bZ1g, oZ1g, tZ1g);
    expect(z1gDef.exitCode).toBe(1);
    expect(z1gDef.verificationFailed).toBeFalsy();
    const z1gOurs = await mergeThree(bZ1g, oZ1g, tZ1g, { resolve: 'ours' });
    expect(z1gOurs.exitCode).toBe(0);
    expect(z1gOurs.warnings.some((w) => w.includes('--resolve ours'))).toBe(true);
    expect(relsOf(z1gOurs.mergedStep, 'IFCRELASSIGNSTOGROUP')).toHaveLength(1);
    const z1gTheirs = await mergeThree(bZ1g, oZ1g, tZ1g, { resolve: 'theirs' });
    expect(z1gTheirs.exitCode).toBe(0);
    expect(z1gTheirs.verificationFailed).toBeFalsy();
    expect(relsOf(z1gTheirs.mergedStep, 'IFCRELASSIGNSTOGROUP')).toHaveLength(0);

    // z2: theirs moves same-GlobalId relation to g2 while ours edits on g1 -> no duplicate GlobalId on default/ours; clean move on theirs.
    const tZ2 = mk(relG(201, 'R1', '#70,#75', 300));
    for (const resolve of [undefined, 'ours' as const, 'theirs' as const]) {
      const r = await mergeThree(bZ1g, oZ1g, tZ2, resolve ? { resolve } : {});
      expect(r.exitCode, `z2 ${resolve ?? 'none'}`).toBe(resolve ? 0 : 1);
      expect(r.verificationFailed, `z2 verif ${resolve ?? 'none'}`).toBeFalsy();
      const rels = relsOf(r.mergedStep, 'IFCRELASSIGNSTOGROUP');
      const relGuids = rels.map((rec) => parseStepRecordSlots(rec)[0]);
      expect(new Set(relGuids).size, 'no duplicate relation GlobalId').toBe(relGuids.length);
      if (resolve === 'theirs') {
        expect(rels).toHaveLength(1);
        expect(relGuids[0]).toBe(`'${guid('R1')}'`);
      } else {
        expect(rels).toHaveLength(2);
      }
    }

    // z3: stable ids, ours removes B from R1, theirs adds B to R2 of same group -> conflict (no silent resurrection of B).
    const bZ3 = mk(relG(201, 'R1', '#70,#75'), relG(202, 'R2', '#76'));
    const oZ3 = mk(relG(201, 'R1', '#70'), relG(202, 'R2', '#76'));
    const tZ3 = mk(relG(201, 'R1', '#70,#75'), relG(202, 'R2', '#76,#75'));
    const z3Def = await mergeThree(bZ3, oZ3, tZ3);
    expect(z3Def.exitCode).toBe(1);
    expect(z3Def.verificationFailed).toBeFalsy();
    const z3Ours = await mergeThree(bZ3, oZ3, tZ3, { resolve: 'ours' });
    expect(z3Ours.exitCode).toBe(0);
    expect(z3Ours.verificationFailed).toBeFalsy();
    const z3Theirs = await mergeThree(bZ3, oZ3, tZ3, { resolve: 'theirs' });
    expect(z3Theirs.exitCode).toBe(0);
    expect(z3Theirs.verificationFailed).toBeFalsy();

    // Fixed fuzz seeds 90, 145, 1016 across all 3 modes: zero verification failures and conflict on concurrent same-group edits.
    const mkSeed = (rs: ReadonlyArray<{ id: string; g: 0 | 1; m: readonly number[] }>) =>
      mk(...rs.map((r, i) => relG(400 + i, r.id, r.m.map((idx) => `#${ids[idx]}`).join(','), r.g ? 300 : 200)));
    const seedCases = [
      {
        name: 'seed-90',
        b: [{ id: 'B0_', g: 1 as const, m: [1, 3, 4] }, { id: 'B1_', g: 1 as const, m: [0, 1, 3] }],
        o: [{ id: 'B0_', g: 1 as const, m: [1, 3] }, { id: 'B1_', g: 1 as const, m: [3] }, { id: 'N0_', g: 1 as const, m: [4] }],
        t: [{ id: 'B0_', g: 1 as const, m: [1, 3] }, { id: 'B1_', g: 1 as const, m: [0, 1, 3] }, { id: 'N1_', g: 1 as const, m: [4] }],
      },
      {
        name: 'seed-145',
        b: [{ id: 'B0_', g: 1 as const, m: [0, 1, 2] }],
        o: [{ id: 'B0_', g: 1 as const, m: [0, 1, 2] }, { id: 'N0_', g: 1 as const, m: [2] }],
        t: [{ id: 'B0_', g: 1 as const, m: [0, 1] }, { id: 'N1_', g: 1 as const, m: [2] }],
      },
      {
        name: 'seed-1016',
        b: [{ id: 'B0_', g: 0 as const, m: [0, 4] }, { id: 'B1_', g: 0 as const, m: [1] }],
        o: [{ id: 'B0_', g: 0 as const, m: [0, 4] }],
        t: [{ id: 'B0_', g: 0 as const, m: [1, 3, 4] }, { id: 'B1_', g: 0 as const, m: [1] }],
      },
    ];
    for (const sc of seedCases) {
      const [bS, oS, tS] = [mkSeed(sc.b), mkSeed(sc.o), mkSeed(sc.t)];
      for (const resolve of [undefined, 'ours' as const, 'theirs' as const]) {
        const r = await mergeThree(bS, oS, tS, resolve ? { resolve } : {});
        expect(r.exitCode, `${sc.name} ${resolve ?? 'none'}`).toBe(resolve ? 0 : 1);
        expect(r.verificationFailed, `${sc.name} verif ${resolve ?? 'none'}`).toBeFalsy();
        if (resolve) expect(r.warnings.length, `${sc.name} warn ${resolve}`).toBeGreaterThan(0);
      }
    }
  });
});
