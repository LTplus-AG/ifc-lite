/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * End-to-end tests in a real temporary Git repository for `ifc-lite git-merge`:
 *   1. Real `git merge` performs a clean automatic three-way merge across
 *      completely renumbered/reordered STEP IDs and preserves units, properties,
 *      and spatial containment.
 *   2. Real `git merge` surfaces semantic conflicts with exit != 0 while keeping
 *      the working-tree IFC file valid and parseable (never Git text markers).
 *   3. Git's 5-argument merge driver call (`%O %A %B %L %P`) dispatches before
 *      global CLI flags so tracked filenames like `--help`, `--out=...`, or
 *      `$(touch ...)` never hijack flags or execute shell syntax.
 */

import { parseStep, renumberStepIds } from '@ifc-lite/export';
import { extractLengthUnitScale, extractPropertiesOnDemand, spatialContainerPath } from '@ifc-lite/parser';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parseIfcBytes } from '../loader.js';

const CLI_ENTRY = fileURLToPath(new URL('../index.ts', import.meta.url));
const TSX_PRELOAD = createRequire(import.meta.url).resolve('tsx');

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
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

function modelText(opts: { wallAName?: string; wallAFire?: string; wallBName?: string } = {}): string {
  const wallAName = opts.wallAName ?? 'Wall A';
  const wallAFire = opts.wallAFire ?? '1HR';
  const wallBName = opts.wallBName ?? 'Wall B';
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('building.ifc','2026-01-01',(''),(''),'','','');",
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
    '#50= IFCLOCALPLACEMENT(#40,#21);',
    '#60= IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,2.,0.2);',
    '#61= IFCEXTRUDEDAREASOLID(#60,#21,#62,3.000);',
    '#62= IFCDIRECTION((0.,0.,1.));',
    "#63= IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#61));",
    '#64= IFCPRODUCTDEFINITIONSHAPE($,$,(#63));',
    `#70= IFCWALL('${guid('WALA')}',$,'${wallAName}',$,$,#50,#64,'tagA',.STANDARD.);`,
    `#71= IFCWALL('${guid('WALB')}',$,'${wallBName}',$,$,#50,#64,'tagB',.STANDARD.);`,
    `#81= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('${wallAFire}'),$);`,
    `#80= IFCPROPERTYSET('${guid('PSTA')}',$,'Pset_WallCommon',$,(#81));`,
    `#84= IFCRELDEFINESBYPROPERTIES('${guid('RLPA')}',$,$,$,(#70),#80);`,
    `#90= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CNT1')}',$,$,$,(#70,#71),#41);`,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
}

async function createDriverWrapper(dir: string): Promise<string> {
  const wrapper = join(dir, 'ifc-lite-driver.sh');
  const script = `#!/bin/sh\nexec "${process.execPath}" --import "${TSX_PRELOAD}" "${CLI_ENTRY}" "$@"\n`;
  await writeFile(wrapper, script, 'utf-8');
  await chmod(wrapper, 0o755);
  return wrapper;
}

function git(repoDir: string, args: string[]) {
  return spawnSync('git', args, {
    cwd: repoDir,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
    },
  });
}

function runCli(wrapper: string, args: string[]) {
  return spawnSync(wrapper, args, {
    encoding: 'utf8',
    timeout: 60_000,
  });
}

