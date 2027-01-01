/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a three-way merge must carry over or report: elements only one side has,
 * records that point AT geometry or materials (colour maps, layers, material
 * properties), contexts, units, predefined property sets, and the one type
 * relation a type object may have.
 */

import { initDiff } from '@ifc-lite/diff';
import { parseStep, type ParsedStep } from '@ifc-lite/export';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runGitMerge, type GitMergeInput } from './index.js';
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
    "FILE_NAME('carry.ifc','2026-01-01',(''),(''),'','','');",
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    ...data,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

/** Project, storey and Wall A (`#70`, tessellated body `#61`). */
const INFRA = [
  `#1= IFCPROJECT('${guid('PROJ')}',$,'Project',$,$,$,$,(#20),#30);`,
  "#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,#23);",
  '#21= IFCAXIS2PLACEMENT3D(#22,$,$);',
  '#22= IFCCARTESIANPOINT((0.,0.,0.));',
  '#23= IFCDIRECTION((0.,1.));',
  '#30= IFCUNITASSIGNMENT((#31,#32));',
  '#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#32= IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
  '#40= IFCLOCALPLACEMENT($,#21);',
  `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
  `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
  '#50= IFCLOCALPLACEMENT(#40,#21);',
];
const WALL_A = [
  '#60= IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.)));',
  '#61= IFCTRIANGULATEDFACESET(#60,$,.T.,((1,3,2),(1,2,4),(2,3,4),(1,4,3)),$);',
  "#62= IFCSHAPEREPRESENTATION(#20,'Body','Tessellation',(#61));",
  '#63= IFCPRODUCTDEFINITIONSHAPE($,$,(#62));',
  `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,#63,'a',.STANDARD.);`,
];
const contained = (...ids: string[]) =>
  `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(${ids.join(',')}),#41);`;
const plainWall = (id: number, tag: string) =>
  `#${id}= IFCWALL('${guid(tag)}',$,'${tag}',$,$,#50,$,'${tag}',.STANDARD.);`;

async function merge(base: string, ours: string, theirs: string, options: Partial<GitMergeInput> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-git-carry-'));
  tempDirs.push(dir);
  const [basePath, oursPath, theirsPath] = ['base', 'ours', 'theirs'].map((name) => join(dir, `${name}.ifc`));
  await writeFile(basePath, base, 'utf-8');
  await writeFile(oursPath, ours, 'utf-8');
  await writeFile(theirsPath, theirs, 'utf-8');
  const result = await runGitMerge({ basePath, oursPath, theirsPath, geometry: false, ...options });
  const parsed = parseStep(result.mergedStep);
  for (const record of parsed.instances.values()) {
    for (const ref of record.body.replace(/'[^']*'/g, '').match(/#\d+/g) ?? []) {
      expect(parsed.instances.has(Number(ref.slice(1))), `${ref} in #${record.id}=${record.type}`).toBe(true);
    }
  }
  return { result, parsed };
}

const ofType = (parsed: ParsedStep, type: string) => [...parsed.instances.values()].filter((r) => r.type === type);
const idOf = (parsed: ParsedStep, tag: string) => parsed.guidToId.get(guid(tag));
const slotsOf = (parsed: ParsedStep, id: number) => parseStepRecordSlots(parsed.instances.get(id)!);

/** Express ids of the shape representation and first item of an element. */
function bodyOf(parsed: ParsedStep, tag: string): { rep: number; item: number } {
  const shape = slotRefId(slotsOf(parsed, idOf(parsed, tag)!)[6])!;
  const rep = slotRefList(slotsOf(parsed, shape)[2])![0];
  return { rep, item: slotRefList(slotsOf(parsed, rep)[3])![0] };
}

