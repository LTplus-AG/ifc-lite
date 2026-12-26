/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for `ifc-lite git-diff`: element-level attribute, property, quantity,
 * classification, container, and geometry diffs, Git 7-arg & direct 2-arg
 * parsing, ID-renumbering invariance, wrong-input/limit refusals, and a
 * large-ish multi-element model.
 */

import { initDiff } from '@ifc-lite/diff';
import { renumberStepIds } from '@ifc-lite/export';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseGitDiffArgs } from '../commands/git-diff.js';
import { buildCommandHelp, buildHelp } from '../help.js';
import {
  GitIfcInputError,
  GitIfcLimitError,
  formatGitDiffReport,
  runGitDiff,
  type GitDiffResult,
} from './index.js';
import { describeGeometryDiff } from './element-geometry-diff.js';
import { readBoundedIfcBytes } from './errors.js';

beforeAll(async () => {
  await initDiff();
});

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-git-diff-'));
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

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

interface WallFixtureSpec {
  readonly wallAGuid?: string;
  readonly wallAName?: string;
  readonly wallADesc?: string;
  readonly wallAHeight?: number;
  readonly wallAFireRating?: string;
  readonly wallAIsExternal?: boolean;
  readonly wallALength?: number;
  readonly wallAExtraProp?: string;
  readonly includeWallB?: boolean;
  readonly includeWallC?: boolean;
  readonly wallAMovedToStorey2?: boolean;
}

function buildWallFixture(spec: WallFixtureSpec = {}): string {
  const wallAGuid = spec.wallAGuid ?? guid('WALA');
  const wallAName = spec.wallAName ?? 'Wall A';
  const wallADesc = spec.wallADesc !== undefined ? `'${spec.wallADesc}'` : '$';
  const wallAHeight = spec.wallAHeight ?? 3.0;
  const fireRating = spec.wallAFireRating ?? '1HR';
  const isExternal = spec.wallAIsExternal ?? true;
  const wallALength = spec.wallALength ?? 5.0;
  const includeWallB = spec.includeWallB ?? true;
  const includeWallC = spec.includeWallC ?? false;

  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('model.ifc','2026-01-01',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    `#1= IFCPROJECT('${guid('PROJ')}',$,'Project',$,$,$,$,(#20),#30);`,
    "#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);",
    '#21= IFCAXIS2PLACEMENT3D(#22,$,$);',
    '#22= IFCCARTESIANPOINT((0.,0.,0.));',
    '#30= IFCUNITASSIGNMENT((#31));',
    '#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#40= IFCLOCALPLACEMENT($,#21);',
    `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
    `#42= IFCBUILDINGSTOREY('${guid('STR2')}',$,'Level 2',$,$,#40,$,$,.ELEMENT.,3.);`,
    `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41,#42));`,
    '#50= IFCLOCALPLACEMENT(#40,#21);',
    '#60= IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,2.,0.2);',
    '#62= IFCDIRECTION((0.,0.,1.));',
    `#61= IFCEXTRUDEDAREASOLID(#60,#21,#62,${wallAHeight.toFixed(3)});`,
    "#63= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#61));",
    '#64= IFCPRODUCTDEFINITIONSHAPE($,$,(#63));',
    `#70= IFCWALL('${wallAGuid}',$,'${wallAName}',${wallADesc},$,#50,#64,'tagA',.STANDARD.);`,
    `#81= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('${fireRating}'),$);`,
    `#82= IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.${isExternal ? 'T' : 'F'}.),$);`,
  ];

  const psetMembers = ['#81', '#82'];
  if (spec.wallAExtraProp !== undefined) {
    lines.push(`#83= IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('${spec.wallAExtraProp}'),$);`);
    psetMembers.push('#83');
  }
  lines.push(`#80= IFCPROPERTYSET('${guid('PSTA')}',$,'Pset_WallCommon',$,(${psetMembers.join(',')}));`);
  lines.push(`#84= IFCRELDEFINESBYPROPERTIES('${guid('RLPA')}',$,$,$,(#70),#80);`);
  lines.push(`#85= IFCQUANTITYLENGTH('Length',$,$,${wallALength.toFixed(3)});`);
  lines.push(`#86= IFCELEMENTQUANTITY('${guid('QSTA')}',$,'Qto_WallBaseQuantities',$,$,(#85));`);
  lines.push(`#87= IFCRELDEFINESBYPROPERTIES('${guid('RLQA')}',$,$,$,(#70),#86);`);

  const storey1Members: string[] = [];
  const storey2Members: string[] = [];
  if (spec.wallAMovedToStorey2) storey2Members.push('#70');
  else storey1Members.push('#70');

  if (includeWallB) {
    lines.push('#72= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.000);');
    lines.push("#73= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#72));");
    lines.push('#74= IFCPRODUCTDEFINITIONSHAPE($,$,(#73));');
    lines.push(`#71= IFCWALL('${guid('WALB')}',$,'Wall B',$,$,#50,#74,'tagB',.STANDARD.);`);
    storey1Members.push('#71');
  }
  if (includeWallC) {
    lines.push('#76= IFCEXTRUDEDAREASOLID(#60,#21,#62,4.200);');
    lines.push("#77= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#76));");
    lines.push('#78= IFCPRODUCTDEFINITIONSHAPE($,$,(#77));');
    lines.push(`#75= IFCWALL('${guid('WALC')}',$,'Wall C',$,$,#50,#78,'tagC',.STANDARD.);`);
    storey1Members.push('#75');
  }

  if (storey1Members.length > 0) {
    lines.push(`#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(${storey1Members.join(',')}),#41);`);
  }
  if (storey2Members.length > 0) {
    lines.push(`#91= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT2')}',$,$,$,(${storey2Members.join(',')}),#42);`);
  }

  lines.push('ENDSEC;', 'END-ISO-10303-21;', '');
  return lines.join('\n');
}

