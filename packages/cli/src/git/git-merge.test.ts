/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for `ifc-lite git-merge`: three-way semantic merge by GlobalId and
 * content, ID renumbering, copy-on-write preservation of untouched elements,
 * conflict reporting and exit codes, `--resolve ours|theirs`, real fixture
 * round-tripping, wrong-input/schema/unit/limit refusals, and a large-ish case.
 */

import { initDiff } from '@ifc-lite/diff';
import { parseStep, renumberStepIds } from '@ifc-lite/export';
import {
  extractEntityAttributesOnDemand,
  extractLengthUnitScale,
  extractPropertiesOnDemand,
  spatialContainerPath,
} from '@ifc-lite/parser';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseGitMergeArgs } from '../commands/git-merge.js';
import { parseIfcBytes } from '../loader.js';
import { takesOut } from '../out-flag-commands.js';
import {
  GitIfcInputError,
  GitIfcLimitError,
  formatGitMergeConflicts,
  runGitMerge,
} from './index.js';

const HELLO_WALL_FIXTURE = fileURLToPath(
  new URL('../../../../apps/landing/samples/hello-wall.ifc', import.meta.url),
);

beforeAll(async () => {
  await initDiff();
});

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-git-merge-'));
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

interface MergeFixtureOptions {
  readonly schema?: 'IFC4' | 'IFC2X3';
  readonly lengthUnit?: 'METRE' | 'MILLIMETRE';
  readonly wallAGuid?: string;
  readonly wallBGuid?: string;
  readonly wallAName?: string;
  readonly wallADesc?: string;
  readonly wallAFire?: string;
  readonly wallAExternal?: boolean;
  readonly wallAHeight?: number;
  readonly wallBName?: string;
  readonly includeWallB?: boolean;
  readonly wallAStorey?: 1 | 2;
  readonly sharedPsetAcrossAB?: boolean;
  readonly extraWall?: { readonly guid: string; readonly name: string; readonly storey?: 1 | 2 };
}

function buildMergeFixture(opts: MergeFixtureOptions = {}): string {
  const schema = opts.schema ?? 'IFC4';
  const unitLine = opts.lengthUnit === 'MILLIMETRE'
    ? '#31= IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'
    : '#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);';
  const wallAGuid = opts.wallAGuid ?? guid('WALA');
  const wallBGuid = opts.wallBGuid ?? guid('WALB');
  const wallAName = opts.wallAName ?? 'Wall A';
  const wallADesc = opts.wallADesc !== undefined ? `'${opts.wallADesc}'` : '$';
  const wallAFire = opts.wallAFire ?? '1HR';
  const wallAExternal = opts.wallAExternal ?? true;
  const wallAHeight = opts.wallAHeight ?? 3.0;
  const wallBName = opts.wallBName ?? 'Wall B';
  const includeWallB = opts.includeWallB ?? true;
  const wallTypeTag = schema === 'IFC2X3' ? 'IFCWALLSTANDARDCASE' : 'IFCWALL';
  const wallTail = schema === 'IFC2X3' ? "'tagA'" : "'tagA',.STANDARD.";
  const wallBTail = schema === 'IFC2X3' ? "'tagB'" : "'tagB',.STANDARD.";

  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('merge.ifc','2026-01-01',(''),(''),'','','');",
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    `#1= IFCPROJECT('${guid('PROJ')}',$,'Project',$,$,$,$,(#20),#30);`,
    "#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);",
    '#21= IFCAXIS2PLACEMENT3D(#22,$,$);',
    '#22= IFCCARTESIANPOINT((0.,0.,0.));',
    '#30= IFCUNITASSIGNMENT((#31));',
    unitLine,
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
    `#70= ${wallTypeTag}('${wallAGuid}',$,'${wallAName}',${wallADesc},$,#50,#64,${wallTail});`,
    `#81= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('${wallAFire}'),$);`,
    `#82= IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.${wallAExternal ? 'T' : 'F'}.),$);`,
    `#80= IFCPROPERTYSET('${guid('PSTA')}',$,'Pset_WallCommon',$,(#81,#82));`,
  ];

  const storey1: string[] = [];
  const storey2: string[] = [];
  if (opts.wallAStorey === 2) storey2.push('#70');
  else storey1.push('#70');

  if (includeWallB) {
    lines.push('#72= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.000);');
    lines.push("#73= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#72));");
    lines.push('#74= IFCPRODUCTDEFINITIONSHAPE($,$,(#73));');
    lines.push(`#71= ${wallTypeTag}('${wallBGuid}',$,'${wallBName}',$,$,#50,#74,${wallBTail});`);
    storey1.push('#71');
  }

  if (opts.sharedPsetAcrossAB && includeWallB) {
    lines.push(`#84= IFCRELDEFINESBYPROPERTIES('${guid('RLPA')}',$,$,$,(#70,#71),#80);`);
  } else {
    lines.push(`#84= IFCRELDEFINESBYPROPERTIES('${guid('RLPA')}',$,$,$,(#70),#80);`);
  }

  if (opts.extraWall) {
    lines.push('#95= IFCCARTESIANPOINT((10.,0.,0.));');
    lines.push('#96= IFCAXIS2PLACEMENT3D(#95,$,$);');
    lines.push('#97= IFCLOCALPLACEMENT(#40,#96);');
    lines.push('#98= IFCEXTRUDEDAREASOLID(#60,#21,#62,2.800);');
    lines.push("#99= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#98));");
    lines.push('#100= IFCPRODUCTDEFINITIONSHAPE($,$,(#99));');
    lines.push(`#101= ${wallTypeTag}('${opts.extraWall.guid}',$,'${opts.extraWall.name}',$,$,#97,#100,${wallBTail});`);
    if (opts.extraWall.storey === 2) storey2.push('#101');
    else storey1.push('#101');
  }

  if (storey1.length > 0) {
    lines.push(`#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(${storey1.join(',')}),#41);`);
  }
  if (storey2.length > 0) {
    lines.push(`#91= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT2')}',$,$,$,(${storey2.join(',')}),#42);`);
  }
  lines.push('ENDSEC;', 'END-ISO-10303-21;', '');
  return lines.join('\n');
}