describe('git-merge temporary Git repository end-to-end', () => {
  it('drives real `git merge` (clean across renumbered IDs + conflict) inside a temporary Git repository', async () => {
    const workRoot = await makeTempDir('ifc-lite-git-merge-e2e-');
    const repoDir = join(workRoot, 'repo');
    const wrapper = await createDriverWrapper(workRoot);

    execFileSync('git', ['init', '-b', 'main', repoDir], { encoding: 'utf8' });
    expect(git(repoDir, ['config', 'merge.ifc.name', 'IFC semantic three-way merge driver']).status).toBe(0);
    expect(git(repoDir, ['config', 'merge.ifc.driver', `${wrapper} git-merge %O %A %B %L %P`]).status).toBe(0);
    await writeFile(join(repoDir, '.gitattributes'), '*.ifc merge=ifc\n', 'utf-8');

    const modelPath = join(repoDir, 'building.ifc');
    await writeFile(modelPath, modelText(), 'utf-8');
    expect(git(repoDir, ['add', '.gitattributes', 'building.ifc']).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Initial model']).status).toBe(0);

    // Commit ours on `main`: edit Wall A name and FireRating.
    await writeFile(modelPath, modelText({ wallAName: 'Wall A Edited', wallAFire: '2HR' }), 'utf-8');
    expect(git(repoDir, ['add', 'building.ifc']).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Update Wall A']).status).toBe(0);

    // Branch `feature-clean` from base, editing Wall B with completely renumbered & reordered STEP IDs.
    expect(git(repoDir, ['checkout', '-b', 'feature-clean', 'HEAD~1']).status).toBe(0);
    const renumberedTheirs = renumberStepIds(modelText({ wallBName: 'Wall B Feature' }), {
      random: seededRandom(123),
      reorder: true,
    }).text;
    await writeFile(modelPath, renumberedTheirs, 'utf-8');
    expect(git(repoDir, ['add', 'building.ifc']).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Update Wall B with renumbered IDs']).status).toBe(0);

    // Switch back to `main` and merge `feature-clean` -> clean automatic merge!
    expect(git(repoDir, ['checkout', 'main']).status).toBe(0);
    const cleanMerge = git(repoDir, ['merge', '--no-edit', 'feature-clean']);
    expect(cleanMerge.status, cleanMerge.stderr).toBe(0);

    const mergedBytes = new Uint8Array(await readFile(modelPath));
    const store = await parseIfcBytes(mergedBytes, 'building.ifc');
    expect(extractLengthUnitScale(store.source, store.entityIndex)).toBeCloseTo(1.0, 6);
    const wallAId = [...store.entityIndex.byType.get('IFCWALL')!].find(
      (id) => store.entities.getGlobalId(id) === guid('WALA'),
    )!;
    const wallBId = [...store.entityIndex.byType.get('IFCWALL')!].find(
      (id) => store.entities.getGlobalId(id) === guid('WALB'),
    )!;
    expect(store.entities.getName(wallAId)).toBe('Wall A Edited');
    expect(store.entities.getName(wallBId)).toBe('Wall B Feature');
    expect(
      extractPropertiesOnDemand(store, wallAId)
        .find((p) => p.name === 'Pset_WallCommon')
        ?.properties.find((p) => p.name === 'FireRating')?.value,
    ).toBe('2HR');
    expect(spatialContainerPath(store, wallAId)).toBe('Project/Level 1');
    expect(spatialContainerPath(store, wallBId)).toBe('Project/Level 1');

    // Real conflict in Git: branch `feature-conflict` edits Wall A's FireRating to 3HR.
    expect(git(repoDir, ['checkout', '-b', 'feature-conflict', 'HEAD~2']).status).toBe(0);
    await writeFile(modelPath, modelText({ wallAFire: '3HR' }), 'utf-8');
    expect(git(repoDir, ['add', 'building.ifc']).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Conflicting FireRating 3HR']).status).toBe(0);

    expect(git(repoDir, ['checkout', 'main']).status).toBe(0);
    const conflictMerge = git(repoDir, ['merge', '--no-edit', 'feature-conflict']);
    expect(conflictMerge.status).not.toBe(0);
    expect(conflictMerge.stdout + conflictMerge.stderr).toContain('CONFLICT');
    expect(conflictMerge.stderr).toContain('Pset_WallCommon:FireRating');

    // Working-tree IFC file stays valid and parseable (never Git text conflict markers).
    const conflictBytes = new Uint8Array(await readFile(modelPath));
    const parsedConflict = parseStep(Buffer.from(conflictBytes).toString('utf-8'));
    expect(parsedConflict.instances.size).toBeGreaterThan(0);
    const conflictStore = await parseIfcBytes(conflictBytes, 'building.ifc');
    expect(conflictStore.entityCount).toBeGreaterThan(0);
    const conflictWallA = [...conflictStore.entityIndex.byType.get('IFCWALL')!].find(
      (id) => conflictStore.entities.getGlobalId(id) === guid('WALA'),
    )!;
    expect(
      extractPropertiesOnDemand(conflictStore, conflictWallA)
        .find((p) => p.name === 'Pset_WallCommon')
        ?.properties.find((p) => p.name === 'FireRating')?.value,
    ).toBe('2HR');
  }, 120_000);

  it('dispatches Git merge driver before global CLI flags for option-like or shell-metacharacter tracked paths', async () => {
    const workRoot = await makeTempDir('ifc-lite-git-merge-flags-');
    const wrapper = await createDriverWrapper(workRoot);

    const tmpBase = join(workRoot, 'base.ifc');
    const tmpOurs = join(workRoot, 'ours.ifc');
    const tmpTheirs = join(workRoot, 'theirs.ifc');
    await writeFile(tmpBase, modelText(), 'utf-8');
    await writeFile(tmpOurs, modelText({ wallAName: 'Wall A HelpPath' }), 'utf-8');
    await writeFile(tmpTheirs, modelText({ wallBName: 'Wall B HelpPath' }), 'utf-8');

    // Tracked path `--help` in Git's 5-arg driver invocation must merge cleanly, not print CLI help.
    const mergeHelpPath = runCli(wrapper, ['git-merge', tmpBase, tmpOurs, tmpTheirs, '7', '--help']);
    expect(mergeHelpPath.status, mergeHelpPath.stderr).toBe(0);
    const mergedHelpStore = await parseIfcBytes(new Uint8Array(await readFile(tmpOurs)), '--help');
    const helpWallA = [...mergedHelpStore.entityIndex.byType.get('IFCWALL')!].find(
      (id) => mergedHelpStore.entities.getGlobalId(id) === guid('WALA'),
    )!;
    const helpWallB = [...mergedHelpStore.entityIndex.byType.get('IFCWALL')!].find(
      (id) => mergedHelpStore.entities.getGlobalId(id) === guid('WALB'),
    )!;
    expect(mergedHelpStore.entities.getName(helpWallA)).toBe('Wall A HelpPath');
    expect(mergedHelpStore.entities.getName(helpWallB)).toBe('Wall B HelpPath');

    // Real `git merge` (invoked through Git's shell) on a tracked file named `$(touch ...).ifc`
    // must merge cleanly without executing shell syntax.
    const shellRepo = join(workRoot, 'shell-repo');
    execFileSync('git', ['init', '-b', 'main', shellRepo], { encoding: 'utf8' });
    expect(git(shellRepo, ['config', 'merge.ifc.name', 'IFC semantic three-way merge driver']).status).toBe(0);
    expect(git(shellRepo, ['config', 'merge.ifc.driver', `${wrapper} git-merge %O %A %B %L %P`]).status).toBe(0);
    await writeFile(join(shellRepo, '.gitattributes'), '*.ifc merge=ifc\n', 'utf-8');
    const pwnFile = join(shellRepo, 'pwn');
    const maliciousName = '$(touch pwn).ifc';
    const maliciousFile = join(shellRepo, maliciousName);
    await writeFile(maliciousFile, modelText(), 'utf-8');
    expect(git(shellRepo, ['add', '.gitattributes', '--', maliciousName]).status).toBe(0);
    expect(git(shellRepo, ['commit', '-m', 'Base hostile filename']).status).toBe(0);
    await writeFile(maliciousFile, modelText({ wallAName: 'Wall A Safe' }), 'utf-8');
    expect(git(shellRepo, ['add', '--', maliciousName]).status).toBe(0);
    expect(git(shellRepo, ['commit', '-m', 'Ours hostile filename']).status).toBe(0);
    expect(git(shellRepo, ['checkout', '-b', 'branch-shell', 'HEAD~1']).status).toBe(0);
    await writeFile(maliciousFile, modelText({ wallBName: 'Wall B Safe' }), 'utf-8');
    expect(git(shellRepo, ['add', '--', maliciousName]).status).toBe(0);
    expect(git(shellRepo, ['commit', '-m', 'Theirs hostile filename']).status).toBe(0);
    expect(git(shellRepo, ['checkout', 'main']).status).toBe(0);
    const realShellMerge = git(shellRepo, ['merge', '--no-edit', 'branch-shell']);
    expect(realShellMerge.status, realShellMerge.stderr).toBe(0);
    expect(existsSync(pwnFile)).toBe(false);
    const safeMerged = await parseIfcBytes(new Uint8Array(await readFile(maliciousFile)), maliciousName);
    const safeWallA = [...safeMerged.entityIndex.byType.get('IFCWALL')!].find(
      (id) => safeMerged.entities.getGlobalId(id) === guid('WALA'),
    )!;
    const safeWallB = [...safeMerged.entityIndex.byType.get('IFCWALL')!].find(
      (id) => safeMerged.entities.getGlobalId(id) === guid('WALB'),
    )!;
    expect(safeMerged.entities.getName(safeWallA)).toBe('Wall A Safe');
    expect(safeMerged.entities.getName(safeWallB)).toBe('Wall B Safe');
  }, 60_000);
});
