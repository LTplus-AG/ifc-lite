/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * End-to-end regression tests for every edge case identified in the wave-25
 * review (Findings 1–7 and 9; Finding 8 is covered in `git-repo.e2e.test.ts`):
 *
 * 1. Delete-vs-edit on parent container / referenced type (no silent orphaning).
 * 2. Moving a parent storey/wall placement keeps child `PlacementRelTo` attached.
 * 3. Copy-on-write on shared `IfcPropertySetDefinitionSet` keeps sibling sets.
 * 4. Copy-on-write on shared `IfcTypeObject.HasPropertySets`.
 * 5. Entity retype preserves concurrent `ours` scalar edits and remaps refs.
 * 6. Orphan pruner preserves inversely-referenced material/profile/layer/resource records.
 * 7. `voidsHost`/`fillsOpening`, colon-named psets (`Custom:Thermal`),
 *    type `RepresentationMaps`, `BuildingAddress`, `IfcMapConversion`,
 *    `IfcRelAssociatesDocument`, and duplicate `GlobalId` refusal.
 * 9. Dangling `#id` in `theirs` never re-binds onto an unrelated `ours` record.
 */

import { initDiff } from '@ifc-lite/diff';
import { parseStep } from '@ifc-lite/export';
import {
  extractPropertiesOnDemand,
  extractTypeEntityOwnProperties,
  spatialContainerPath,
} from '@ifc-lite/parser';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseIfcBytes } from '../loader.js';
import { GitIfcInputError, runGitMerge } from './index.js';
import { parseStepRecordSlots, slotRefId } from './step-graph.js';

beforeAll(async () => {
  await initDiff();
});

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-git-merge-edge-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function guid(tag: string): string {
  return (tag + '0'.repeat(22)).slice(0, 22);
}