describe('git-merge: deleting with --resolve theirs', () => {
  const type = `#55= IFCWALLTYPE('${guid('TYPT')}',$,'Type T',$,$,$,$,'t','T',.STANDARD.);`;
  const base = model([...INFRA, type, plainWall(71, 'WAL1'), contained('#71')]);
  const ours = model([
    ...INFRA, type, plainWall(71, 'WAL1'), plainWall(72, 'WAL2'), plainWall(73, 'WAL3'),
    `#80= IFCRELDEFINESBYTYPE('${guid('RLT1')}',$,$,$,(#72,#73),#55);`,
    contained('#71', '#72', '#73'),
  ]);
  const theirs = model([...INFRA, plainWall(71, 'WAL1'), contained('#71')]);

  it('names every element of ours that uses the deleted type', async () => {
    const { result, parsed } = await merge(base, ours, theirs);
    expect(result.exitCode).toBe(1);
    const conflict = result.conflicts.find((c) => c.globalId === guid('TYPT'));
    expect(conflict?.kind).toBe('modify-vs-delete');
    expect(conflict?.subtree).toEqual([guid('WAL2'), guid('WAL3')]);
    expect(idOf(parsed, 'TYPT')).toBeDefined();
  });

  it('deletes the type and keeps the elements only ours added', async () => {
    const { result, parsed } = await merge(base, ours, theirs, { resolve: 'theirs' });
    expect(result.exitCode).toBe(0);
    expect(idOf(parsed, 'TYPT')).toBeUndefined();
    expect(idOf(parsed, 'WAL2')).toBeDefined();
    expect(idOf(parsed, 'WAL3')).toBeDefined();
    expect(ofType(parsed, 'IFCRELDEFINESBYTYPE')).toHaveLength(0);
    expect(result.warnings.join('\n')).toContain(guid('WAL2'));
    expect(result.warnings.join('\n')).toContain(guid('WAL3'));
  });

  it('still deletes the parts theirs deleted with their host', async () => {
    const opening = [
      `#74= IFCOPENINGELEMENT('${guid('OPN1')}',$,'Opening',$,$,#50,$,$,.OPENING.);`,
      `#75= IFCRELVOIDSELEMENT('${guid('VOD1')}',$,$,$,#72,#74);`,
    ];
    const withHost = model([...INFRA, plainWall(71, 'WAL1'), plainWall(72, 'WAL2'), ...opening, contained('#71', '#72')]);
    const edited = withHost.replace("'WAL2',$,$,#50", "'Edited',$,$,#50");
    const { parsed } = await merge(withHost, edited, theirs, { resolve: 'theirs' });
    expect(idOf(parsed, 'WAL2')).toBeUndefined();
    expect(idOf(parsed, 'OPN1')).toBeUndefined();
  });

  const opening = `#74= IFCOPENINGELEMENT('${guid('OPN1')}',$,'Opening',$,$,#50,$,$,.OPENING.);`;
  const voids = (host: number, id = 75) => `#${id}= IFCRELVOIDSELEMENT('${guid(`VOD${id}`)}',$,$,$,#${host},#74);`;
  const projection = `#78= IFCPROJECTIONELEMENT('${guid('PRJ1')}',$,'Projection',$,$,#50,$,$,.NOTDEFINED.);`;
  const projects = (host: number) => `#79= IFCRELPROJECTSELEMENT('${guid('PRR1')}',$,$,$,#${host},#78);`;
  const twoWalls = model([...INFRA, plainWall(71, 'WAL1'), plainWall(72, 'WAL2'), contained('#71', '#72')]);

  it('deletes an opening only ours added with its host and keeps the door', async () => {
    const added = model([
      ...INFRA, plainWall(71, 'WAL1'), plainWall(72, 'WAL2'), opening, voids(72),
      `#76= IFCDOOR('${guid('DOR1')}',$,'Door',$,$,#50,$,$,2.,1.,.DOOR.,.SINGLE_SWING_LEFT.,$);`,
      `#77= IFCRELFILLSELEMENT('${guid('FIL1')}',$,$,$,#74,#76);`,
      contained('#71', '#72', '#76'),
    ]);
    const { result, parsed } = await merge(twoWalls, added, theirs, { resolve: 'theirs' });
    expect(result.exitCode).toBe(0);
    expect(idOf(parsed, 'WAL2')).toBeUndefined();
    expect(idOf(parsed, 'OPN1')).toBeUndefined();
    expect(idOf(parsed, 'DOR1')).toBeDefined();
    expect(ofType(parsed, 'IFCRELVOIDSELEMENT')).toHaveLength(0);
    expect(ofType(parsed, 'IFCRELFILLSELEMENT')).toHaveLength(0);
    const warnings = result.warnings.join('\n');
    expect(warnings).toContain(`together with ${guid('OPN1')}`);
    expect(warnings).toContain(`kept ${guid('DOR1')}`);
  });

  it('treats a projection only ours added like an opening', async () => {
    const added = model([
      ...INFRA, plainWall(71, 'WAL1'), plainWall(72, 'WAL2'), projection, projects(72), contained('#71', '#72'),
    ]);
    const open = await merge(twoWalls, added, theirs);
    expect(open.result.exitCode).toBe(1);
    expect(open.result.conflicts.find((c) => c.globalId === guid('WAL2'))?.subtree).toEqual([guid('PRJ1')]);
    expect(ofType(open.parsed, 'IFCRELPROJECTSELEMENT')).toHaveLength(1);

    const { result, parsed } = await merge(twoWalls, added, theirs, { resolve: 'theirs' });
    expect(result.exitCode).toBe(0);
    expect(idOf(parsed, 'WAL2')).toBeUndefined();
    expect(idOf(parsed, 'PRJ1')).toBeUndefined();
    expect(ofType(parsed, 'IFCRELPROJECTSELEMENT')).toHaveLength(0);
    expect(result.warnings.join('\n')).toContain(`together with ${guid('PRJ1')}`);
  });

  it('merges a host that theirs deleted with its projection, and a projection theirs added', async () => {
    const withProjection = model([
      ...INFRA, plainWall(71, 'WAL1'), plainWall(72, 'WAL2'), projection, projects(72), contained('#71', '#72'),
    ]);
    const renamed = (text: string) => text.replace("'Level 1'", "'Ground'");
    const removed = await merge(withProjection, renamed(withProjection), theirs);
    expect(removed.result.exitCode).toBe(0);
    expect(idOf(removed.parsed, 'WAL2')).toBeUndefined();
    expect(idOf(removed.parsed, 'PRJ1')).toBeUndefined();

    const { result, parsed } = await merge(twoWalls, renamed(twoWalls), withProjection);
    expect(result.exitCode).toBe(0);
    const [rel] = ofType(parsed, 'IFCRELPROJECTSELEMENT');
    expect(slotRefId(parseStepRecordSlots(rel)[4])).toBe(idOf(parsed, 'WAL2'));
    expect(slotRefId(parseStepRecordSlots(rel)[5])).toBe(idOf(parsed, 'PRJ1'));
  });

  it('keeps an opening that theirs has on a surviving wall', async () => {
    const on = (host: number) => model([
      ...INFRA, plainWall(71, 'WAL1'), plainWall(72, 'WAL2'), opening, voids(host), contained('#71', '#72'),
    ]);
    const onlyFirst = model([...INFRA, plainWall(71, 'WAL1'), opening, voids(71), contained('#71')]);
    // Ours moved it to the wall theirs deleted; then theirs moved it off the wall it deleted.
    for (const [base, ours] of [[on(71), on(72)], [on(72), on(72).replace("'Level 1'", "'Ground'")]]) {
      const { parsed } = await merge(base, ours, onlyFirst, { resolve: 'theirs' });
      expect(idOf(parsed, 'WAL2')).toBeUndefined();
      const rels = ofType(parsed, 'IFCRELVOIDSELEMENT');
      expect(rels).toHaveLength(1);
      expect(slotRefId(parseStepRecordSlots(rels[0])[4])).toBe(idOf(parsed, 'WAL1'));
      expect(slotRefId(parseStepRecordSlots(rels[0])[5])).toBe(idOf(parsed, 'OPN1'));
    }
  });
});

describe('git-merge: one type relation per type', () => {
  it('adds a wall of theirs to the relation the type already has', async () => {
    const lines = (walls: number[], extra: string[] = []) => model([
      ...INFRA,
      `#55= IFCWALLTYPE('${guid('TYPT')}',$,'Type T',$,$,$,$,'t','T',.STANDARD.);`,
      plainWall(71, 'WAL1'), ...extra,
      `#80= IFCRELDEFINESBYTYPE('${guid('RLT1')}',$,$,$,(${walls.map((w) => `#${w}`).join(',')}),#55);`,
      contained(...walls.map((w) => `#${w}`)),
    ]);
    const base = lines([71]);
    const { result, parsed } = await merge(base, base.replace("'Level 1'", "'Ground'"), lines([71, 72], [plainWall(72, 'WAL2')]));
    expect(result.exitCode).toBe(0);
    const rels = ofType(parsed, 'IFCRELDEFINESBYTYPE');
    expect(rels).toHaveLength(1);
    const related = slotRefList(parseStepRecordSlots(rels[0])[4])!;
    expect(related.sort()).toEqual([idOf(parsed, 'WAL1'), idOf(parsed, 'WAL2')].sort());
  });
});

