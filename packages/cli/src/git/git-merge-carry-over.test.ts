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
});