function wrapStep(dataLines: readonly string[]): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('edge.ifc','2026-01-01',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    ...dataLines,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

const BASE_INFRA = [
  `#1= IFCPROJECT('${guid('PROJ')}',$,'Project',$,$,$,$,(#20),#30);`,
  "#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);",
  '#21= IFCAXIS2PLACEMENT3D(#22,$,$);',
  '#22= IFCCARTESIANPOINT((0.,0.,0.));',
  '#30= IFCUNITASSIGNMENT((#31));',
  '#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#60= IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,2.,0.2);',
  '#62= IFCDIRECTION((0.,0.,1.));',
];

async function writeTriple(dir: string, base: string, ours: string, theirs: string) {
  const basePath = join(dir, 'base.ifc');
  const oursPath = join(dir, 'ours.ifc');
  const theirsPath = join(dir, 'theirs.ifc');
  await writeFile(basePath, base, 'utf-8');
  await writeFile(oursPath, ours, 'utf-8');
  await writeFile(theirsPath, theirs, 'utf-8');
  return { basePath, oursPath, theirsPath };
}

async function reopen(stepText: string) {
  const store = await parseIfcBytes(new TextEncoder().encode(stepText), 'merged.ifc');
  const parsed = parseStep(stepText);
  return { store, parsed };
}

describe('wave-25 review regressions', () => {
  it('Finding 1a/1b: escalates parent storey deletion against child edit/add instead of orphaning the wall', async () => {
    const dir = await makeTempDir();
    const base = wrapStep([
      ...BASE_INFRA,
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,'tagA',.STANDARD.);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70),#41);`,
    ]);
    const oursEditedWall = base.replace("'Wall A'", "'Wall A Edited'");
    const theirsDeletedStoreyAndWall = wrapStep([...BASE_INFRA]);

    // 1a: ours edited W, theirs deleted S & W -> conflict on S (never auto-deleted), W stays in S.
    const pathsA = await writeTriple(dir, base, oursEditedWall, theirsDeletedStoreyAndWall);
    const resA = await runGitMerge({ ...pathsA, geometry: false });
    expect(resA.status).toBe('conflict');
    expect(resA.exitCode).toBe(1);
    expect(resA.conflicts.some((c) => c.globalId === guid('STR1') && c.kind === 'modify-vs-delete')).toBe(true);
    const openedA = await reopen(resA.mergedStep);
    expect(openedA.parsed.guidToId.has(guid('STR1'))).toBe(true);
    expect(spatialContainerPath(openedA.store, openedA.parsed.guidToId.get(guid('WALA'))!)).toBe('Project/Level 1');

    // 1b: ours deleted S & W, theirs added W_new in S -> unresolved holds W_new back; --resolve theirs resurrects S & W_new together.
    const theirsAddedWall = wrapStep([
      ...BASE_INFRA,
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,'tagA',.STANDARD.);`,
      `#71= IFCWALL('${guid('WALN')}',$,'Wall New',$,$,#50,$,'tagN',.STANDARD.);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70,#71),#41);`,
    ]);
    const pathsB = await writeTriple(dir, base, theirsDeletedStoreyAndWall, theirsAddedWall);
    const resB = await runGitMerge({ ...pathsB, geometry: false });
    expect(resB.status).toBe('conflict');
    expect(resB.exitCode).toBe(1);
    expect(resB.conflicts.some((c) => c.globalId === guid('STR1') && c.kind === 'delete-vs-modify')).toBe(true);
    const openedBUnresolved = await reopen(resB.mergedStep);
    expect(openedBUnresolved.parsed.guidToId.has(guid('WALN'))).toBe(false);

    const resBTheirs = await runGitMerge({ ...pathsB, geometry: false, resolve: 'theirs' });
    expect(resBTheirs.status).toBe('clean');
    const openedBTheirs = await reopen(resBTheirs.mergedStep);
    expect(openedBTheirs.parsed.guidToId.has(guid('STR1'))).toBe(true);
    expect(spatialContainerPath(openedBTheirs.store, openedBTheirs.parsed.guidToId.get(guid('WALN'))!)).toBe('Project/Level 1');
  });

  it('Finding 1c: reports conflict instead of auto-deleting an IfcWallType newly referenced by ours', async () => {
    const dir = await makeTempDir();
    const base = wrapStep([
      ...BASE_INFRA,
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      `#55= IFCWALLTYPE('${guid('TYPA')}',$,'Type A',$,$,$,$,'t1','Type A',.STANDARD.);`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCWALL('${guid('WAL1')}',$,'Wall 1',$,$,#50,$,'w1',.STANDARD.);`,
      `#80= IFCRELDEFINESBYTYPE('${guid('RLT1')}',$,$,$,(#70),#55);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70),#41);`,
    ]);
    const ours = wrapStep([
      ...BASE_INFRA,
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      `#55= IFCWALLTYPE('${guid('TYPA')}',$,'Type A',$,$,$,$,'t1','Type A',.STANDARD.);`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCWALL('${guid('WAL1')}',$,'Wall 1',$,$,#50,$,'w1',.STANDARD.);`,
      `#71= IFCWALL('${guid('WAL2')}',$,'Wall 2',$,$,#50,$,'w2',.STANDARD.);`,
      `#80= IFCRELDEFINESBYTYPE('${guid('RLT1')}',$,$,$,(#70,#71),#55);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70,#71),#41);`,
    ]);
    const theirs = wrapStep([
      ...BASE_INFRA,
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
    ]);

    const paths = await writeTriple(dir, base, ours, theirs);
    const res = await runGitMerge({ ...paths, geometry: false });
    expect(res.status).toBe('conflict');
    expect(res.exitCode).toBe(1);
    expect(res.conflicts.some((c) => c.globalId === guid('TYPA') && c.kind === 'modify-vs-delete')).toBe(true);
    const opened = await reopen(res.mergedStep);
    expect(opened.parsed.guidToId.has(guid('TYPA'))).toBe(true);
    expect(opened.parsed.guidToId.has(guid('WAL2'))).toBe(true);
  });

  it('Finding 2: moving a parent storey/wall placement updates in place so existing and new children stay attached', async () => {
    const dir = await makeTempDir();
    const base = wrapStep([
      ...BASE_INFRA,
      '#39= IFCCARTESIANPOINT((0.,0.,0.));',
      '#38= IFCAXIS2PLACEMENT3D(#39,$,$);',
      '#40= IFCLOCALPLACEMENT($,#38);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,'tagA',.STANDARD.);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70),#41);`,
    ]);
    const ours = base.replace("'Wall A'", "'Wall A Ours'");
    const theirs = wrapStep([
      ...BASE_INFRA,
      '#39= IFCCARTESIANPOINT((10.,0.,0.));',
      '#38= IFCAXIS2PLACEMENT3D(#39,$,$);',
      '#40= IFCLOCALPLACEMENT($,#38);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,'tagA',.STANDARD.);`,
      '#51= IFCLOCALPLACEMENT(#50,#21);',
      `#71= IFCOPENINGELEMENT('${guid('OPN1')}',$,'Opening 1',$,$,#51,$,$,.OPENING.);`,
      `#72= IFCRELVOIDSELEMENT('${guid('VOD1')}',$,$,$,#70,#71);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70),#41);`,
    ]);

    const paths = await writeTriple(dir, base, ours, theirs);
    const res = await runGitMerge({ ...paths, geometry: false });
    expect(res.status).toBe('clean');
    const { parsed } = await reopen(res.mergedStep);

    const storeyId = parsed.guidToId.get(guid('STR1'))!;
    const wallId = parsed.guidToId.get(guid('WALA'))!;
    const openingId = parsed.guidToId.get(guid('OPN1'))!;
    const storeyPlcId = slotRefId(parseStepRecordSlots(parsed.instances.get(storeyId)!)[5])!;
    const wallPlcId = slotRefId(parseStepRecordSlots(parsed.instances.get(wallId)!)[5])!;
    const openingPlcId = slotRefId(parseStepRecordSlots(parsed.instances.get(openingId)!)[5])!;

    // Wall's PlacementRelTo MUST still point at Storey's moved placement, and Opening's PlacementRelTo at Wall's placement.
    expect(slotRefId(parseStepRecordSlots(parsed.instances.get(wallPlcId)!)[0])).toBe(storeyPlcId);
    expect(slotRefId(parseStepRecordSlots(parsed.instances.get(openingPlcId)!)[0])).toBe(wallPlcId);

    const storeyAxisId = slotRefId(parseStepRecordSlots(parsed.instances.get(storeyPlcId)!)[1])!;
    const storeyPtId = slotRefId(parseStepRecordSlots(parsed.instances.get(storeyAxisId)!)[0])!;
    expect(parsed.instances.get(storeyPtId)!.body).toContain('10.');
  });

  it('Findings 3 & 4: COW preserves sibling sets in IfcPropertySetDefinitionSet and isolates shared type-owned psets', async () => {
    const dir = await makeTempDir();
    const base = wrapStep([
      ...BASE_INFRA,
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCWALL('${guid('WAL1')}',$,'Wall 1',$,$,#50,$,'w1',.STANDARD.);`,
      `#71= IFCWALL('${guid('WAL2')}',$,'Wall 2',$,$,#50,$,'w2',.STANDARD.);`,
      "#81= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);",
      `#80= IFCPROPERTYSET('${guid('PSTA')}',$,'Pset_A',$,(#81));`,
      "#83= IFCPROPERTYSINGLEVALUE('Acoustic',$,IFCLABEL('40dB'),$);",
      `#82= IFCPROPERTYSET('${guid('PSTB')}',$,'Pset_B',$,(#83));`,
      `#84= IFCRELDEFINESBYPROPERTIES('${guid('RLAB')}',$,$,$,(#70,#71),IFCPROPERTYSETDEFINITIONSET((#80,#82)));`,
      "#86= IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('T0'),$);",
      `#85= IFCPROPERTYSET('${guid('PSTT')}',$,'Pset_Type',$,(#86));`,
      `#55= IFCWALLTYPE('${guid('TYP1')}',$,'Type 1',$,$,(#85),$,'t1','Type 1',.STANDARD.);`,
      `#56= IFCWALLTYPE('${guid('TYP2')}',$,'Type 2',$,$,(#85),$,'t2','Type 2',.STANDARD.);`,
      // 7c: type object with RepresentationMaps
      '#140= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.);',
      "#141= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#140));",
      '#142= IFCREPRESENTATIONMAP(#21,#141);',
      `#143= IFCWALLTYPE('${guid('TYPM')}',$,'Mapped Wall Type',$,$,$,(#142),'tm','Mapped',.STANDARD.);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70,#71),#41);`,
    ]);
    const ours = base
      .replace("'Wall 2'", "'Wall 2 Ours'")
      // Finding 9 collision setup: `#25` exists as a real record in `ours` (and not in `theirs`).
      .replace('#22= IFCCARTESIANPOINT((0.,0.,0.));', '#22= IFCCARTESIANPOINT((0.,0.,0.));\n#25= IFCPERSON($,\'Existing\',\'Ours\',$,$,$,$,$);');
    const theirs = wrapStep([
      ...BASE_INFRA,
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCWALL('${guid('WAL1')}',$,'Wall 1',$,$,#50,$,'w1',.STANDARD.);`,
      `#71= IFCWALL('${guid('WAL2')}',$,'Wall 2',$,$,#50,$,'w2',.STANDARD.);`,
      "#81= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('2HR'),$);",
      `#80= IFCPROPERTYSET('${guid('PSTA')}',$,'Pset_A',$,(#81));`,
      "#181= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);",
      `#180= IFCPROPERTYSET('${guid('PST2')}',$,'Pset_A',$,(#181));`,
      "#83= IFCPROPERTYSINGLEVALUE('Acoustic',$,IFCLABEL('40dB'),$);",
      `#82= IFCPROPERTYSET('${guid('PSTB')}',$,'Pset_B',$,(#83));`,
      `#84= IFCRELDEFINESBYPROPERTIES('${guid('RLA1')}',$,$,$,(#70),IFCPROPERTYSETDEFINITIONSET((#80,#82)));`,
      `#184= IFCRELDEFINESBYPROPERTIES('${guid('RLA2')}',$,$,$,(#71),IFCPROPERTYSETDEFINITIONSET((#180,#82)));`,
      "#86= IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('T1'),$);",
      `#85= IFCPROPERTYSET('${guid('PSTT')}',$,'Pset_Type',$,(#86));`,
      "#186= IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('T0'),$);",
      `#185= IFCPROPERTYSET('${guid('PSTU')}',$,'Pset_Type',$,(#186));`,
      `#55= IFCWALLTYPE('${guid('TYP1')}',$,'Type 1',$,$,(#85),$,'t1','Type 1',.STANDARD.);`,
      `#56= IFCWALLTYPE('${guid('TYP2')}',$,'Type 2',$,$,(#185),$,'t2','Type 2',.STANDARD.);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70,#71),#41);`,
    ]);

    const paths = await writeTriple(dir, base, ours, theirs);
    const res = await runGitMerge({ ...paths, geometry: false });
    expect(res.status).toBe('clean');
    const { store, parsed } = await reopen(res.mergedStep);

    // Finding 3: Wall 1 gets FireRating=2HR AND keeps sibling Pset_B.Acoustic=40dB; Wall 2 keeps 1HR.
    const w1Props = extractPropertiesOnDemand(store, parsed.guidToId.get(guid('WAL1'))!);
    const w2Props = extractPropertiesOnDemand(store, parsed.guidToId.get(guid('WAL2'))!);
    expect(w1Props.find((p) => p.name === 'Pset_A')?.properties.find((p) => p.name === 'FireRating')?.value).toBe('2HR');
    expect(w1Props.find((p) => p.name === 'Pset_B')?.properties.find((p) => p.name === 'Acoustic')?.value).toBe('40dB');
    expect(w2Props.find((p) => p.name === 'Pset_A')?.properties.find((p) => p.name === 'FireRating')?.value).toBe('1HR');

    // Finding 4: Type 1 gets Code=T1 while sibling Type 2 keeps Code=T0.
    const t1Props = extractTypeEntityOwnProperties(store, parsed.guidToId.get(guid('TYP1'))!);
    const t2Props = extractTypeEntityOwnProperties(store, parsed.guidToId.get(guid('TYP2'))!);
    expect(t1Props.find((p) => p.name === 'Pset_Type')?.properties.find((p) => p.name === 'Code')?.value).toBe('T1');
    expect(t2Props.find((p) => p.name === 'Pset_Type')?.properties.find((p) => p.name === 'Code')?.value).toBe('T0');
  });

  it('Finding 5: retyping an entity keeps concurrent ours scalar edits intact', async () => {
    const dir = await makeTempDir();
    const base = wrapStep([
      ...BASE_INFRA,
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCWALL('${guid('WALA')}',$,'Old',$,$,#50,$,'tagA',.STANDARD.);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70),#41);`,
    ]);
    const ours = base.replace("'Old'", "'OursName'");
    const theirs = base.replace('IFCWALL(', 'IFCWALLSTANDARDCASE(');

    const paths = await writeTriple(dir, base, ours, theirs);
    const res = await runGitMerge({ ...paths, geometry: false });
    expect(res.status).toBe('clean');
    const { store, parsed } = await reopen(res.mergedStep);
    const wallId = parsed.guidToId.get(guid('WALA'))!;
    expect(parsed.instances.get(wallId)!.type).toBe('IFCWALLSTANDARDCASE');
    expect(store.entities.getName(wallId)).toBe('OursName');
  });

  it('Finding 6: orphan pruner retains material representations, material/profile properties, CAD layers, and external refs', async () => {
    const dir = await makeTempDir();
    const base = wrapStep([
      ...BASE_INFRA,
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      '#61= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.);',
      "#63= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#61));",
      '#64= IFCPRODUCTDEFINITIONSHAPE($,$,(#63));',
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,#64,'tagA',.STANDARD.);`,
      `#71= IFCWALL('${guid('WALB')}',$,'Wall B',$,$,#50,#64,'tagB',.STANDARD.);`,
      "#100= IFCMATERIAL('Concrete',$,$);",
      `#101= IFCRELASSOCIATESMATERIAL('${guid('RMAT')}',$,$,$,(#70),#100);`,
      '#102= IFCCOLOURRGB($,0.5,0.5,0.5);',
      '#103= IFCSURFACESTYLERENDERING(#102,0.,$,$,$,$,$,$,.NOTDEFINED.);',
      "#104= IFCSURFACESTYLE('ConcreteStyle',.BOTH.,(#103));",
      '#105= IFCSTYLEDREPRESENTATION(#20,$,$,(#104));',
      '#106= IFCMATERIALDEFINITIONREPRESENTATION($,$,(#105),#100);',
      "#107= IFCPROPERTYSINGLEVALUE('Density',$,IFCREAL(2400.),$);",
      "#108= IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#107),#100);",
      "#109= IFCPROFILEPROPERTIES('Pset_Profile',$,(#107),#60);",
      "#110= IFCPRESENTATIONLAYERASSIGNMENT('A-WALL',$,(#63),$);",
      "#111= IFCDOCUMENTREFERENCE('https://example.org/spec',$,'Spec',$,$);",
      "#112= IFCEXTERNALREFERENCERELATIONSHIP('DocLink',$,#111,(#100));",
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70,#71),#41);`,
    ]);
    const ours = base.replace("'Wall A'", "'Wall A Ours'");
    const theirs = base.replace("'Wall B'", "'Wall B Theirs'");

    const paths = await writeTriple(dir, base, ours, theirs);
    const res = await runGitMerge({ ...paths, geometry: false });
    expect(res.status).toBe('clean');
    const { parsed } = await reopen(res.mergedStep);
    const types = new Set([...parsed.instances.values()].map((r) => r.type));
    expect(types.has('IFCMATERIALDEFINITIONREPRESENTATION')).toBe(true);
    expect(types.has('IFCMATERIALPROPERTIES')).toBe(true);
    expect(types.has('IFCPROFILEPROPERTIES')).toBe(true);
    expect(types.has('IFCPRESENTATIONLAYERASSIGNMENT')).toBe(true);
    expect(types.has('IFCEXTERNALREFERENCERELATIONSHIP')).toBe(true);
  });

  it('Findings 7a/7b/7c/7d & 9: handles voidsHost, colon psets, georef/extra rels, duplicate GlobalIds, and dangling refs', async () => {
    const dir = await makeTempDir();
    // 7a + 7b + 7c: colon pset name (`Custom:Thermal`), BuildingAddress, IfcMapConversion, IfcRelAssociatesDocument, voidsHost.
    const base = wrapStep([
      ...BASE_INFRA,
      '#40= IFCLOCALPLACEMENT($,#21);',
      "#44= IFCPOSTALADDRESS($,$,$,$,('Old St'),$,'Zurich',$,'8000','CH');",
      `#45= IFCBUILDING('${guid('BLD1')}',$,'Bldg',$,$,#40,$,$,.ELEMENT.,$,$,#44);`,
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#45));`,
      `#46= IFCRELAGGREGATES('${guid('AGG2')}',$,$,$,#45,(#41));`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCWALL('${guid('WAL1')}',$,'Wall 1',$,$,#50,$,'w1',.STANDARD.);`,
      `#71= IFCWALL('${guid('WAL2')}',$,'Wall 2',$,$,#50,$,'w2',.STANDARD.);`,
      `#72= IFCOPENINGELEMENT('${guid('OPN1')}',$,'Opn 1',$,$,#50,$,$,.OPENING.);`,
      `#73= IFCRELVOIDSELEMENT('${guid('VOD1')}',$,$,$,#70,#72);`,
      "#81= IFCPROPERTYSINGLEVALUE('UValue',$,IFCREAL(0.25),$);",
      `#80= IFCPROPERTYSET('${guid('PSTC')}',$,'Custom:Thermal',$,(#81));`,
      `#84= IFCRELDEFINESBYPROPERTIES('${guid('RLPC')}',$,$,$,(#70),#80);`,
      "#120= IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+','LN02',$,$,$);",
      '#121= IFCMAPCONVERSION(#20,#120,2600000.,1200000.,400.,1.,0.,1.);',
      // 7c: type object with RepresentationMaps
      '#140= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.);',
      "#141= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#140));",
      '#142= IFCREPRESENTATIONMAP(#21,#141);',
      `#143= IFCWALLTYPE('${guid('TYPM')}',$,'Mapped Wall Type',$,$,$,(#142),'tm','Mapped',.STANDARD.);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70,#71),#41);`,
    ]);
    const ours = base
      .replace("'Wall 2'", "'Wall 2 Ours'")
      // Finding 9 collision setup: `#25` exists as a real record in `ours` (and not in `theirs`).
      .replace('#22= IFCCARTESIANPOINT((0.,0.,0.));', '#22= IFCCARTESIANPOINT((0.,0.,0.));\n#25= IFCPERSON($,\'Existing\',\'Ours\',$,$,$,$,$);');
    const theirs = wrapStep([
      ...BASE_INFRA,
      '#40= IFCLOCALPLACEMENT($,#21);',
      "#44= IFCPOSTALADDRESS($,$,$,$,('New Ave'),$,'Bern',$,'3000','CH');",
      `#45= IFCBUILDING('${guid('BLD1')}',$,'Bldg',$,$,#40,$,$,.ELEMENT.,$,$,#44);`,
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#45));`,
      `#46= IFCRELAGGREGATES('${guid('AGG2')}',$,$,$,#45,(#41));`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCWALL('${guid('WAL1')}',$,'Wall 1',$,$,#50,$,'w1',.STANDARD.);`,
      `#71= IFCWALL('${guid('WAL2')}',$,'Wall 2',$,$,#50,$,'w2',.STANDARD.);`,
      `#72= IFCOPENINGELEMENT('${guid('OPN1')}',$,'Opn 1',$,$,#50,$,$,.OPENING.);`,
      // 7a: re-host opening from Wall 1 (#70) to Wall 2 (#71)
      `#73= IFCRELVOIDSELEMENT('${guid('VOD1')}',$,$,$,#71,#72);`,
      // 7b: update Custom:Thermal.UValue
      "#81= IFCPROPERTYSINGLEVALUE('UValue',$,IFCREAL(0.18),$);",
      `#80= IFCPROPERTYSET('${guid('PSTC')}',$,'Custom:Thermal',$,(#81));`,
      `#84= IFCRELDEFINESBYPROPERTIES('${guid('RLPC')}',$,$,$,(#70),#80);`,
      // 7c: update georef eastings + add IfcRelAssociatesDocument
      "#120= IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+','LN02',$,$,$);",
      '#121= IFCMAPCONVERSION(#20,#120,2600050.,1200000.,400.,1.,0.,1.);',
      "#130= IFCDOCUMENTREFERENCE('https://example.org/drawings/A1.pdf',$,'A1',$,$);",
      `#131= IFCRELASSOCIATESDOCUMENT('${guid('RDOC')}',$,$,$,(#70),#130);`,
      // 7c: type RepresentationMaps updated (extrusion depth 3. -> 4.5)
      '#140= IFCEXTRUDEDAREASOLID(#60,#21,#62,4.5);',
      "#141= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#140));",
      '#142= IFCREPRESENTATIONMAP(#21,#141);',
      `#143= IFCWALLTYPE('${guid('TYPM')}',$,'Mapped Wall Type',$,$,$,(#142),'tm','Mapped',.STANDARD.);`,
      // 9: new wall carrying a dangling OwnerHistory ref `#25` (declared in `ours`, absent in `theirs`)
      `#75= IFCWALL('${guid('WALD')}',#25,'Wall Dangling',$,$,#50,$,'wd',.STANDARD.);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70,#71,#75),#41);`,
    ]);

    const paths = await writeTriple(dir, base, ours, theirs);
    const res = await runGitMerge({ ...paths, geometry: false });
    expect(res.status).toBe('clean');
    const { store, parsed } = await reopen(res.mergedStep);

    // 7a: opening now voids Wall 2
    const voidRel = [...parsed.instances.values()].find((r) => r.type === 'IFCRELVOIDSELEMENT')!;
    expect(slotRefId(parseStepRecordSlots(voidRel)[4])).toBe(parsed.guidToId.get(guid('WAL2')));
    // 7b: Custom:Thermal preserved (not split into "Custom")
    const w1Psets = extractPropertiesOnDemand(store, parsed.guidToId.get(guid('WAL1'))!);
    expect(w1Psets.find((p) => p.name === 'Custom:Thermal')?.properties.find((p) => p.name === 'UValue')?.value).toBeCloseTo(0.18, 4);
    expect(w1Psets.find((p) => p.name === 'Custom')).toBeUndefined();
    // 7c: BuildingAddress, IfcMapConversion, IfcRelAssociatesDocument, and type RepresentationMaps merged cleanly
    expect(res.mergedStep).toContain("'New Ave'");
    expect(res.mergedStep).toContain('2600050.');
    expect(res.mergedStep).toContain('4.5');
    expect([...parsed.instances.values()].some((r) => r.type === 'IFCRELASSOCIATESDOCUMENT')).toBe(true);
    // 9: Wall Dangling's OwnerHistory ref does NOT silently re-bind onto `ours`'s `#25` (IFCPERSON) or any declared record
    const wallDRec = parsed.instances.get(parsed.guidToId.get(guid('WALD'))!)!;
    const danglingOh = slotRefId(parseStepRecordSlots(wallDRec)[1])!;
    expect(parsed.instances.has(danglingOh)).toBe(false);

    // 7c conflict check: divergent edits to IfcMapConversion report a conflict (never silent drop)
    const oursGeoConflict = base.replace('2600000.', '2600100.');
    const geoConflictPaths = await writeTriple(dir, base, oursGeoConflict, theirs);
    const geoConflictRes = await runGitMerge({ ...geoConflictPaths, geometry: false });
    expect(geoConflictRes.status).toBe('conflict');
    expect(geoConflictRes.conflicts.some((c) => c.componentKey === 'georef')).toBe(true);

    // 7d: duplicate GlobalId in an input file is refused with a named error
    const dupText = wrapStep([
      ...BASE_INFRA,
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCWALL('${guid('DUPW')}',$,'Wall 1',$,$,#50,$,'w1',.STANDARD.);`,
      `#71= IFCWALL('${guid('DUPW')}',$,'Wall 2',$,$,#50,$,'w2',.STANDARD.);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70,#71),#41);`,
    ]);
    const dupPaths = await writeTriple(dir, base, ours, dupText);
    await expect(runGitMerge({ ...dupPaths, geometry: false })).rejects.toBeInstanceOf(GitIfcInputError);
  });
});