const wallB = (name = 'Wall B') => `#170= IFCWALL('${guid('WALB')}',$,'${name}',$,$,#50,$,'b',.STANDARD.);`;

describe('git-merge: records that point at geometry or materials', () => {
  const DESCRIBED = [
    ...INFRA, ...WALL_A,
    '#100= IFCCOLOURRGBLIST(((1.,0.,0.),(0.,1.,0.)));',
    '#101= IFCINDEXEDCOLOURMAP(#61,$,#100,(1,2,1,2));',
    "#102= IFCIMAGETEXTURE(.T.,.T.,$,$,$,'brick.png');",
    '#103= IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));',
    '#104= IFCINDEXEDTRIANGLETEXTUREMAP((#102),#61,#103,((1,2,3),(1,2,3),(1,2,3),(1,2,3)));',
    "#105= IFCSHAPEASPECT((#62),'Core',$,.T.,#63);",
    "#110= IFCMATERIAL('Mix',$,$);",
    "#111= IFCMATERIAL('Cement',$,$);",
    "#112= IFCMATERIALRELATIONSHIP($,$,#110,(#111),$);",
    `#113= IFCRELASSOCIATESMATERIAL('${guid('RMAT')}',$,$,$,(#70),#110);`,
  ];

  it('keeps colour maps, texture maps, shape aspects and material relationships of untouched elements', async () => {
    const base = model([...DESCRIBED, wallB(), contained('#70', '#170')]);
    const { result, parsed } = await merge(
      base, base.replace("'Level 1'", "'Ground'"), base.replace("'Wall B'", "'Wall B2'"));
    expect(result.exitCode).toBe(0);
    const { item } = bodyOf(parsed, 'WALA');
    expect(slotRefId(parseStepRecordSlots(ofType(parsed, 'IFCINDEXEDCOLOURMAP')[0])[0])).toBe(item);
    expect(slotRefId(parseStepRecordSlots(ofType(parsed, 'IFCINDEXEDTRIANGLETEXTUREMAP')[0])[1])).toBe(item);
    expect(ofType(parsed, 'IFCSHAPEASPECT')).toHaveLength(1);
    expect(ofType(parsed, 'IFCMATERIALRELATIONSHIP')).toHaveLength(1);
    expect(ofType(parsed, 'IFCMATERIAL')).toHaveLength(2);
    expect(parsed.instances.size).toBe(parseStep(base).instances.size);
  });

  it('keeps an IFC2X3 document relationship', async () => {
    const base = model([
      ...INFRA, plainWall(70, 'WALA').replace(',.STANDARD.', ''), plainWall(170, 'WALB').replace(',.STANDARD.', ''),
      "#120= IFCDOCUMENTINFORMATION('D1','Spec',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);",
      "#121= IFCDOCUMENTINFORMATION('D2','Annex',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);",
      "#122= IFCDOCUMENTINFORMATIONRELATIONSHIP(#120,(#121),'annex');",
      `#123= IFCRELASSOCIATESDOCUMENT('${guid('RDOC')}',$,$,$,(#70),#120);`,
      contained('#70', '#170'),
    ], 'IFC2X3');
    const { result, parsed } = await merge(
      base, base.replace("'Level 1'", "'Ground'"), base.replace("$,'WALB',", "$,'Wall B2',"));
    expect(result.exitCode).toBe(0);
    expect(ofType(parsed, 'IFCDOCUMENTINFORMATIONRELATIONSHIP')).toHaveLength(1);
    expect(ofType(parsed, 'IFCDOCUMENTINFORMATION')).toHaveLength(2);
  });

  it('still removes the geometry a merge replaced, with what described it', async () => {
    const base = model([...DESCRIBED, wallB(), contained('#70', '#170')]);
    const theirs = base.replace('(0.,0.,1.)))', '(0.,0.,2.)))');
    const { result, parsed } = await merge(base, base.replace("'Level 1'", "'Ground'"), theirs);
    expect(result.exitCode).toBe(0);
    expect(ofType(parsed, 'IFCTRIANGULATEDFACESET')).toHaveLength(1);
    expect(ofType(parsed, 'IFCINDEXEDCOLOURMAP')).toHaveLength(1);
    expect(ofType(parsed, 'IFCSHAPEASPECT')).toHaveLength(1);
    expect(slotRefId(parseStepRecordSlots(ofType(parsed, 'IFCINDEXEDCOLOURMAP')[0])[0])).toBe(bodyOf(parsed, 'WALA').item);
  });

  it('brings the colour map, material colour and material properties of a wall theirs added', async () => {
    const base = model([...INFRA, wallB(), contained('#170')]);
    const theirs = model([
      ...INFRA, ...WALL_A, wallB(),
      '#100= IFCCOLOURRGBLIST(((1.,0.,0.),(0.,1.,0.)));',
      '#101= IFCINDEXEDCOLOURMAP(#61,$,#100,(1,2,1,2));',
      "#110= IFCMATERIAL('Brick',$,$);",
      `#113= IFCRELASSOCIATESMATERIAL('${guid('RMAT')}',$,$,$,(#70),#110);`,
      '#114= IFCCOLOURRGB($,0.8,0.2,0.1);',
      '#115= IFCSURFACESTYLESHADING(#114,$);',
      "#116= IFCSURFACESTYLE('Red',.BOTH.,(#115));",
      '#117= IFCSTYLEDITEM($,(#116),$);',
      "#118= IFCSTYLEDREPRESENTATION(#20,'Style','Material',(#117));",
      '#119= IFCMATERIALDEFINITIONREPRESENTATION($,$,(#118),#110);',
      "#120= IFCPROPERTYSINGLEVALUE('MassDensity',$,IFCREAL(1800.),$);",
      "#121= IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#120),#110);",
      contained('#70', '#170'),
    ]);
    const { result, parsed } = await merge(base, base.replace("'Wall B'", "'Wall B2'"), theirs);
    expect(result.exitCode).toBe(0);
    expect(slotRefId(parseStepRecordSlots(ofType(parsed, 'IFCINDEXEDCOLOURMAP')[0])[0])).toBe(bodyOf(parsed, 'WALA').item);
    const materials = ofType(parsed, 'IFCMATERIAL');
    expect(materials).toHaveLength(1);
    expect(slotRefId(parseStepRecordSlots(ofType(parsed, 'IFCMATERIALDEFINITIONREPRESENTATION')[0])[3])).toBe(materials[0].id);
    expect(slotRefId(parseStepRecordSlots(ofType(parsed, 'IFCMATERIALPROPERTIES')[0])[3])).toBe(materials[0].id);
  });

  it('puts existing and added elements of theirs on the layer ours already has', async () => {
    const layer = (...members: string[]) => `#130= IFCPRESENTATIONLAYERASSIGNMENT('A-WALL',$,(${members.join(',')}),$);`;
    const second = (id: number, tag: string) => [
      `#${id}= IFCTRIANGULATEDFACESET(#60,$,.T.,((1,3,2),(1,2,4)),$);`,
      `#${id + 1}= IFCSHAPEREPRESENTATION(#20,'Body','Tessellation',(#${id}));`,
      `#${id + 2}= IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 1}));`,
      `#${id + 3}= IFCWALL('${guid(tag)}',$,'${tag}',$,$,#50,#${id + 2},'${tag}',.STANDARD.);`,
    ];
    const base = model([...INFRA, ...WALL_A, ...second(200, 'WALC'), layer('#62'), contained('#70', '#203')]);
    const theirs = model([
      ...INFRA, ...WALL_A, ...second(200, 'WALC'), ...second(210, 'WALD'),
      layer('#62', '#201', '#211'), contained('#70', '#203', '#213'),
    ]);
    const { result, parsed } = await merge(base, base.replace("'Level 1'", "'Ground'"), theirs);
    expect(result.exitCode).toBe(0);
    const layers = ofType(parsed, 'IFCPRESENTATIONLAYERASSIGNMENT');
    expect(layers).toHaveLength(1);
    const members = slotRefList(parseStepRecordSlots(layers[0])[2])!;
    expect([...members].sort()).toEqual(['WALA', 'WALC', 'WALD'].map((tag) => bodyOf(parsed, tag).rep).sort());
  });

  it('takes over or reports a record no element uses', async () => {
    const stray = (name: string) => `#140= IFCMATERIALLIST((#141));\n#141= IFCMATERIAL('${name}',$,$);`;
    const base = model([...INFRA, wallB(), stray('Old'), contained('#170')]);
    const theirs = base.replace("'Old'", "'New'");
    const taken = await merge(base, base.replace("'Wall B'", "'Wall B2'"), theirs);
    expect(taken.result.exitCode).toBe(0);
    expect(ofType(taken.parsed, 'IFCMATERIAL').map((r) => r.body)).toEqual(["'New',$,$"]);
    const both = await merge(base, base.replace("'Old'", "'Other'"), theirs);
    expect(both.result.exitCode).toBe(1);
    expect(both.result.conflicts.map((c) => c.componentKey)).toEqual(['records:IFCMATERIALLIST']);
  });
});