async function reopenMerged(stepText: string) {
  const bytes = new TextEncoder().encode(stepText);
  const store = await parseIfcBytes(bytes, 'merged.ifc');
  const parsed = parseStep(stepText);
  return { store, parsed };
}

describe('parseGitMergeArgs', () => {
  it('supports Git merge driver %O %A %B %L %P and --out flag', () => {
    expect(takesOut('git-merge', [])).toBe(true);
    const gitMode = parseGitMergeArgs(['base.ifc', 'ours.ifc', 'theirs.ifc', '7', 'models/a.ifc']);
    expect(gitMode.inPlace).toBe(true);
    expect(gitMode.outputPath).toBe('ours.ifc');
    expect(gitMode.input.displayPath).toBe('models/a.ifc');

    const outMode = parseGitMergeArgs(['base.ifc', 'ours.ifc', 'theirs.ifc', '--out', 'merged.ifc', '--resolve', 'theirs']);
    expect(outMode.inPlace).toBe(false);
    expect(outMode.outputPath).toBe('merged.ifc');
    expect(outMode.input.resolve).toBe('theirs');
  });

  it('reads a tracked file named like an option as the path Git passed, never as an option', () => {
    const parsed = parseGitMergeArgs(['base.ifc', 'ours.ifc', 'theirs.ifc', '7', '--out=elsewhere.ifc']);
    expect(parsed.outputPath).toBe('ours.ifc');
    expect(parsed.inPlace).toBe(true);
    expect(parsed.input.displayPath).toBe('--out=elsewhere.ifc');
  });

  it('refuses invalid argument counts, bad marker sizes, and invalid --resolve values', () => {
    expect(() => parseGitMergeArgs(['base.ifc', 'ours.ifc'])).toThrow(GitIfcInputError);
    expect(() => parseGitMergeArgs(['base.ifc', 'ours.ifc', 'theirs.ifc', 'bad', 'path.ifc'])).toThrow(GitIfcInputError);
    expect(() => parseGitMergeArgs(['base.ifc', 'ours.ifc', 'theirs.ifc', '--resolve', 'both'])).toThrow(GitIfcInputError);
  });
});