function buildLargeWallModel(count: number, editedIndex?: number, editedFireRating = '2HR'): string {
  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('large.ifc','2026-01-01',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    `#1= IFCPROJECT('${guid('PROJ')}',$,'Large Project',$,$,$,$,(#20),#30);`,
    "#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);",
    '#21= IFCAXIS2PLACEMENT3D(#22,$,$);',
    '#22= IFCCARTESIANPOINT((0.,0.,0.));',
    '#30= IFCUNITASSIGNMENT((#31));',
    '#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#40= IFCLOCALPLACEMENT($,#21);',
    `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
    `#42= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
    '#60= IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,2.,0.2);',
    '#62= IFCDIRECTION((0.,0.,1.));',
  ];

  const wallRefs: string[] = [];
  let nextId = 100;
  for (let i = 0; i < count; i++) {
    const ptId = nextId++;
    const axId = nextId++;
    const plId = nextId++;
    const solidId = nextId++;
    const repId = nextId++;
    const shapeId = nextId++;
    const wallId = nextId++;
    const propId = nextId++;
    const psetId = nextId++;
    const relId = nextId++;
    const tag = `W${String(i).padStart(4, '0')}`;
    const fire = editedIndex === i ? editedFireRating : '1HR';
    lines.push(`#${ptId}= IFCCARTESIANPOINT((${(i * 3).toFixed(1)},0.,0.));`);
    lines.push(`#${axId}= IFCAXIS2PLACEMENT3D(#${ptId},$,$);`);
    lines.push(`#${plId}= IFCLOCALPLACEMENT(#40,#${axId});`);
    lines.push(`#${solidId}= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.000);`);
    lines.push(`#${repId}= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#${solidId}));`);
    lines.push(`#${shapeId}= IFCPRODUCTDEFINITIONSHAPE($,$,(#${repId}));`);
    lines.push(`#${wallId}= IFCWALL('${guid(tag)}',$,'Wall ${i}',$,$,#${plId},#${shapeId},'${tag}',.STANDARD.);`);
    lines.push(`#${propId}= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('${fire}'),$);`);
    lines.push(`#${psetId}= IFCPROPERTYSET('${guid(`P${String(i).padStart(4, '0')}`)}',$,'Pset_WallCommon',$,(#${propId}));`);
    lines.push(`#${relId}= IFCRELDEFINESBYPROPERTIES('${guid(`R${String(i).padStart(4, '0')}`)}',$,$,$,(#${wallId}),#${psetId});`);
    wallRefs.push(`#${wallId}`);
  }
  lines.push(`#${nextId}= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(${wallRefs.join(',')}),#41);`);
  lines.push('ENDSEC;', 'END-ISO-10303-21;', '');
  return lines.join('\n');
}

describe('parseGitDiffArgs', () => {
  it('parses direct two-file arguments and Git 7-argument external diff calls', () => {
    const direct = parseGitDiffArgs(['a.ifc', 'b.ifc', '--json', '--no-geometry']);
    expect(direct.input.oldPath).toBe('a.ifc');
    expect(direct.input.newPath).toBe('b.ifc');
    expect(direct.input.geometry).toBe(false);
    expect(direct.json).toBe(true);

    const gitCall = parseGitDiffArgs([
      'models/building.ifc',
      '/tmp/old.ifc',
      'a'.repeat(40),
      '100644',
      '/tmp/new.ifc',
      'b'.repeat(40),
      '100644',
    ]);
    expect(gitCall.input.displayPath).toBe('models/building.ifc');
    expect(gitCall.input.oldPath).toBe('/tmp/old.ifc');
    expect(gitCall.input.newPath).toBe('/tmp/new.ifc');
    expect(gitCall.input.geometry).toBe(true);

    const addedCall = parseGitDiffArgs([
      'models/new.ifc',
      '/dev/null',
      '0'.repeat(40),
      '.',
      '/tmp/new.ifc',
      'c'.repeat(40),
      '100644',
    ]);
    expect(addedCall.input.oldPath).toBeNull();
    expect(addedCall.input.newPath).toBe('/tmp/new.ifc');

    // Working-tree diffs pass an all-zero hex with a real path and mode 100644.
    const worktreeCall = parseGitDiffArgs([
      'models/building.ifc',
      '/tmp/old.ifc',
      'a'.repeat(40),
      '100644',
      'models/building.ifc',
      '0'.repeat(40),
      '100644',
    ]);
    expect(worktreeCall.input.oldPath).toBe('/tmp/old.ifc');
    expect(worktreeCall.input.newPath).toBe('models/building.ifc');
  });

  it('refuses wrong argument counts with a named usage error', () => {
    expect(() => parseGitDiffArgs([])).toThrow(GitIfcInputError);
    expect(() => parseGitDiffArgs(['a.ifc', 'b.ifc', 'c.ifc'])).toThrow(GitIfcInputError);
    expect(() => parseGitDiffArgs(['a.ifc', 'b.ifc', '--max-bytes', 'zero'])).toThrow(GitIfcInputError);
  });

  it('is documented in CLI help output', () => {
    expect(buildHelp('test')).toContain('git-diff');
    expect(buildCommandHelp('test', 'git-diff')).toContain('element-level');
  });
});