describe('git-merge: contexts, units and predefined property sets', () => {
  const base = model([...INFRA, ...WALL_A, wallB(), contained('#70', '#170')]);
  const ours = base.replace("'Wall B'", "'Wall B2'");

  it('takes a changed true north and precision, and keeps all geometry on that context', async () => {
    const theirs = base.replace('IFCDIRECTION((0.,1.))', 'IFCDIRECTION((0.6,0.8))').replace("'Model',3,1.E-5", "'Model',3,1.E-6");
    const { result, parsed } = await merge(base, ours, theirs);
    expect(result.exitCode).toBe(0);
    const contexts = ofType(parsed, 'IFCGEOMETRICREPRESENTATIONCONTEXT');
    expect(contexts).toHaveLength(1);
    const slots = parseStepRecordSlots(contexts[0]);
    expect(slots[3]).toBe('1.E-6');
    expect(parsed.instances.get(slotRefId(slots[5])!)!.body).toBe('(0.6,0.8)');
    expect(slotRefId(slotsOf(parsed, bodyOf(parsed, 'WALA').rep)[0])).toBe(contexts[0].id);
  });

  it('reports a context both sides changed, and takes theirs on --resolve theirs', async () => {
    const oursNorth = ours.replace('IFCDIRECTION((0.,1.))', 'IFCDIRECTION((1.,0.))');
    const theirs = base.replace('IFCDIRECTION((0.,1.))', 'IFCDIRECTION((0.6,0.8))');
    const conflict = await merge(base, oursNorth, theirs);
    expect(conflict.result.exitCode).toBe(1);
    expect(conflict.result.conflicts.map((c) => c.componentKey)).toEqual(['context:ctx:|Model']);
    const resolved = await merge(base, oursNorth, theirs, { resolve: 'theirs' });
    expect(resolved.result.exitCode).toBe(0);
    expect(resolved.result.mergedStep).toContain('(0.6,0.8)');
  });

  it('lists a context theirs added in the project', async () => {
    const theirs = base.replace('(#20),#30);', '(#20,#24),#30);')
      .replace('#30= IFCUNIT', "#24= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,#21,$);\n#30= IFCUNIT");
    const { result, parsed } = await merge(base, ours, theirs);
    expect(result.exitCode).toBe(0);
    const listed = slotRefList(slotsOf(parsed, idOf(parsed, 'PROJ')!)[7])!;
    expect([...listed].sort()).toEqual(ofType(parsed, 'IFCGEOMETRICREPRESENTATIONCONTEXT').map((r) => r.id).sort());
    expect(listed).toHaveLength(2);
  });

  it('refuses a merge when theirs changed the area unit', async () => {
    const theirs = base.replace('.AREAUNIT.,$,.SQUARE_METRE.', '.AREAUNIT.,.CENTI.,.SQUARE_METRE.');
    await expect(merge(base, ours, theirs)).rejects.toMatchObject({ name: 'GitIfcInputError', code: 'unit-mismatch' });
  });

  it('refuses a merge when two later projects of the file traded their units (#14634)', async () => {
    const second = [
      `#201= IFCPROJECT('${guid('PRJ2')}',$,'Second',$,$,$,$,$,#230);`,
      '#230= IFCUNITASSIGNMENT((#231,#32));',
      '#231= IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      `#301= IFCPROJECT('${guid('PRJ3')}',$,'Third',$,$,$,$,$,#330);`,
      '#330= IFCUNITASSIGNMENT((#331,#32));',
      '#331= IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);',
    ];
    const two = model([...INFRA, ...WALL_A, wallB(), ...second, contained('#70', '#170')]);
    const edited = two.replace("'Wall B'", "'Wall B2'");
    expect((await merge(two, edited, two)).result.exitCode).toBe(0);
    const traded = two.replace("'Second',$,$,$,$,$,#230);", "'Second',$,$,$,$,$,#330);").replace("'Third',$,$,$,$,$,#330);", "'Third',$,$,$,$,$,#230);");
    expect(traded).not.toBe(two);
    await expect(merge(two, edited, traded)).rejects.toMatchObject({ name: 'GitIfcInputError', code: 'unit-mismatch' });
  });

  const door = (id: number, tag: string) => `#${id}= IFCDOOR('${guid(tag)}',$,'${tag}',$,$,#50,$,'${tag}',2.1,0.9,.DOOR.,$,$);`;
  const lining = (id: number, tag: string, depth: string) =>
    `#${id}= IFCDOORLININGPROPERTIES('${guid(tag)}',$,$,$,${depth},0.05,$,$,$,$,$,$,$,$,$,$,$);`;
  const defines = (id: number, tag: string, doors: string, set: string) =>
    `#${id}= IFCRELDEFINESBYPROPERTIES('${guid(tag)}',$,$,$,(${doors}),${set});`;
  const depthOf = (parsed: ParsedStep, tag: string): string[] => ofType(parsed, 'IFCRELDEFINESBYPROPERTIES')
    .map((r) => parseStepRecordSlots(r))
    .filter((slots) => slotRefList(slots[4])!.includes(idOf(parsed, tag)!))
    .map((slots) => slotsOf(parsed, slotRefId(slots[5])!)[4]);

  it('takes edited door lining properties, also for a door theirs added', async () => {
    const doorType = "#160= IFCDOORTYPE('" + guid('DTYP') + "',$,'Door type',$,$,(#161),$,'dt',$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);";
    const withDoor = model([
      ...INFRA, wallB(), door(150, 'DOR1'), lining(151, 'LIN1', '0.1'), defines(152, 'RDP1', '#150', '#151'),
      doorType, lining(161, 'LINT', '0.1'), contained('#170', '#150'),
    ]);
    const theirs = model([
      ...INFRA, wallB(), door(150, 'DOR1'), lining(151, 'LIN1', '0.2'), defines(152, 'RDP1', '#150', '#151'),
      door(153, 'DOR2'), lining(154, 'LIN2', '0.3'), defines(155, 'RDP2', '#153', '#154'),
      doorType, lining(161, 'LINT', '0.4'), contained('#170', '#150', '#153'),
    ]);
    const { result, parsed } = await merge(withDoor, withDoor.replace("'Wall B'", "'Wall B2'"), theirs);
    expect(result.exitCode).toBe(0);
    expect(depthOf(parsed, 'DOR1')).toEqual(['0.2']);
    expect(depthOf(parsed, 'DOR2')).toEqual(['0.3']);
    const typeSets = slotRefList(slotsOf(parsed, idOf(parsed, 'DTYP')!)[5])!;
    expect(typeSets.map((id) => slotsOf(parsed, id)[4])).toEqual(['0.4']);
    expect(ofType(parsed, 'IFCDOORLININGPROPERTIES')).toHaveLength(3);
  });

  it('leaves the other door alone when a shared set changes for one', async () => {
    const shared = (extra: string[], rel: string[]) =>
      model([...INFRA, door(150, 'DOR1'), door(156, 'DOR2'), lining(151, 'LIN1', '0.1'), ...extra, ...rel, contained('#150', '#156')]);
    const start = shared([], [defines(152, 'RDP1', '#150,#156', '#151')]);
    const theirs = shared([lining(154, 'LIN2', '0.3')], [defines(152, 'RDP1', '#156', '#151'), defines(155, 'RDP2', '#150', '#154')]);
    const { result, parsed } = await merge(start, start.replace("'Level 1'", "'Ground'"), theirs);
    expect(result.exitCode).toBe(0);
    expect(depthOf(parsed, 'DOR1')).toEqual(['0.3']);
    expect(depthOf(parsed, 'DOR2')).toEqual(['0.1']);
  });

  it('preserves raw Latin-1 STEP bytes across fast-path and three-way merges and refuses mixed UTF-8/Latin-1', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-git-latin1-'));
    tempDirs.push(dir);
    const toLatin1 = (s: string) => Buffer.from(s, 'latin1');
    const latinBase = toLatin1(base.replace("'Wall B'", "'Wand S\u00fcd'"));
    const latinOurs = toLatin1(base.replace("'Wall B'", "'Wand S\u00fcd'").replace("'Level 1'", "'Erdgeschoss'"));
    const latinTheirs = toLatin1(base.replace("'Wall B'", "'Wand S\u00fcd'").replace("'Wall A'", "'Wand Nord-\u00dc'"));

    // Fast path (theirs === base): raw 0xfc must not be corrupted into UTF-8 U+FFFD (ef bf bd).
    const fastPaths = { basePath: join(dir, 'f-b.ifc'), oursPath: join(dir, 'f-o.ifc'), theirsPath: join(dir, 'f-t.ifc') };
    await writeFile(fastPaths.basePath, latinBase);
    await writeFile(fastPaths.oursPath, latinOurs);
    await writeFile(fastPaths.theirsPath, latinBase);
    const fastRes = await runGitMerge({ ...fastPaths, geometry: false });
    expect(fastRes.exitCode).toBe(0);
    const fastOut = Buffer.from(fastRes.mergedStep, fastRes.encoding);
    expect(fastOut.includes(Buffer.from([0xef, 0xbf, 0xbd]))).toBe(false);
    expect(fastOut.includes(Buffer.from('Wand S\xfcd', 'latin1'))).toBe(true);

    // Full three-way merge with Latin-1 on all three sides.
    const mergePaths = { basePath: join(dir, 'm-b.ifc'), oursPath: join(dir, 'm-o.ifc'), theirsPath: join(dir, 'm-t.ifc') };
    await writeFile(mergePaths.basePath, latinBase);
    await writeFile(mergePaths.oursPath, latinOurs);
    await writeFile(mergePaths.theirsPath, latinTheirs);
    const mergeRes = await runGitMerge({ ...mergePaths, geometry: false });
    expect(mergeRes.exitCode).toBe(0);
    const mergeOut = Buffer.from(mergeRes.mergedStep, mergeRes.encoding);
    expect(mergeOut.includes(Buffer.from([0xef, 0xbf, 0xbd]))).toBe(false);
    expect(mergeOut.includes(Buffer.from('Wand S\xfcd', 'latin1'))).toBe(true);
    expect(mergeOut.includes(Buffer.from('Wand Nord-\xdc', 'latin1'))).toBe(true);
    expect(mergeOut.includes(Buffer.from('Erdgeschoss', 'latin1'))).toBe(true);

    // Mixed UTF-8 (ours) and raw Latin-1 (theirs) on diverged branches must refuse with exit code 2.
    const mixedPaths = { basePath: join(dir, 'x-b.ifc'), oursPath: join(dir, 'x-o.ifc'), theirsPath: join(dir, 'x-t.ifc') };
    await writeFile(mixedPaths.basePath, Buffer.from(base, 'utf-8'));
    await writeFile(mixedPaths.oursPath, Buffer.from(base.replace("'Wall B'", "'Wand S\u00fcd'"), 'utf-8'));
    await writeFile(mixedPaths.theirsPath, toLatin1(base.replace("'Wall A'", "'Wand Nord-\u00dc'")));
    await expect(runGitMerge({ ...mixedPaths, geometry: false })).rejects.toMatchObject({
      name: 'GitIfcInputError',
      code: 'encoding-mismatch',
      exitCode: 2,
    });
  });

  it('merges and conflicts on property/quantity set Description, MethodOfMeasurement, and preserves new set GlobalId', async () => {
    const psetBase = model([
      ...INFRA, ...WALL_A, wallB(), contained('#70', '#170'),
      "#81= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);",
      `#80= IFCPROPERTYSET('${guid('PSTA')}',$,'Pset_WallCommon','Base Pset Desc',(#81));`,
      `#84= IFCRELDEFINESBYPROPERTIES('${guid('RLPA')}',$,$,$,(#70),#80);`,
      "#91= IFCQUANTITYLENGTH('Length',$,$,2.0,$);",
      `#90= IFCELEMENTQUANTITY('${guid('QSTA')}',$,'Qto_WallBaseQuantities','Base Qto Desc','BaseMethod',(#91));`,
      `#94= IFCRELDEFINESBYPROPERTIES('${guid('RLQA')}',$,$,$,(#70),#90);`,
    ]);
    const psetOurs = psetBase.replace("'Wall B'", "'Wall B Ours'");
    const psetTheirs = psetBase
      .replace("'Base Pset Desc'", "'Theirs Pset Desc'")
      .replace("'Base Qto Desc'", "'Theirs Qto Desc'")
      .replace("'BaseMethod'", "'DIN 277'");

    // One-sided edit to set own attributes must be carried over cleanly.
    const oneSided = await merge(psetBase, psetOurs, psetTheirs);
    expect(oneSided.result.exitCode).toBe(0);
    const mergedPset = ofType(oneSided.parsed, 'IFCPROPERTYSET').find((r) => parseStepRecordSlots(r)[2] === "'Pset_WallCommon'")!;
    expect(parseStepRecordSlots(mergedPset)[3]).toBe("'Theirs Pset Desc'");
    const mergedQset = ofType(oneSided.parsed, 'IFCELEMENTQUANTITY').find((r) => parseStepRecordSlots(r)[2] === "'Qto_WallBaseQuantities'")!;
    expect(parseStepRecordSlots(mergedQset)[3]).toBe("'Theirs Qto Desc'");
    expect(parseStepRecordSlots(mergedQset)[4]).toBe("'DIN 277'");

    // Divergent edit to set own attributes must report explicit conflicts (and apply theirs on --resolve theirs).
    const psetOursConflict = psetBase
      .replace("'Base Pset Desc'", "'Ours Pset Desc'")
      .replace("'BaseMethod'", "'SIA 416'");
    const conflict = await merge(psetBase, psetOursConflict, psetTheirs);
    expect(conflict.result.exitCode).toBe(1);
    expect(conflict.result.conflicts.map((c) => c.componentKey)).toContain('pset-attr:Pset_WallCommon:Description');
    expect(conflict.result.conflicts.map((c) => c.componentKey)).toContain('qset-attr:Qto_WallBaseQuantities:MethodOfMeasurement');

    const resolved = await merge(psetBase, psetOursConflict, psetTheirs, { resolve: 'theirs' });
    expect(resolved.result.exitCode).toBe(0);
    const resPset = ofType(resolved.parsed, 'IFCPROPERTYSET').find((r) => parseStepRecordSlots(r)[2] === "'Pset_WallCommon'")!;
    expect(parseStepRecordSlots(resPset)[3]).toBe("'Theirs Pset Desc'");
    const resQset = ofType(resolved.parsed, 'IFCELEMENTQUANTITY').find((r) => parseStepRecordSlots(r)[2] === "'Qto_WallBaseQuantities'")!;
    expect(parseStepRecordSlots(resQset)[4]).toBe("'DIN 277'");

    // Brand-new set added by theirs preserves its GlobalId, Description, and MethodOfMeasurement.
    const newSetGuidP = guid('NEWP');
    const newSetGuidQ = guid('NEWQ');
    const theirsAddedSets = model([
      ...INFRA, ...WALL_A, wallB(), contained('#70', '#170'),
      "#201= IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('55dB'),$);",
      `#200= IFCPROPERTYSET('${newSetGuidP}',$,'Pset_Acoustic','Acoustic Spec',(#201));`,
      `#204= IFCRELDEFINESBYPROPERTIES('${guid('RLNP')}',$,$,$,(#70),#200);`,
      "#211= IFCQUANTITYAREA('NetSideArea',$,$,6.0,$);",
      `#210= IFCELEMENTQUANTITY('${newSetGuidQ}',$,'Qto_Acoustic','Area Qto','ISO 123',(#211));`,
      `#214= IFCRELDEFINESBYPROPERTIES('${guid('RLNQ')}',$,$,$,(#70),#210);`,
    ]);
    const addedRes = await merge(base, ours, theirsAddedSets);
    expect(addedRes.result.exitCode).toBe(0);
    const addedPset = ofType(addedRes.parsed, 'IFCPROPERTYSET').find((r) => parseStepRecordSlots(r)[2] === "'Pset_Acoustic'")!;
    expect(parseStepRecordSlots(addedPset)[0]).toBe(`'${newSetGuidP}'`);
    expect(parseStepRecordSlots(addedPset)[3]).toBe("'Acoustic Spec'");
    const addedQset = ofType(addedRes.parsed, 'IFCELEMENTQUANTITY').find((r) => parseStepRecordSlots(r)[2] === "'Qto_Acoustic'")!;
    expect(parseStepRecordSlots(addedQset)[0]).toBe(`'${newSetGuidQ}'`);
    expect(parseStepRecordSlots(addedQset)[3]).toBe("'Area Qto'");
    expect(parseStepRecordSlots(addedQset)[4]).toBe("'ISO 123'");
  });

  it('does not resurrect an element deleted in ours when theirs adds an unindexed relation to it, even with --resolve theirs', async () => {
    const oursDeletedB = model([...INFRA, ...WALL_A, contained('#70')]);
    const theirsAddedDocOnB = model([
      ...INFRA, ...WALL_A, wallB(), contained('#70', '#170'),
      "#230= IFCDOCUMENTREFERENCE('https://example.org/spec.pdf',$,'Spec',$,$);",
      `#231= IFCRELASSOCIATESDOCUMENT('${guid('RDOC')}',$,$,$,(#170),#230);`,
    ]);

    const defaultMerge = await merge(base, oursDeletedB, theirsAddedDocOnB);
    expect(defaultMerge.result.exitCode).toBe(1);
    expect(defaultMerge.result.conflicts.map((c) => c.componentKey)).toContain(`rel:IFCRELASSOCIATESDOCUMENT:${guid('RDOC')}`);
    expect(idOf(defaultMerge.parsed, 'WALB')).toBeUndefined();

    // `--resolve theirs` must not resurrect Wall B as an uncontained orphan with exit 0.
    const resolveTheirs = await merge(base, oursDeletedB, theirsAddedDocOnB, { resolve: 'theirs' });
    expect(resolveTheirs.result.exitCode).toBe(1);
    expect(resolveTheirs.result.conflicts.map((c) => c.componentKey)).toContain(`rel:IFCRELASSOCIATESDOCUMENT:${guid('RDOC')}`);
    expect(idOf(resolveTheirs.parsed, 'WALB')).toBeUndefined();

    // `--resolve ours` cleanly keeps Wall B deleted.
    const resolveOurs = await merge(base, oursDeletedB, theirsAddedDocOnB, { resolve: 'ours' });
    expect(resolveOurs.result.exitCode).toBe(0);
    expect(idOf(resolveOurs.parsed, 'WALB')).toBeUndefined();
    expect(ofType(resolveOurs.parsed, 'IFCRELASSOCIATESDOCUMENT')).toHaveLength(0);
  });

  it('keeps blocked additions out when --resolve ours chooses a deleted storey (r5056088805)', async () => {
    const storey2 = `#42= IFCBUILDINGSTOREY('${guid('STR2')}',$,'Level 2',$,$,#40,$,$,.ELEMENT.,3.);`;
    const agg2 = `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41,#42));`;
    const base2 = model([...INFRA.filter((l) => !l.startsWith('#43=')), storey2, agg2, ...WALL_A, contained('#70')]);
    const oursDeletedS2 = model([...INFRA, ...WALL_A, contained('#70')]);
    const theirsAddedWallInS2 = model([
      ...INFRA.filter((l) => !l.startsWith('#43=')),
      storey2, agg2, ...WALL_A, plainWall(175, 'WAL2'),
      contained('#70'),
      `#91= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT2')}',$,$,$,(#175),#42);`,
    ]);

    const unresolved = await merge(base2, oursDeletedS2, theirsAddedWallInS2);
    expect(unresolved.result.exitCode).toBe(1);
    expect(idOf(unresolved.parsed, 'WAL2')).toBeUndefined();

    // `--resolve ours` keeps Level 2 deleted and MUST NOT emit orphan Wall 2 without its container.
    const resolveOurs = await merge(base2, oursDeletedS2, theirsAddedWallInS2, { resolve: 'ours' });
    expect(resolveOurs.result.exitCode).toBe(0);
    expect(idOf(resolveOurs.parsed, 'STR2')).toBeUndefined();
    expect(idOf(resolveOurs.parsed, 'WAL2')).toBeUndefined();
  });

  it('does not bind a dangling reference in ours onto a newly allocated copied record (r5056088819)', async () => {
    // Wall A in ours holds a dangling OwnerHistory ref `#171` (exact maxDeclaredId + 1).
    const danglingOurs = base.replace(
      `#70= IFCWALL('${guid('WALA')}',$,`,
      `#70= IFCWALL('${guid('WALA')}',#171,`,
    );
    // Theirs adds Wall C with normal records so allocator runs.
    const theirsAddedC = model([...INFRA, ...WALL_A, wallB(), plainWall(175, 'WALC'), contained('#70', '#170', '#175')]);
    const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-git-dangling-'));
    tempDirs.push(dir);
    const [basePath, oursPath, theirsPath] = ['b', 'o', 't'].map((n) => join(dir, `${n}.ifc`));
    await writeFile(basePath, base, 'utf-8');
    await writeFile(oursPath, danglingOurs, 'utf-8');
    await writeFile(theirsPath, theirsAddedC, 'utf-8');

    const res = await runGitMerge({ basePath, oursPath, theirsPath, geometry: false });
    expect(res.exitCode).toBe(0);
    const parsed = parseStep(res.mergedStep);
    const wallARec = parsed.instances.get(idOf(parsed, 'WALA')!)!;
    const ohRef = slotRefId(parseStepRecordSlots(wallARec)[1])!;
    // `#999` must remain unallocated/dangling, NEVER silently bound to a copied record from theirs.
    expect(parsed.instances.has(ohRef)).toBe(false);
  });

  it('distinguishes colon-containing set and property names with structured keys (r5056088822)', async () => {
    const colonBase = model([
      ...INFRA, ...WALL_A, wallB(), contained('#70', '#170'),
      "#81= IFCPROPERTYSINGLEVALUE('C',$,IFCLABEL('v1'),$);",
      `#80= IFCPROPERTYSET('${guid('PST1')}',$,'A:B',$,(#81));`,
      `#84= IFCRELDEFINESBYPROPERTIES('${guid('RLP1')}',$,$,$,(#70),#80);`,
      "#86= IFCPROPERTYSINGLEVALUE('B:C',$,IFCLABEL('v2'),$);",
      `#85= IFCPROPERTYSET('${guid('PST2')}',$,'A',$,(#86));`,
      `#89= IFCRELDEFINESBYPROPERTIES('${guid('RLP2')}',$,$,$,(#70),#85);`,
    ]);
    // Ours edits `A` -> `B:C`; theirs edits `A:B` -> `C`. With flat `:` keys these collided.
    const colonOurs = colonBase.replace("IFCLABEL('v2')", "IFCLABEL('v2-ours')");
    const colonTheirs = colonBase.replace("IFCLABEL('v1')", "IFCLABEL('v1-theirs')");

    const merged = await merge(colonBase, colonOurs, colonTheirs);
    expect(merged.result.exitCode).toBe(0);
    const psetAB = ofType(merged.parsed, 'IFCPROPERTYSET').find((r) => parseStepRecordSlots(r)[2] === "'A:B'")!;
    const psetA = ofType(merged.parsed, 'IFCPROPERTYSET').find((r) => parseStepRecordSlots(r)[2] === "'A'")!;
    const propAB = merged.parsed.instances.get(slotRefList(parseStepRecordSlots(psetAB)[4])![0])!;
    const propA = merged.parsed.instances.get(slotRefList(parseStepRecordSlots(psetA)[4])![0])!;
    expect(propAB.body).toContain("'v1-theirs'");
    expect(propA.body).toContain("'v2-ours'");
  });

  it('reports a conflict when ours deletes a set whose header description theirs edited (r5056088826)', async () => {
    const setBase = model([
      ...INFRA, ...WALL_A, wallB(), contained('#70', '#170'),
      "#81= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);",
      `#80= IFCPROPERTYSET('${guid('PSTA')}',$,'Pset_WallCommon',$,(#81));`,
      `#84= IFCRELDEFINESBYPROPERTIES('${guid('RLPA')}',$,$,$,(#70),#80);`,
    ]);
    // Ours deletes the whole property set; theirs adds a Description without changing FireRating.
    const oursDeletedSet = model([...INFRA, ...WALL_A, wallB(), contained('#70', '#170')]);
    const theirsAddedDesc = setBase.replace("'Pset_WallCommon',$,(#81)", "'Pset_WallCommon','Added Desc',(#81)");

    const conflict = await merge(setBase, oursDeletedSet, theirsAddedDesc);
    expect(conflict.result.exitCode).toBe(1);
    expect(conflict.result.conflicts.some((c) => c.componentKey === 'pset-attr:Pset_WallCommon:Description')).toBe(true);

    // `--resolve theirs` restores the set with theirs's Description instead of silently dropping it.
    const resolved = await merge(setBase, oursDeletedSet, theirsAddedDesc, { resolve: 'theirs' });
    expect(resolved.result.exitCode).toBe(0);
    const restoredPset = ofType(resolved.parsed, 'IFCPROPERTYSET').find((r) => parseStepRecordSlots(r)[2] === "'Pset_WallCommon'");
    expect(restoredPset).toBeDefined();
    expect(parseStepRecordSlots(restoredPset!)[3]).toBe("'Added Desc'");
  });

  it('carries over or conflicts on indexed relationship Name and Description edits (r5056088816)', async () => {
    const matBase = model([
      ...INFRA, ...WALL_A, wallB(), contained('#70', '#170'),
      "#110= IFCMATERIAL('Concrete',$,$);",
      `#111= IFCRELASSOCIATESMATERIAL('${guid('RMAT')}',$,'MatRel','Base Mat Desc',(#70),#110);`,
    ]);
    const matOurs = matBase.replace("'Wall B'", "'Wall B Renamed'");
    const matTheirs = matBase.replace("'Base Mat Desc'", "'Theirs Mat Desc'");

    // One-sided edit to indexed relationship Description must be carried over cleanly.
    const carried = await merge(matBase, matOurs, matTheirs);
    expect(carried.result.exitCode).toBe(0);
    const matRel = ofType(carried.parsed, 'IFCRELASSOCIATESMATERIAL')[0]!;
    expect(parseStepRecordSlots(matRel)[3]).toBe("'Theirs Mat Desc'");

    // Divergent edit to indexed relationship Description must report a conflict.
    const matOursConflict = matBase.replace("'Base Mat Desc'", "'Ours Mat Desc'");
    const conflicted = await merge(matBase, matOursConflict, matTheirs);
    expect(conflicted.result.exitCode).toBe(1);
    expect(conflicted.result.conflicts.some((c) => c.componentKey === 'rel-attr:IFCRELASSOCIATESMATERIAL')).toBe(true);

    // Adding an element to a named containment rel with the same GlobalId must not false-conflict.
    const namedBase = model([
      ...INFRA, ...WALL_A,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CONT')}',$,'BuildingStoreyContainer',$,(#70),#50);`,
    ]);
    const namedOurs = namedBase.replace("'Wall A'", "'Wall A Renamed'");
    const namedTheirs = model([
      ...INFRA, ...WALL_A, wallB(),
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CONT')}',$,'BuildingStoreyContainer',$,(#70,#170),#50);`,
    ]);
    const noFalseConflict = await merge(namedBase, namedOurs, namedTheirs);
    expect(noFalseConflict.result.exitCode).toBe(0);
    expect(ofType(noFalseConflict.parsed, 'IFCWALL').length).toBe(2);
  });
});