describe('runGitMerge', () => {
  it('cleanly three-way merges disjoint attribute, property, geometry, and element edits even with renumbered IDs', async () => {
    const dir = await makeTempDir();
    const basePath = join(dir, 'base.ifc');
    const oursPath = join(dir, 'ours.ifc');
    const theirsPath = join(dir, 'theirs.ifc');

    const baseText = buildMergeFixture();
    const oursText = buildMergeFixture({
      wallAName: 'Wall A North',
      wallAFire: '2HR',
      extraWall: { guid: guid('WALC'), name: 'Wall C (Ours)' },
    });
    const theirsRaw = buildMergeFixture({
      wallADesc: 'Acoustic shear wall',
      wallAExternal: false,
      wallAHeight: 4.0,
      wallBName: 'Wall B South',
      extraWall: { guid: guid('WALD'), name: 'Wall D (Theirs)', storey: 2 },
    });
    const theirsText = renumberStepIds(theirsRaw, { random: seededRandom(99), reorder: true }).text;

    await writeFile(basePath, baseText, 'utf-8');
    await writeFile(oursPath, oursText, 'utf-8');
    await writeFile(theirsPath, theirsText, 'utf-8');

    const result = await runGitMerge({ basePath, oursPath, theirsPath, displayPath: 'model.ifc' });
    expect(result.status).toBe('clean');
    expect(result.exitCode).toBe(0);
    expect(result.conflicts).toHaveLength(0);

    // Reopen the merged IFC and verify every value, unit, spatial link, and sequential ID numbering.
    const { store, parsed } = await reopenMerged(result.mergedStep);
    expect(extractLengthUnitScale(store.source, store.entityIndex)).toBeCloseTo(1.0, 6);

    const ids = [...parsed.instances.keys()].sort((a, b) => a - b);
    expect(ids[0]).toBe(1);
    expect(ids[ids.length - 1]).toBe(ids.length);

    const wallAId = parsed.guidToId.get(guid('WALA'))!;
    const wallBId = parsed.guidToId.get(guid('WALB'))!;
    const wallCId = parsed.guidToId.get(guid('WALC'))!;
    const wallDId = parsed.guidToId.get(guid('WALD'))!;
    expect(wallAId).toBeDefined();
    expect(wallBId).toBeDefined();
    expect(wallCId).toBeDefined();
    expect(wallDId).toBeDefined();

    expect(store.entities.getName(wallAId)).toBe('Wall A North');
    expect(extractEntityAttributesOnDemand(store, wallAId).description).toBe('Acoustic shear wall');
    expect(store.entities.getName(wallBId)).toBe('Wall B South');
    expect(store.entities.getName(wallCId)).toBe('Wall C (Ours)');
    expect(store.entities.getName(wallDId)).toBe('Wall D (Theirs)');

    const wallAPsets = extractPropertiesOnDemand(store, wallAId);
    const wallCommon = wallAPsets.find((p) => p.name === 'Pset_WallCommon');
    expect(wallCommon).toBeDefined();
    expect(wallCommon!.properties.find((p) => p.name === 'FireRating')?.value).toBe('2HR');
    expect(wallCommon!.properties.find((p) => p.name === 'IsExternal')?.value).toBe(false);

    expect(spatialContainerPath(store, wallAId)).toBe('Project/Level 1');
    expect(spatialContainerPath(store, wallCId)).toBe('Project/Level 1');
    expect(spatialContainerPath(store, wallDId)).toBe('Project/Level 2');
  });

  it('isolates shared PropertySets via copy-on-write so untouched sibling walls keep original values', async () => {
    const dir = await makeTempDir();
    const basePath = join(dir, 'base.ifc');
    const oursPath = join(dir, 'ours.ifc');
    const theirsPath = join(dir, 'theirs.ifc');

    // In base and ours, Wall A and Wall B share one IfcPropertySet (#80).
    // Theirs edits Wall A's FireRating to 2HR while leaving Wall B untouched (1HR).
    await writeFile(basePath, buildMergeFixture({ sharedPsetAcrossAB: true }), 'utf-8');
    await writeFile(oursPath, buildMergeFixture({ sharedPsetAcrossAB: true, wallBName: 'Wall B Kept' }), 'utf-8');
    // Build theirs with separate psets: Wall A changed to 2HR, Wall B still 1HR.
    const theirsWithWallBUnchanged = buildMergeFixture({ wallAFire: '2HR' }).replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      `#181= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);\n` +
        `#182= IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);\n` +
        `#180= IFCPROPERTYSET('${guid('PSTB')}',$,'Pset_WallCommon',$,(#181,#182));\n` +
        `#184= IFCRELDEFINESBYPROPERTIES('${guid('RLPB')}',$,$,$,(#71),#180);\n` +
        'ENDSEC;\nEND-ISO-10303-21;',
    );
    await writeFile(theirsPath, theirsWithWallBUnchanged, 'utf-8');

    const result = await runGitMerge({ basePath, oursPath, theirsPath });
    expect(result.status).toBe('clean');
    const { store, parsed } = await reopenMerged(result.mergedStep);
    const wallAId = parsed.guidToId.get(guid('WALA'))!;
    const wallBId = parsed.guidToId.get(guid('WALB'))!;
    const pA = extractPropertiesOnDemand(store, wallAId).find((p) => p.name === 'Pset_WallCommon');
    const pB = extractPropertiesOnDemand(store, wallBId).find((p) => p.name === 'Pset_WallCommon');
    expect(pA?.properties.find((p) => p.name === 'FireRating')?.value).toBe('2HR');
    expect(pB?.properties.find((p) => p.name === 'FireRating')?.value).toBe('1HR');
  });

  it('aligns re-GUIDed elements by content so re-exported models merge without duplicating elements', async () => {
    const dir = await makeTempDir();
    const basePath = join(dir, 'base.ifc');
    const oursPath = join(dir, 'ours.ifc');
    const theirsPath = join(dir, 'theirs.ifc');

    await writeFile(basePath, buildMergeFixture(), 'utf-8');
    await writeFile(oursPath, buildMergeFixture({ wallAName: 'Wall A Renamed Ours' }), 'utf-8');
    // Theirs re-exported the base model with brand-new GlobalIds and added Wall C.
    await writeFile(
      theirsPath,
      buildMergeFixture({
        wallAGuid: guid('NEWA'),
        wallBGuid: guid('NEWB'),
        extraWall: { guid: guid('NEWC'), name: 'Wall C New' },
      }),
      'utf-8',
    );

    const result = await runGitMerge({ basePath, oursPath, theirsPath });
    expect(result.status).toBe('clean');
    expect(result.exitCode).toBe(0);
    expect(result.contentAlignments.length).toBeGreaterThanOrEqual(2);

    const { store, parsed } = await reopenMerged(result.mergedStep);
    // Original Wall A and Wall B GlobalIds survived without duplicates, plus Wall C added.
    expect(parsed.guidToId.has(guid('WALA'))).toBe(true);
    expect(parsed.guidToId.has(guid('WALB'))).toBe(true);
    expect(parsed.guidToId.has(guid('NEWC'))).toBe(true);
    expect(parsed.guidToId.has(guid('NEWA'))).toBe(false);
    expect(store.entities.getName(parsed.guidToId.get(guid('WALA'))!)).toBe('Wall A Renamed Ours');
  });

  it('detects concurrent-edit, delete-vs-modify, and hierarchy conflicts with exitCode 1 and resolves on --resolve', async () => {
    const dir = await makeTempDir();
    const basePath = join(dir, 'base.ifc');
    const oursPath = join(dir, 'ours.ifc');
    const theirsPath = join(dir, 'theirs.ifc');

    await writeFile(basePath, buildMergeFixture(), 'utf-8');
    await writeFile(oursPath, buildMergeFixture({ wallAFire: '2HR', includeWallB: false }), 'utf-8');
    await writeFile(theirsPath, buildMergeFixture({ wallAFire: '3HR', wallBName: 'Wall B Modified' }), 'utf-8');

    const conflictResult = await runGitMerge({ basePath, oursPath, theirsPath, displayPath: 'building.ifc' });
    expect(conflictResult.status).toBe('conflict');
    expect(conflictResult.exitCode).toBe(1);
    expect(conflictResult.conflicts.some((c) => c.kind === 'concurrent-edit' && c.componentKey === 'pset:Pset_WallCommon:FireRating')).toBe(true);
    expect(conflictResult.conflicts.some((c) => c.kind === 'delete-vs-modify' && c.globalId === guid('WALB'))).toBe(true);

    const report = formatGitMergeConflicts(conflictResult);
    expect(report).toContain('CONFLICT (concurrent-edit)');
    expect(report).toContain('Pset_WallCommon:FireRating');
    expect(report).toContain('CONFLICT (delete-vs-modify)');

    // Even on conflict, the output STEP file stays valid and parseable (never broken with text conflict markers).
    const { store } = await reopenMerged(conflictResult.mergedStep);
    expect(store.entityCount).toBeGreaterThan(0);

    // Explicit `--resolve theirs` clears conflicts and adopts theirs's values.
    const resolved = await runGitMerge({ basePath, oursPath, theirsPath, resolve: 'theirs' });
    expect(resolved.status).toBe('clean');
    expect(resolved.exitCode).toBe(0);
    const reopened = await reopenMerged(resolved.mergedStep);
    const wallAId = reopened.parsed.guidToId.get(guid('WALA'))!;
    const pA = extractPropertiesOnDemand(reopened.store, wallAId).find((p) => p.name === 'Pset_WallCommon');
    expect(pA?.properties.find((p) => p.name === 'FireRating')?.value).toBe('3HR');
    expect(reopened.parsed.guidToId.has(guid('WALB'))).toBe(true);
    expect(reopened.store.entities.getName(reopened.parsed.guidToId.get(guid('WALB'))!)).toBe('Wall B Modified');
  });

  it('merges edits on the real hello-wall.ifc fixture and preserves untouched geometry, styles, and units', async () => {
    const dir = await makeTempDir();
    const baseText = await readFile(HELLO_WALL_FIXTURE, 'utf-8');
    // Branch ours renames the space; branch theirs renames the window and renumbers IDs.
    const oursText = baseText.replace("'My Space'", "'Living Room'");
    const theirsText = renumberStepIds(
      baseText.replace("'1P9GJSHff4rfheo06raMUR',$,'Window'", "'1P9GJSHff4rfheo06raMUR',$,'South Window'"),
      { random: seededRandom(7) },
    ).text;

    const basePath = join(dir, 'base.ifc');
    const oursPath = join(dir, 'ours.ifc');
    const theirsPath = join(dir, 'theirs.ifc');
    await writeFile(basePath, baseText, 'utf-8');
    await writeFile(oursPath, oursText, 'utf-8');
    await writeFile(theirsPath, theirsText, 'utf-8');

    const result = await runGitMerge({ basePath, oursPath, theirsPath, displayPath: 'hello-wall.ifc' });
    expect(result.status).toBe('clean');
    expect(result.exitCode).toBe(0);

    const { store, parsed } = await reopenMerged(result.mergedStep);
    expect(extractLengthUnitScale(store.source, store.entityIndex)).toBeCloseTo(1.0, 6);
    const spaceId = parsed.guidToId.get('3Z0rjnlPzCt8RzjMulHWMs')!;
    const windowId = parsed.guidToId.get('1P9GJSHff4rfheo06raMUR')!;
    expect(store.entities.getName(spaceId)).toBe('Living Room');
    expect(store.entities.getName(windowId)).toBe('South Window');
    expect(spatialContainerPath(store, spaceId)).toContain('My Storey');
  });

  it('refuses schema mismatches, unit mismatches, corrupt input, and oversized files with named errors', async () => {
    const dir = await makeTempDir();
    const ifc4Path = join(dir, 'ifc4.ifc');
    const ifc2x3Path = join(dir, 'ifc2x3.ifc');
    const mmPath = join(dir, 'mm.ifc');
    const badPath = join(dir, 'bad.ifc');

    await writeFile(ifc4Path, buildMergeFixture({ schema: 'IFC4' }), 'utf-8');
    await writeFile(ifc2x3Path, buildMergeFixture({ schema: 'IFC2X3' }), 'utf-8');
    await writeFile(mmPath, buildMergeFixture({ lengthUnit: 'MILLIMETRE' }), 'utf-8');
    await writeFile(badPath, 'corrupt payload', 'utf-8');

    await expect(
      runGitMerge({ basePath: ifc4Path, oursPath: ifc4Path, theirsPath: ifc2x3Path }),
    ).rejects.toMatchObject({ name: 'GitIfcInputError', code: 'schema-mismatch' });

    await expect(
      runGitMerge({ basePath: ifc4Path, oursPath: ifc4Path, theirsPath: mmPath }),
    ).rejects.toMatchObject({ name: 'GitIfcInputError', code: 'unit-mismatch' });

    await expect(
      runGitMerge({ basePath: ifc4Path, oursPath: ifc4Path, theirsPath: badPath }),
    ).rejects.toBeInstanceOf(GitIfcInputError);

    await expect(
      runGitMerge({ basePath: ifc4Path, oursPath: ifc4Path, theirsPath: ifc4Path, maxBytes: 128 }),
    ).rejects.toBeInstanceOf(GitIfcLimitError);
  });

  it('merges a large-ish 250-wall model across diverged branches with renumbered IDs', async () => {
    const dir = await makeTempDir();
    const buildMany = (opts: {
      count: number;
      edited?: Record<number, { name?: string; fire?: string }>;
      deleted?: Set<number>;
      extra?: { tag: string; name: string };
    }): string => {
      const lines: string[] = [
        'ISO-10303-21;',
        'HEADER;',
        "FILE_DESCRIPTION((''),'2;1');",
        "FILE_NAME('large-merge.ifc','2026-01-01',(''),(''),'','','');",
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
      const refs: string[] = [];
      let nextId = 100;
      const pushWall = (tag: string, name: string, fire: string, x: number) => {
        const pt = nextId++;
        const ax = nextId++;
        const pl = nextId++;
        const solid = nextId++;
        const rep = nextId++;
        const shape = nextId++;
        const wall = nextId++;
        const prop = nextId++;
        const pset = nextId++;
        const rel = nextId++;
        lines.push(`#${pt}= IFCCARTESIANPOINT((${x.toFixed(1)},0.,0.));`);
        lines.push(`#${ax}= IFCAXIS2PLACEMENT3D(#${pt},$,$);`);
        lines.push(`#${pl}= IFCLOCALPLACEMENT(#40,#${ax});`);
        lines.push(`#${solid}= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.000);`);
        lines.push(`#${rep}= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#${solid}));`);
        lines.push(`#${shape}= IFCPRODUCTDEFINITIONSHAPE($,$,(#${rep}));`);
        lines.push(`#${wall}= IFCWALL('${guid(tag)}',$,'${name}',$,$,#${pl},#${shape},'${tag}',.STANDARD.);`);
        lines.push(`#${prop}= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('${fire}'),$);`);
        lines.push(`#${pset}= IFCPROPERTYSET('${guid(`P${tag}`)}',$,'Pset_WallCommon',$,(#${prop}));`);
        lines.push(`#${rel}= IFCRELDEFINESBYPROPERTIES('${guid(`R${tag}`)}',$,$,$,(#${wall}),#${pset});`);
        refs.push(`#${wall}`);
      };
      for (let i = 0; i < opts.count; i++) {
        if (opts.deleted?.has(i)) continue;
        const tag = `W${String(i).padStart(4, '0')}`;
        const edit = opts.edited?.[i];
        pushWall(tag, edit?.name ?? `Wall ${i}`, edit?.fire ?? '1HR', i * 3);
      }
      if (opts.extra) pushWall(opts.extra.tag, opts.extra.name, '2HR', opts.count * 3);
      lines.push(`#${nextId}= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(${refs.join(',')}),#41);`);
      lines.push('ENDSEC;', 'END-ISO-10303-21;', '');
      return lines.join('\n');
    };

    const basePath = join(dir, 'base.ifc');
    const oursPath = join(dir, 'ours.ifc');
    const theirsPath = join(dir, 'theirs.ifc');
    await writeFile(basePath, buildMany({ count: 250 }), 'utf-8');
    await writeFile(
      oursPath,
      buildMany({
        count: 250,
        edited: { 40: { name: 'Wall 40 Ours', fire: '2HR' } },
        extra: { tag: 'W9001', name: 'Wall Extra Ours' },
      }),
      'utf-8',
    );
    const theirsRaw = buildMany({
      count: 250,
      edited: { 190: { name: 'Wall 190 Theirs', fire: '3HR' } },
      deleted: new Set([12]),
    });
    await writeFile(
      theirsPath,
      renumberStepIds(theirsRaw, { random: seededRandom(314) }).text,
      'utf-8',
    );

    const result = await runGitMerge({ basePath, oursPath, theirsPath, geometry: false });
    expect(result.status).toBe('clean');
    expect(result.exitCode).toBe(0);

    const { store, parsed } = await reopenMerged(result.mergedStep);
    expect(parsed.guidToId.has(guid('W0012'))).toBe(false);
    expect(parsed.guidToId.has(guid('W9001'))).toBe(true);
    expect(store.entities.getName(parsed.guidToId.get(guid('W0040'))!)).toBe('Wall 40 Ours');
    expect(store.entities.getName(parsed.guidToId.get(guid('W0190'))!)).toBe('Wall 190 Theirs');
    expect(extractLengthUnitScale(store.source, store.entityIndex)).toBeCloseTo(1.0, 6);
  }, 60_000);
});