describe('runGitDiff', () => {
  it('reports per-element attribute, property, quantity, container, and geometry changes', async () => {
    const dir = await makeTempDir();
    const oldPath = join(dir, 'v1.ifc');
    const newPath = join(dir, 'v2.ifc');
    await writeFile(oldPath, buildWallFixture(), 'utf-8');
    await writeFile(
      newPath,
      buildWallFixture({
        wallAName: 'Wall A Revised',
        wallADesc: 'Fire-rated partition',
        wallAHeight: 4.5,
        wallAFireRating: '2HR',
        wallALength: 6.25,
        wallAExtraProp: '52dB',
        includeWallB: false,
        includeWallC: true,
        wallAMovedToStorey2: true,
      }),
      'utf-8',
    );

    const result = await runGitDiff({ displayPath: 'building.ifc', oldPath, newPath });
    expect(result.status).toBe('modified');
    expect(result.counts.added).toBe(1);
    expect(result.counts.deleted).toBe(1);
    expect(result.counts.modified).toBe(1);
    expect(result.added.map((e) => e.globalId)).toEqual([guid('WALC')]);
    expect(result.deleted.map((e) => e.globalId)).toEqual([guid('WALB')]);

    const wallA = result.modified.find((m) => m.globalId === guid('WALA'));
    expect(wallA).toBeDefined();
    expect(wallA!.attributes).toContainEqual({ name: 'Name', from: 'Wall A', to: 'Wall A Revised' });
    expect(wallA!.attributes).toContainEqual({ name: 'Description', from: null, to: 'Fire-rated partition' });
    expect(wallA!.properties).toContainEqual({
      set: 'Pset_WallCommon',
      name: 'FireRating',
      kind: 'changed',
      from: '1HR',
      to: '2HR',
    });
    expect(wallA!.properties).toContainEqual({
      set: 'Pset_WallCommon',
      name: 'AcousticRating',
      kind: 'added',
      to: '52dB',
    });
    expect(wallA!.quantities).toContainEqual({
      set: 'Qto_WallBaseQuantities',
      name: 'Length',
      kind: 'changed',
      from: 5,
      to: 6.25,
    });
    expect(wallA!.containerChange).toEqual({ from: 'Project/Level 1', to: 'Project/Level 2' });
    expect(wallA!.geometry).toBeDefined();

    const text = formatGitDiffReport(result, { color: false });
    expect(text).toContain('diff --ifc a/building.ifc b/building.ifc');
    expect(text).toContain('attr Name: "Wall A" -> "Wall A Revised"');
    expect(text).toContain('prop Pset_WallCommon.FireRating: "1HR" -> "2HR"');
    expect(text).toContain('geometry:');
    expect(text).not.toContain('#70=');
  });

  it('reports zero semantic changes when STEP entity IDs are completely renumbered', async () => {
    const dir = await makeTempDir();
    const oldPath = join(dir, 'orig.ifc');
    const newPath = join(dir, 'renumbered.ifc');
    const original = buildWallFixture();
    const permuted = renumberStepIds(original, { random: seededRandom(42), reorder: true }).text;
    await writeFile(oldPath, original, 'utf-8');
    await writeFile(newPath, permuted, 'utf-8');

    const result = await runGitDiff({ displayPath: 'model.ifc', oldPath, newPath });
    expect(result.status).toBe('unchanged');
    expect(result.counts.added).toBe(0);
    expect(result.counts.deleted).toBe(0);
    expect(result.counts.modified).toBe(0);
  });

  it('handles added and deleted files signaled as null sides by Git', async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, 'model.ifc');
    await writeFile(filePath, buildWallFixture(), 'utf-8');

    const added = await runGitDiff({ displayPath: 'model.ifc', oldPath: null, newPath: filePath });
    expect(added.status).toBe('added');
    expect(added.counts.added).toBeGreaterThanOrEqual(4);

    const deleted = await runGitDiff({ displayPath: 'model.ifc', oldPath: filePath, newPath: null });
    expect(deleted.status).toBe('deleted');
    expect(deleted.counts.deleted).toBe(added.counts.added);
  });

  it('refuses invalid STEP input and files exceeding size limits with named errors', async () => {
    const dir = await makeTempDir();
    const validPath = join(dir, 'valid.ifc');
    const badPath = join(dir, 'bad.ifc');
    await writeFile(validPath, buildWallFixture(), 'utf-8');
    await writeFile(badPath, 'not an IFC file at all\n', 'utf-8');

    await expect(
      runGitDiff({ displayPath: 'bad.ifc', oldPath: validPath, newPath: badPath }),
    ).rejects.toBeInstanceOf(GitIfcInputError);

    await expect(
      runGitDiff({ displayPath: 'valid.ifc', oldPath: validPath, newPath: validPath, maxBytes: 64 }),
    ).rejects.toBeInstanceOf(GitIfcLimitError);
  });

  it('handles a large-ish 250-wall model and isolates the single modified wall', async () => {
    const dir = await makeTempDir();
    const v1 = join(dir, 'large-v1.ifc');
    const v2 = join(dir, 'large-v2.ifc');
    await writeFile(v1, buildLargeWallModel(250), 'utf-8');
    await writeFile(v2, buildLargeWallModel(250, 137, '3HR'), 'utf-8');

    const result = await runGitDiff({
      displayPath: 'large.ifc',
      oldPath: v1,
      newPath: v2,
      geometry: false,
    });
    expect(result.status).toBe('modified');
    expect(result.counts.modified).toBe(1);
    expect(result.counts.unchanged).toBeGreaterThanOrEqual(250);
    expect(result.modified[0].globalId).toBe(guid('W0137'));
    expect(result.modified[0].properties).toContainEqual({
      set: 'Pset_WallCommon',
      name: 'FireRating',
      kind: 'changed',
      from: '1HR',
      to: '3HR',
    });
  }, 60_000);

  it('detects OverallHeight/OverallWidth changes on a door without geometry (r5056088808)', async () => {
    const dir = await makeTempDir();
    const doorModel = (height: number, width: number) => [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('door.ifc','2026-01-01',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      `#1= IFCPROJECT('${guid('PROJ')}',$,'Project',$,$,$,$,(#20),#30);`,
      "#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);",
      '#21= IFCAXIS2PLACEMENT3D(#22,$,$);',
      '#22= IFCCARTESIANPOINT((0.,0.,0.));',
      '#30= IFCUNITASSIGNMENT((#31));',
      '#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#42= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      `#70= IFCDOOR('${guid('DOR1')}',$,'Entry Door',$,$,#40,$,'D1',${height},${width},.DOOR.,$,$);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70),#41);`,
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n');

    const oldPath = join(dir, 'd1.ifc');
    const newPath = join(dir, 'd2.ifc');
    await writeFile(oldPath, doorModel(2.1, 0.9), 'utf-8');
    await writeFile(newPath, doorModel(2.4, 1.0), 'utf-8');

    const res = await runGitDiff({ displayPath: 'door.ifc', oldPath, newPath });
    expect(res.status).toBe('modified');
    expect(res.counts.modified).toBe(1);
    expect(res.modified[0].attributes).toContainEqual({ name: 'OverallHeight', from: '2.1', to: '2.4' });
    expect(res.modified[0].attributes).toContainEqual({ name: 'OverallWidth', from: '0.9', to: '1' });
  });

  it('escapes control characters and newlines from model names in human-readable diff reports (r5056088829)', () => {
    const report = formatGitDiffReport({
      path: 'model.ifc',
      status: 'modified',
      scope: 'data',
      geometryMode: 'none',
      counts: { added: 1, modified: 0, deleted: 0, unchanged: 0 },
      added: [{
        globalId: guid('WALA'),
        ifcType: 'IfcWall',
        name: 'Wall\x1b[31mEvil\n+ IfcWall SPOOF',
        container: 'Proj/\rFake',
      }],
      deleted: [],
      modified: [],
      contentMatches: [],
      warnings: [],
    }, { color: false });
    expect(report).not.toContain('\x1b');
    expect(report).not.toContain('\n+ IfcWall SPOOF');
    expect(report).toContain('\\x1b[31mEvil\\n+ IfcWall SPOOF');
    expect(report).toContain('Proj/\\rFake');
  });

  it('enforces maxBytes during ZIP extraction before allocating oversized entries (r5056088832)', async () => {
    const dir = await makeTempDir();
    const makeStoredZip = (entryName: string, payload: Buffer): Buffer => {
      const nameBuf = Buffer.from(entryName, 'utf-8');
      const crc = crc32(payload) >>> 0;
      const lfh = Buffer.alloc(30);
      lfh.writeUInt32LE(0x04034b50, 0);
      lfh.writeUInt16LE(20, 4);
      lfh.writeUInt32LE(crc, 14);
      lfh.writeUInt32LE(payload.length, 18);
      lfh.writeUInt32LE(payload.length, 22);
      lfh.writeUInt16LE(nameBuf.length, 26);
      const cdh = Buffer.alloc(46);
      cdh.writeUInt32LE(0x02014b50, 0);
      cdh.writeUInt16LE(20, 4);
      cdh.writeUInt16LE(20, 6);
      cdh.writeUInt32LE(crc, 16);
      cdh.writeUInt32LE(payload.length, 20);
      cdh.writeUInt32LE(payload.length, 24);
      cdh.writeUInt16LE(nameBuf.length, 28);
      const cdOffset = lfh.length + nameBuf.length + payload.length;
      const cdSize = cdh.length + nameBuf.length;
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(1, 8);
      eocd.writeUInt16LE(1, 10);
      eocd.writeUInt32LE(cdSize, 12);
      eocd.writeUInt32LE(cdOffset, 16);
      return Buffer.concat([lfh, nameBuf, payload, cdh, nameBuf, eocd]);
    };
    // Claim an uncompressed size of 5000 bytes inside a tiny 400-byte archive; limit is 1000 bytes.
    const fakePayload = Buffer.from('ISO-10303-21;\nEND-ISO-10303-21;\n', 'utf-8');
    const zipBuf = makeStoredZip('model.ifc', fakePayload);
    // Patch declared uncompressed size in both local header (offset 22) and central directory (offset cdOffset+24) to 5000.
    const cdOffset = 30 + 'model.ifc'.length + fakePayload.length;
    zipBuf.writeUInt32LE(5000, 22);
    zipBuf.writeUInt32LE(5000, cdOffset + 24);
    const zipPath = join(dir, 'bomb.ifczip');
    await writeFile(zipPath, zipBuf);

    await expect(
      runGitDiff({ displayPath: 'bomb.ifczip', oldPath: null, newPath: zipPath, maxBytes: 1000 }),
    ).rejects.toMatchObject({ name: 'GitIfcLimitError', code: 'size-limit', exitCode: 2 });
  });

  it('detects changes to schema attributes outside the core summary list such as IfcSite.RefElevation', async () => {
    const dir = await makeTempDir();
    const makeSiteModel = (refElev: string) => [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('site.ifc','2026-01-01',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      `#1= IFCPROJECT('${guid('PRJS')}',$,'Project',$,$,$,$,(#20),#30);`,
      "#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);",
      '#21= IFCAXIS2PLACEMENT3D(#22,$,$);',
      '#22= IFCCARTESIANPOINT((0.,0.,0.));',
      '#30= IFCUNITASSIGNMENT((#31));',
      '#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCSITE('${guid('SIT1')}',$,'Main Site',$,$,#40,$,$,.ELEMENT.,(47,22,0),(8,32,0),${refElev},$,$);`,
      `#42= IFCRELAGGREGATES('${guid('AGGS')}',$,$,$,#1,(#41));`,
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n');
    const aPath = join(dir, 'site-a.ifc');
    const bPath = join(dir, 'site-b.ifc');
    await writeFile(aPath, makeSiteModel('410.'), 'utf-8');
    await writeFile(bPath, makeSiteModel('425.5'), 'utf-8');

    const res = await runGitDiff({ displayPath: 'site.ifc', oldPath: aPath, newPath: bPath, geometry: false });
    expect(res.status).toBe('modified');
    expect(res.counts.modified).toBe(1);
    expect(res.modified[0].ifcType).toBe('IfcSite');
    expect(res.modified[0].attributes).toContainEqual({ name: 'RefElevation', from: '410', to: '425.5' });
    expect(formatGitDiffReport(res, { color: false })).toContain('RefElevation');
  });

  it('distinguishes Latin-1 characters instead of collapsing them to U+FFFD', async () => {
    const dir = await makeTempDir();
    const aPath = join(dir, 'latin1-a.ifc');
    const bPath = join(dir, 'latin1-b.ifc');
    const baseText = buildWallFixture();
    await writeFile(aPath, Buffer.from(baseText.replace("'Wall A'", "'W\u00fcnd A'"), 'latin1'));
    await writeFile(bPath, Buffer.from(baseText.replace("'Wall A'", "'W\u00f6nd A'"), 'latin1'));

    const res = await runGitDiff({ displayPath: 'latin1.ifc', oldPath: aPath, newPath: bPath, geometry: false });
    expect(res.status).toBe('modified');
    expect(res.counts.modified).toBe(1);
    expect(res.modified[0].attributes).toContainEqual({ name: 'Name', from: 'Wünd A', to: 'Wönd A' });
  });

  it('detects material changes on an element (G1)', async () => {
    const dir = await makeTempDir();
    const makeMatModel = (matName: string) =>
      buildWallFixture().replace('ENDSEC;\nEND-ISO-10303-21;', [
        `#700= IFCMATERIAL('${matName}',$,$);`,
        `#701= IFCRELASSOCIATESMATERIAL('${guid('MAT1')}',$,$,$,(#70),#700);`,
        'ENDSEC;',
        'END-ISO-10303-21;',
      ].join('\n'));
    const aPath = join(dir, 'mat-a.ifc');
    const bPath = join(dir, 'mat-b.ifc');
    await writeFile(aPath, makeMatModel('Concrete'), 'utf-8');
    await writeFile(bPath, makeMatModel('Brick'), 'utf-8');

    const res = await runGitDiff({ displayPath: 'mat.ifc', oldPath: aPath, newPath: bPath, geometry: false });
    expect(res.status).toBe('modified');
    expect(res.counts.modified).toBe(1);
    expect(res.modified[0].materials).toEqual({ added: ['Brick'], removed: ['Concrete'] });
    const report = formatGitDiffReport(res, { color: false });
    expect(report).toContain('+ material Brick');
    expect(report).toContain('- material Concrete');
  });

  it('reports GlobalId-only re-GUIDed content matches as changes with element names (G2)', async () => {
    const dir = await makeTempDir();
    const aPath = join(dir, 'guid-a.ifc');
    const bPath = join(dir, 'guid-b.ifc');
    const baseText = buildWallFixture();
    const renamedGuid = baseText.replace(guid('WALA'), guid('WALZ'));
    await writeFile(aPath, baseText, 'utf-8');
    await writeFile(bPath, renamedGuid, 'utf-8');

    const res = await runGitDiff({ displayPath: 'guid.ifc', oldPath: aPath, newPath: bPath, geometry: false });
    expect(res.status).toBe('modified');
    expect(res.contentMatches).toHaveLength(1);
    expect(res.contentMatches[0].baseItems[0].name).toBe('Wall A');
    expect(res.contentMatches[0].headItems[0].name).toBe('Wall A');
    const report = formatGitDiffReport(res, { color: false });
    expect(report).not.toContain('No semantic element changes');
    expect(report).toContain('Wall A');
    expect(report).toContain(guid('WALA'));
    expect(report).toContain(guid('WALZ'));
  });

  it('converts Y-up WASM AABB displacements back to IFC Z-up axes (G3)', () => {
    // WASM aabb_zup_to_yup maps IFC (x, y, z) -> Y-up (x, z, -y).
    // Raise +1 m in IFC Z => Y-up y increases by +1.
    const zMove = describeGeometryDiff({
      key: guid('WALA'),
      state: 'modified',
      changeKinds: ['geometry'],
      base: { key: guid('WALA'), ifcType: 'IfcWall', dataHash: 'd', geometryHash: 'g1', components: {}, ref: 1, aabb: { min: [0, 0, -0.2], max: [4, 3, 0] } },
      head: { key: guid('WALA'), ifcType: 'IfcWall', dataHash: 'd', geometryHash: 'g2', components: {}, ref: 1, aabb: { min: [0, 1, -0.2], max: [4, 4, 0] } },
    });
    expect(zMove?.status).toBe('moved');
    expect(zMove?.displacement).toEqual([0, 0, 1]);
    expect(zMove?.summary).toBe('moved (dx=+0.000m, dy=+0.000m, dz=+1.000m)');

    // Move +1 m in IFC Y => Y-up z decreases by -1.
    const yMove = describeGeometryDiff({
      key: guid('WALA'),
      state: 'modified',
      changeKinds: ['geometry'],
      base: { key: guid('WALA'), ifcType: 'IfcWall', dataHash: 'd', geometryHash: 'g1', components: {}, ref: 1, aabb: { min: [0, 0, -0.2], max: [4, 3, 0] } },
      head: { key: guid('WALA'), ifcType: 'IfcWall', dataHash: 'd', geometryHash: 'g2', components: {}, ref: 1, aabb: { min: [0, 0, -1.2], max: [4, 3, -1] } },
    });
    expect(yMove?.status).toBe('moved');
    expect(yMove?.displacement).toEqual([0, 1, 0]);
    expect(yMove?.summary).toBe('moved (dx=+0.000m, dy=+1.000m, dz=+0.000m)');
  });

  it('reports when an element loses or gains its spatial storey container (G4)', async () => {
    const dir = await makeTempDir();
    const aPath = join(dir, 'storey-a.ifc');
    const bPath = join(dir, 'storey-b.ifc');
    const withStorey = buildWallFixture();
    const withoutStorey = withStorey.replace(
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70,#71),#41);`,
      `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#71),#41);`,
    );
    await writeFile(aPath, withStorey, 'utf-8');
    await writeFile(bPath, withoutStorey, 'utf-8');

    const res = await runGitDiff({ displayPath: 'storey.ifc', oldPath: aPath, newPath: bPath, geometry: false });
    expect(res.status).toBe('modified');
    expect(res.counts.modified).toBe(1);
    expect(res.modified[0].containerChange?.from).toContain('Level 1');
    expect(res.modified[0].containerChange?.to).toBeNull();
    expect(formatGitDiffReport(res, { color: false })).toContain('container:');
  });

  it('honestly notes uncompared data when bytes differ, warns on duplicate GlobalIds, and prints warnings + fallback details (G5)', async () => {
    const dir = await makeTempDir();
    const aPath = join(dir, 'hdr-a.ifc');
    const bPath = join(dir, 'hdr-b.ifc');
    const baseText = buildWallFixture();
    await writeFile(aPath, baseText, 'utf-8');
    await writeFile(bPath, baseText.replace("'model.ifc'", "'renamed-header.ifc'"), 'utf-8');

    const hdrRes = await runGitDiff({ displayPath: 'hdr.ifc', oldPath: aPath, newPath: bPath, geometry: false });
    expect(hdrRes.status).toBe('unchanged');
    expect(hdrRes.bytesDiffer).toBe(true);
    const hdrReport = formatGitDiffReport(hdrRes, { color: false });
    expect(hdrReport).not.toContain('No semantic element changes');
    expect(hdrReport).toContain('File bytes differ, but no difference was found in the compared data');
    expect(hdrReport).toContain('Not compared (for example):');
    expect(hdrReport).toContain('IfcRelConnectsPathElements');

    // Duplicate GlobalId produces a visible warning in both JSON and text output.
    const dupText = baseText.replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      `#299= IFCWALL('${guid('WALA')}',$,'Duplicate Wall',$,$,#50,$,$,.STANDARD.);\nENDSEC;\nEND-ISO-10303-21;`,
    );
    const dupPath = join(dir, 'dup.ifc');
    await writeFile(dupPath, dupText, 'utf-8');
    const dupRes = await runGitDiff({ displayPath: 'dup.ifc', oldPath: aPath, newPath: dupPath, geometry: false });
    expect(dupRes.warnings.some((w) => w.includes('Duplicate GlobalId') && w.includes(guid('WALA')))).toBe(true);
    expect(formatGitDiffReport(dupRes, { color: false })).toContain('warning: Duplicate GlobalId');

    // Modified element with empty detail arrays falls back to printing changedComponents.
    const synthetic: GitDiffResult = {
      path: 'x.ifc',
      status: 'modified',
      scope: 'data',
      geometryMode: 'none',
      counts: { added: 0, modified: 1, deleted: 0, unchanged: 0 },
      added: [],
      deleted: [],
      modified: [{
        globalId: guid('WALA'),
        ifcType: 'IfcWall',
        name: 'Wall A',
        changeKinds: ['data'],
        changedComponents: ['propertySets'],
        attributes: [],
        properties: [],
        quantities: [],
      }],
      contentMatches: [],
      warnings: [],
    };
    expect(formatGitDiffReport(synthetic, { color: false })).toContain('changed: propertySets');
  });

  it('parses and formats 9-arg renames, mode changes, and 1-arg unmerged paths (G6, G7)', async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, 'same.ifc');
    await writeFile(filePath, buildWallFixture(), 'utf-8');

    const renameParsed = parseGitDiffArgs([
      'old-name.ifc', filePath, '1111111', '100644', filePath, '1111111', '100755', 'new-name.ifc', 'similarity index 100%',
    ]);
    expect(renameParsed.input.renameTo).toBe('new-name.ifc');
    const renameRes = await runGitDiff(renameParsed.input);
    expect(renameRes.status).toBe('modified');
    const renameReport = formatGitDiffReport(renameRes, { color: false });
    expect(renameReport).toContain('diff --ifc a/old-name.ifc b/new-name.ifc');
    expect(renameReport).toContain('rename from old-name.ifc');
    expect(renameReport).toContain('rename to new-name.ifc');
    expect(renameReport).toContain('old mode 100644');
    expect(renameReport).toContain('new mode 100755');
    expect(renameReport).toContain('note: compares elements');

    // Without GIT_DIFF_PATH_COUNTER, a single argument is a CLI usage error (not unmerged).
    const prevCounter = process.env.GIT_DIFF_PATH_COUNTER;
    delete process.env.GIT_DIFF_PATH_COUNTER;
    try {
      expect(() => parseGitDiffArgs(['only-one.ifc'])).toThrow(GitIfcInputError);
      expect(() => parseGitDiffArgs(['--json'])).toThrow(GitIfcInputError);
      process.env.GIT_DIFF_PATH_COUNTER = '1';
      const unmergedParsed = parseGitDiffArgs(['conflicted/model.ifc']);
      expect(unmergedParsed.input.unmerged).toBe(true);
      const unmergedRes = await runGitDiff(unmergedParsed.input);
      expect(unmergedRes.status).toBe('unmerged');
      expect(formatGitDiffReport(unmergedRes, { color: false })).toContain('* Unmerged path conflicted/model.ifc');
    } finally {
      if (prevCounter === undefined) delete process.env.GIT_DIFF_PATH_COUNTER;
      else process.env.GIT_DIFF_PATH_COUNTER = prevCounter;
    }
  });

  it('reports geometry removed and geometry added when one whole side has no geometry (K1)', async () => {
    const dir = await makeTempDir();
    const withGeom = buildWallFixture({ includeWallB: false });
    const withoutGeom = withGeom.replace(
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,#64,'tagA',.STANDARD.);`,
      `#70= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#50,$,'tagA',.STANDARD.);`,
    );
    const aPath = join(dir, 'with-geom.ifc');
    const bPath = join(dir, 'no-geom.ifc');
    await writeFile(aPath, withGeom, 'utf-8');
    await writeFile(bPath, withoutGeom, 'utf-8');

    const removed = await runGitDiff({ displayPath: 'geom.ifc', oldPath: aPath, newPath: bPath, geometry: true });
    expect(removed.status).toBe('modified');
    expect(removed.counts.modified).toBe(1);
    expect(removed.modified[0].geometry).toBeDefined();
    expect(formatGitDiffReport(removed, { color: false })).toMatch(/geometry:/);

    const added = await runGitDiff({ displayPath: 'geom.ifc', oldPath: bPath, newPath: aPath, geometry: true });
    expect(added.status).toBe('modified');
    expect(added.counts.modified).toBe(1);
    expect(added.modified[0].geometry).toBeDefined();
    expect(formatGitDiffReport(added, { color: false })).toMatch(/geometry:/);
  });

  it('reports OverallHeight changes on a re-GUIDed door matched by content (--no-geometry) and ignores sibling textures in .ifczip', async () => {
    const dir = await makeTempDir();
    const doorBase = [
      'ISO-10303-21;', 'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
      "FILE_NAME('door.ifc','2026-01-01',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      `#1= IFCPROJECT('${guid('PROJ')}',$,'Proj',$,$,$,$,(#20),#30);`,
      "#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,#23);",
      '#21= IFCAXIS2PLACEMENT3D(#22,$,$);', '#22= IFCCARTESIANPOINT((0.,0.,0.));', '#23= IFCDIRECTION((0.,1.));',
      '#30= IFCUNITASSIGNMENT((#31));', '#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#40= IFCLOCALPLACEMENT($,#21);',
      `#41= IFCBUILDINGSTOREY('${guid('STR1')}',$,'L1',$,$,#40,$,$,.ELEMENT.,0.);`,
      `#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#41));`,
      '#50= IFCLOCALPLACEMENT(#40,#21);',
      `#70= IFCDOOR('${guid('DOR1')}',$,'Main Door',$,$,#50,$,'D-01',2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);`,
      `#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#70),#41);`,
      'ENDSEC;', 'END-ISO-10303-21;', '',
    ].join('\n');
    const doorHead = doorBase
      .replace(guid('DOR1'), guid('DOR2'))
      .replace(',2.1,0.9,', ',2.4,0.9,');
    const [aPath, bPath] = [join(dir, 'door-a.ifc'), join(dir, 'door-b.ifc')];
    await writeFile(aPath, doorBase, 'utf-8');
    await writeFile(bPath, doorHead, 'utf-8');

    const res = await runGitDiff({ displayPath: 'door.ifc', oldPath: aPath, newPath: bPath, geometry: false });
    expect(res.contentMatches).toHaveLength(1);
    expect(res.modified).toHaveLength(1);
    expect(res.modified[0].attributes).toContainEqual({ name: 'OverallHeight', from: '2.1', to: '2.4' });
    const text = formatGitDiffReport(res, { color: false });
    expect(text).toContain('OverallHeight');
    expect(text).toContain('2.1');
    expect(text).toContain('2.4');

    // .ifczip containing a small DEFLATE .ifc plus a 2 MiB sibling texture PNG:
    // model-only bounded extraction ignores sibling textures completely instead of inflating them.
    const buildMultiEntryZip = (entries: Array<{ name: string; raw: Buffer; method: 0 | 8 }>): Buffer => {
      const locals: Buffer[] = [];
      const centrals: Buffer[] = [];
      let offset = 0;
      for (const e of entries) {
        const nameBuf = Buffer.from(e.name, 'utf-8');
        const data = e.method === 8 ? deflateRawSync(e.raw) : e.raw;
        const crc = crc32(e.raw) >>> 0;
        const lh = Buffer.alloc(30 + nameBuf.length);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(e.method, 8);
        lh.writeUInt32LE(crc, 14);
        lh.writeUInt32LE(data.length, 18);
        lh.writeUInt32LE(e.raw.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        nameBuf.copy(lh, 30);
        const cd = Buffer.alloc(46 + nameBuf.length);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(e.method, 10);
        cd.writeUInt32LE(crc, 16);
        cd.writeUInt32LE(data.length, 20);
        cd.writeUInt32LE(e.raw.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt32LE(offset, 42);
        nameBuf.copy(cd, 46);
        locals.push(lh, data);
        centrals.push(cd);
        offset += lh.length + data.length;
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
    const zipBytes = buildMultiEntryZip([
      { name: 'textures/huge.png', raw: Buffer.alloc(2 * 1024 * 1024), method: 8 },
      { name: 'door.ifc', raw: Buffer.from(doorBase, 'utf-8'), method: 8 },
    ]);
    const zipPath = join(dir, 'with-tex.ifczip');
    await writeFile(zipPath, zipBytes);
    const extracted = await readBoundedIfcBytes(zipPath, 'with-tex.ifczip', 64 * 1024);
    expect(new TextDecoder().decode(extracted)).toContain('Main Door');

    // ZIP with trailing bytes after EOCD is still accepted.
    const trailingZipPath = join(dir, 'trailing.ifczip');
    await writeFile(trailingZipPath, Buffer.concat([zipBytes, Buffer.from('TAIL')]));
    const extractedTrailing = await readBoundedIfcBytes(trailingZipPath, 'trailing.ifczip', 64 * 1024);
    expect(new TextDecoder().decode(extractedTrailing)).toContain('Main Door');

    // ZIP with wrong declared uncompressedSize is refused.
    const smallZip = buildMultiEntryZip([{ name: 'door.ifc', raw: Buffer.from(doorBase, 'utf-8'), method: 8 }]);
    const cdPos = smallZip.readUInt32LE(smallZip.length - 6);
    const badSizeZip = Buffer.from(smallZip);
    badSizeZip.writeUInt32LE(badSizeZip.readUInt32LE(cdPos + 24) + 10, cdPos + 24);
    const badSizePath = join(dir, 'bad-size.ifczip');
    await writeFile(badSizePath, badSizeZip);
    await expect(readBoundedIfcBytes(badSizePath, 'bad-size.ifczip', 64 * 1024)).rejects.toMatchObject({
      code: 'invalid-step',
      exitCode: 2,
    });

    // ZIP with corrupted stored payload (bad CRC-32) is refused.
    const storedZip = buildMultiEntryZip([{ name: 'door.ifc', raw: Buffer.from(doorBase, 'utf-8'), method: 0 }]);
    const badCrcZip = Buffer.from(storedZip);
    badCrcZip[30 + 'door.ifc'.length] ^= 0xff;
    const badCrcPath = join(dir, 'bad-crc.ifczip');
    await writeFile(badCrcPath, badCrcZip);
    await expect(readBoundedIfcBytes(badCrcPath, 'bad-crc.ifczip', 64 * 1024)).rejects.toMatchObject({
      code: 'invalid-step',
      exitCode: 2,
    });
  });
});
