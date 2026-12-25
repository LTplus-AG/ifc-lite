/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * End-to-end tests in a real temporary Git repository:
 *   1. `ifc-lite git-setup` prints settings without modifying disk, then
 *      `git-setup --write` writes `.gitattributes` and `.git/config` idempotently.
 *   2. Real `git diff` invokes `ifc-lite git-diff` and outputs element-level
 *      changes instead of raw STEP lines.
 *   3. Real `git merge` invokes `ifc-lite git-merge`:
 *      - Clean merge of diverged branches with renumbered STEP IDs commits
 *        cleanly (exit 0) and reopens with all values, units, and links intact.
 *      - Conflicting edits on the same element's property pause the Git merge
 *        with a conflict (non-zero exit), leave a valid parseable IFC file,
 *        and report the conflict clearly.
 */

import { renumberStepIds } from '@ifc-lite/export';
import { extractLengthUnitScale, extractPropertiesOnDemand, spatialContainerPath } from '@ifc-lite/parser';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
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
    '',
  ].join('\n');
}

function git(cwd: string, args: string[]) {
  return spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
}

async function createDriverWrapper(dir: string): Promise<string> {
  const tsconfigPath = join(dir, 'tsx-tsconfig.json');
  await writeFile(
    tsconfigPath,
    JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} } }),
    'utf-8',
  );
  const wrapperPath = join(dir, 'ifc-lite-driver.sh');
  const script = [
    '#!/usr/bin/env sh',
    `exec env TSX_TSCONFIG_PATH=${JSON.stringify(tsconfigPath)} ${JSON.stringify(process.execPath)} --import ${JSON.stringify(TSX_PRELOAD)} ${JSON.stringify(CLI_ENTRY)} "$@"`,
    '',
  ].join('\n');
  await writeFile(wrapperPath, script, 'utf-8');
  await chmod(wrapperPath, 0o755);
  return wrapperPath.replaceAll('\\', '/');
}

function runCli(wrapper: string, args: string[], cwd?: string) {
  return spawnSync(wrapper, args, { cwd, encoding: 'utf8', timeout: 60_000 });
}

describe('git-setup and temporary Git repository end-to-end', () => {
  it('prints config without writing by default, writes only with --write, and refuses non-repo writes', async () => {
    const workRoot = await makeTempDir('ifc-lite-git-setup-cli-');
    const wrapper = await createDriverWrapper(workRoot);

    const badFlags = runCli(wrapper, ['git-setup', '--local', '--global']);
    expect(badFlags.status).toBe(2);

    const nonRepo = await makeTempDir('ifc-lite-non-repo-');
    const dryRun = runCli(wrapper, ['git-setup', '--repo', nonRepo]);
    expect(dryRun.status, dryRun.stderr).toBe(0);
    expect(existsSync(join(nonRepo, '.gitattributes'))).toBe(false);
    expect(dryRun.stdout).toContain('*.ifc diff=ifc merge=ifc');
    expect(dryRun.stdout).toContain('ifc-lite git-merge %O %A %B %L %P');

    // A spaced executable path is shell-quoted; multi-word commands and Git's placeholders are not.
    const spacedJson = runCli(wrapper, ['git-setup', '--command', '/tmp/my dir/ifc-lite-driver.sh', '--json']);
    expect(spacedJson.status, spacedJson.stderr).toBe(0);
    expect(JSON.parse(spacedJson.stdout).plan.mergeDriver).toBe('"/tmp/my dir/ifc-lite-driver.sh" git-merge %O %A %B %L %P');
    const npxJson = runCli(wrapper, ['git-setup', '--command', 'npx @ifc-lite/cli', '--json']);
    expect(npxJson.status, npxJson.stderr).toBe(0);
    expect(JSON.parse(npxJson.stdout).plan.mergeDriver).toBe('npx @ifc-lite/cli git-merge %O %A %B %L %P');

    const nonRepoWrite = runCli(wrapper, ['git-setup', '--write', '--repo', nonRepo]);
    expect(nonRepoWrite.status).toBe(2);
  }, 60_000);

  it('drives real `git diff` and `git merge` (clean + conflict) inside a temporary Git repository', async () => {
    const workRoot = await makeTempDir('ifc-lite-git-e2e-');
    const repoDir = join(workRoot, 'repo');
    const wrapper = await createDriverWrapper(workRoot);

    execFileSync('git', ['init', '-b', 'main', repoDir], { encoding: 'utf8' });
    const firstWriteRun = runCli(wrapper, ['git-setup', '--write', '--repo', repoDir, '--command', wrapper, '--json']);
    expect(firstWriteRun.status, firstWriteRun.stderr).toBe(0);
    const firstWrite = JSON.parse(firstWriteRun.stdout);
    expect(firstWrite.written).toBe(true);
    expect(firstWrite.attributesStatus).toBe('created');

    // Second `--write` is idempotent and does not duplicate `.gitattributes`.
    const secondWriteRun = runCli(wrapper, ['git-setup', '--write', '--repo', repoDir, '--command', wrapper, '--json']);
    expect(secondWriteRun.status, secondWriteRun.stderr).toBe(0);
    const secondWrite = JSON.parse(secondWriteRun.stdout);
    expect(secondWrite.attributesStatus).toBe('unchanged');
    const attrsText = await readFile(join(repoDir, '.gitattributes'), 'utf-8');
    expect(attrsText.trim().split('\n')).toHaveLength(1);

    // Commit base revision.
    const modelPath = join(repoDir, 'building.ifc');
    await writeFile(modelPath, modelText(), 'utf-8');
    expect(git(repoDir, ['add', '.gitattributes', 'building.ifc']).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Initial model']).status).toBe(0);

    // Verify `git diff` invokes `ifc-lite git-diff` and prints element-level changes.
    await writeFile(modelPath, modelText({ wallAName: 'Wall A Edited', wallAFire: '2HR' }), 'utf-8');
    const diffRun = git(repoDir, ['diff', '--', 'building.ifc']);
    expect(diffRun.status, diffRun.stderr).toBe(0);
    expect(diffRun.stdout).toContain('diff --ifc a/building.ifc b/building.ifc');
    expect(diffRun.stdout).toContain('attr Name: "Wall A" -> "Wall A Edited"');
    expect(diffRun.stdout).toContain('prop Pset_WallCommon.FireRating: "1HR" -> "2HR"');

    // Commit ours on `main`.
    expect(git(repoDir, ['add', 'building.ifc']).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Update Wall A']).status).toBe(0);

    // Create branch `feature-clean` from base commit, editing Wall B + renumbering all STEP IDs.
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

    // Now test a real conflict in Git: branch `feature-conflict` edits Wall A's FireRating to 3HR.
    expect(git(repoDir, ['checkout', '-b', 'feature-conflict', 'HEAD~2']).status).toBe(0);
    await writeFile(modelPath, modelText({ wallAFire: '3HR' }), 'utf-8');
    expect(git(repoDir, ['add', 'building.ifc']).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Conflicting FireRating 3HR']).status).toBe(0);

    expect(git(repoDir, ['checkout', 'main']).status).toBe(0);
    const conflictMerge = git(repoDir, ['merge', '--no-edit', 'feature-conflict']);
    expect(conflictMerge.status).not.toBe(0);
    expect(conflictMerge.stdout + conflictMerge.stderr).toContain('CONFLICT');
    expect(conflictMerge.stderr).toContain('Pset_WallCommon:FireRating');

    // Working-tree IFC file after conflict remains a valid, parseable STEP file.
    const conflictStore = await parseIfcBytes(new Uint8Array(await readFile(modelPath)), 'building.ifc');
    expect(conflictStore.entityCount).toBeGreaterThan(0);

    // Abort conflict and verify that a tracked path with spaces (`models/Main Building.ifc`) works under `git diff` and `git merge`.
    expect(git(repoDir, ['merge', '--abort']).status).toBe(0);
    const spacedDir = join(repoDir, 'models');
    await mkdir(spacedDir, { recursive: true });
    const spacedModel = join(spacedDir, 'Main Building.ifc');
    await writeFile(spacedModel, modelText(), 'utf-8');
    expect(git(repoDir, ['add', 'models/Main Building.ifc']).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Add spaced model path']).status).toBe(0);

    await writeFile(spacedModel, modelText({ wallAName: 'Wall A Spaced Ours' }), 'utf-8');
    const spacedDiff = git(repoDir, ['diff', '--', 'models/Main Building.ifc']);
    expect(spacedDiff.status, spacedDiff.stderr).toBe(0);
    expect(spacedDiff.stdout).toContain('attr Name: "Wall A" -> "Wall A Spaced Ours"');
    expect(git(repoDir, ['add', 'models/Main Building.ifc']).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Ours spaced edit']).status).toBe(0);

    expect(git(repoDir, ['checkout', '-b', 'feature-spaced', 'HEAD~1']).status).toBe(0);
    await writeFile(spacedModel, modelText({ wallBName: 'Wall B Spaced Theirs' }), 'utf-8');
    expect(git(repoDir, ['add', 'models/Main Building.ifc']).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Theirs spaced edit']).status).toBe(0);

    expect(git(repoDir, ['checkout', 'main']).status).toBe(0);
    const spacedMerge = git(repoDir, ['merge', '--no-edit', 'feature-spaced']);
    expect(spacedMerge.status, spacedMerge.stderr).toBe(0);
    const spacedMergedStore = await parseIfcBytes(new Uint8Array(await readFile(spacedModel)), 'Main Building.ifc');
    const spacedWallA = [...spacedMergedStore.entityIndex.byType.get('IFCWALL')!].find(
      (id) => spacedMergedStore.entities.getGlobalId(id) === guid('WALA'),
    )!;
    const spacedWallB = [...spacedMergedStore.entityIndex.byType.get('IFCWALL')!].find(
      (id) => spacedMergedStore.entities.getGlobalId(id) === guid('WALB'),
    )!;
    expect(spacedMergedStore.entities.getName(spacedWallA)).toBe('Wall A Spaced Ours');
    expect(spacedMergedStore.entities.getName(spacedWallB)).toBe('Wall B Spaced Theirs');
  }, 120_000);

  it('never runs a command from a tracked file name and passes the path through unchanged', async () => {
    const workRoot = await makeTempDir('ifc-lite-git-name-');
    const repoDir = join(workRoot, 'repo');
    const wrapper = await createDriverWrapper(workRoot);
    execFileSync('git', ['init', '-b', 'main', repoDir], { encoding: 'utf8' });
    const setupRun = runCli(wrapper, ['git-setup', '--write', '--repo', repoDir, '--command', wrapper]);
    expect(setupRun.status, setupRun.stderr).toBe(0);

    const fileName = '$(touch x).ifc';
    const modelPath = join(repoDir, fileName);
    await writeFile(modelPath, modelText(), 'utf-8');
    expect(git(repoDir, ['add', '-A']).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Base']).status).toBe(0);
    expect(git(repoDir, ['checkout', '-b', 'feature']).status).toBe(0);
    await writeFile(modelPath, modelText({ wallAFire: '3HR' }), 'utf-8');
    expect(git(repoDir, ['commit', '-am', 'Theirs']).status).toBe(0);
    expect(git(repoDir, ['checkout', 'main']).status).toBe(0);
    await writeFile(modelPath, modelText({ wallAFire: '2HR' }), 'utf-8');
    expect(git(repoDir, ['commit', '-am', 'Ours']).status).toBe(0);

    const merge = git(repoDir, ['merge', '--no-edit', 'feature']);
    expect(merge.status).not.toBe(0);
    expect(existsSync(join(repoDir, 'x'))).toBe(false);
    // The driver ran and got the plain path, without additional quotes.
    expect(merge.stderr).toContain(`IFC merge conflict in ${fileName}:`);
  }, 120_000);

  it('dispatches Git merge and diff drivers before global CLI flags when a tracked file is named like an option', async () => {
    const workRoot = await makeTempDir('ifc-lite-git-flag-name-');
    const repoDir = join(workRoot, 'repo');
    const wrapper = await createDriverWrapper(workRoot);
    execFileSync('git', ['init', '-b', 'main', repoDir], { encoding: 'utf8' });
    expect(runCli(wrapper, ['git-setup', '--write', '--repo', repoDir, '--command', wrapper]).status).toBe(0);

    const trickyName = '--out=escaped.ifc';
    const modelPath = join(repoDir, trickyName);
    await writeFile(modelPath, modelText(), 'utf-8');
    expect(git(repoDir, ['add', '--', '.gitattributes', trickyName]).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Base']).status).toBe(0);

    // `git diff` on a file named `--out=escaped.ifc` must succeed and show semantic element changes.
    await writeFile(modelPath, modelText({ wallAName: 'Wall A FlagName' }), 'utf-8');
    const diffRun = git(repoDir, ['diff', '--', trickyName]);
    expect(diffRun.status, diffRun.stderr).toBe(0);
    expect(diffRun.stdout).toContain(`diff --ifc a/${trickyName} b/${trickyName}`);
    expect(diffRun.stdout).toContain('attr Name: "Wall A" -> "Wall A FlagName"');
    expect(git(repoDir, ['add', '--', trickyName]).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Ours']).status).toBe(0);

    // `git merge` on `--out=escaped.ifc` must merge into `%A` (NOT redirect to `escaped.ifc` or drop theirs).
    expect(git(repoDir, ['checkout', '-b', 'feature', 'HEAD~1']).status).toBe(0);
    await writeFile(modelPath, modelText({ wallBName: 'Wall B FlagName' }), 'utf-8');
    expect(git(repoDir, ['add', '--', trickyName]).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'Theirs']).status).toBe(0);

    expect(git(repoDir, ['checkout', 'main']).status).toBe(0);
    const mergeRun = git(repoDir, ['merge', '--no-edit', 'feature']);
    expect(mergeRun.status, mergeRun.stderr).toBe(0);
    expect(existsSync(join(repoDir, 'escaped.ifc'))).toBe(false);

    const mergedStore = await parseIfcBytes(new Uint8Array(await readFile(modelPath)), trickyName);
    const wallAId = [...mergedStore.entityIndex.byType.get('IFCWALL')!].find(
      (id) => mergedStore.entities.getGlobalId(id) === guid('WALA'),
    )!;
    const wallBId = [...mergedStore.entityIndex.byType.get('IFCWALL')!].find(
      (id) => mergedStore.entities.getGlobalId(id) === guid('WALB'),
    )!;
    expect(mergedStore.entities.getName(wallAId)).toBe('Wall A FlagName');
    expect(mergedStore.entities.getName(wallBId)).toBe('Wall B FlagName');

    // Direct driver calls through index.ts with `--help` or `--version` as the tracked path must run the driver.
    const tmpBase = join(workRoot, 'o.ifc');
    const tmpOurs = join(workRoot, 'a.ifc');
    const tmpTheirs = join(workRoot, 'b.ifc');
    await writeFile(tmpBase, modelText(), 'utf-8');
    await writeFile(tmpOurs, modelText({ wallAName: 'Wall A HelpPath' }), 'utf-8');
    await writeFile(tmpTheirs, modelText({ wallBName: 'Wall B HelpPath' }), 'utf-8');
    const mergeHelpPath = runCli(wrapper, ['git-merge', tmpBase, tmpOurs, tmpTheirs, '7', '--help']);
    expect(mergeHelpPath.status, mergeHelpPath.stderr).toBe(0);
    expect(mergeHelpPath.stdout).not.toContain('Usage:');
    const mergedHelpStore = await parseIfcBytes(new Uint8Array(await readFile(tmpOurs)), '--help');
    const helpWalls = [...mergedHelpStore.entityIndex.byType.get('IFCWALL')!];
    const helpWallA = helpWalls.find((id) => mergedHelpStore.entities.getGlobalId(id) === guid('WALA'))!;
    const helpWallB = helpWalls.find((id) => mergedHelpStore.entities.getGlobalId(id) === guid('WALB'))!;
    expect(mergedHelpStore.entities.getName(helpWallA)).toBe('Wall A HelpPath');
    expect(mergedHelpStore.entities.getName(helpWallB)).toBe('Wall B HelpPath');

    const diffVersionPath = runCli(wrapper, [
      'git-diff', '--version', tmpBase, '1111111', '100644', tmpOurs, '2222222', '100644',
    ]);
    expect(diffVersionPath.status, diffVersionPath.stderr).toBe(0);
    expect(diffVersionPath.stdout).toContain('diff --ifc a/--version b/--version');
    expect(diffVersionPath.stdout).toContain('Wall B HelpPath');
  }, 120_000);

  it('refuses symlinked .gitattributes before mutating git config and emits valid Git config & shell quoting', async () => {
    const workRoot = await makeTempDir('ifc-lite-git-setup-hardening-');
    const repoDir = join(workRoot, 'repo');
    const outsideTarget = join(workRoot, 'outside.txt');
    const wrapper = await createDriverWrapper(workRoot);
    execFileSync('git', ['init', '-b', 'main', repoDir], { encoding: 'utf8' });
    await writeFile(outsideTarget, 'untouched\n', 'utf-8');
    await symlink(outsideTarget, join(repoDir, '.gitattributes'));

    const symlinkWrite = runCli(wrapper, ['git-setup', '--write', '--repo', repoDir, '--command', wrapper]);
    expect(symlinkWrite.status).toBe(2);
    expect(await readFile(outsideTarget, 'utf-8')).toBe('untouched\n');
    expect(git(repoDir, ['config', '--local', '--get', 'diff.ifc.command']).status).not.toBe(0);
    expect(git(repoDir, ['config', '--local', '--get', 'merge.ifc.driver']).status).not.toBe(0);

    // Printed gitConfigSnippet for a path with spaces must round-trip through real `git config -f`.
    const spacedRes = runCli(wrapper, ['git-setup', '--command', '/tmp/my dir/x.sh', '--json']);
    expect(spacedRes.status, spacedRes.stderr).toBe(0);
    const spacedPlan = JSON.parse(spacedRes.stdout).plan;
    const cfgPath = join(workRoot, 'snippet.gitconfig');
    await writeFile(cfgPath, spacedPlan.gitConfigSnippet + '\n', 'utf-8');
    const readBackDiff = git(repoDir, ['config', '-f', cfgPath, '--get', 'diff.ifc.command']);
    expect(readBackDiff.status, readBackDiff.stderr).toBe(0);
    expect(readBackDiff.stdout.trim()).toBe(spacedPlan.diffCommand);
    const readBackMerge = git(repoDir, ['config', '-f', cfgPath, '--get', 'merge.ifc.driver']);
    expect(readBackMerge.status, readBackMerge.stderr).toBe(0);
    expect(readBackMerge.stdout.trim()).toBe(spacedPlan.mergeDriver);

    // Printed gitCommands must shell-quote values so `$(...)` is not executed when pasted into sh.
    const pwnFile = join(workRoot, 'pwn');
    const cmdSubRes = runCli(wrapper, ['git-setup', '--command', `/tmp/$(touch ${pwnFile})/ifc-lite`, '--json']);
    expect(cmdSubRes.status, cmdSubRes.stderr).toBe(0);
    const cmdSubPlan = JSON.parse(cmdSubRes.stdout).plan;
    for (const cmd of cmdSubPlan.gitCommands as string[]) {
      const pasted = spawnSync('sh', ['-c', cmd], { cwd: repoDir, encoding: 'utf8', timeout: 15_000 });
      expect(pasted.status, pasted.stderr).toBe(0);
    }
    expect(existsSync(pwnFile)).toBe(false);
    expect(git(repoDir, ['config', '--local', '--get', 'diff.ifc.command']).stdout.trim()).toBe(cmdSubPlan.diffCommand);
    expect(git(repoDir, ['config', '--local', '--get', 'merge.ifc.driver']).stdout.trim()).toBe(cmdSubPlan.mergeDriver);

    // Backslash paths are quoted with escaped backslashes; ~/ paths leave ~/ unquoted so tilde expands.
    const winRes = runCli(wrapper, ['git-setup', '--command', 'C:\\tools\\ifc-lite.cmd', '--json']);
    expect(winRes.status, winRes.stderr).toBe(0);
    expect(JSON.parse(winRes.stdout).plan.diffCommand).toBe('"C:\\\\tools\\\\ifc-lite.cmd" git-diff');
    const tildeRes = runCli(wrapper, ['git-setup', '--command', '~/my tools/ifc-lite', '--json']);
    expect(tildeRes.status, tildeRes.stderr).toBe(0);
    expect(JSON.parse(tildeRes.stdout).plan.diffCommand).toBe('~/"my tools/ifc-lite" git-diff');

    // Later override in `.gitattributes` (`*.ifc -diff -merge`) must cause `--write` to append an effective rule (r5056088834).
    const overrideRepo = join(workRoot, 'override-repo');
    execFileSync('git', ['init', '-b', 'main', overrideRepo], { encoding: 'utf8' });
    await writeFile(join(overrideRepo, '.gitattributes'), '*.ifc diff=ifc merge=ifc\n*.ifc -diff -merge\n', 'utf-8');
    const overrideWrite = runCli(wrapper, ['git-setup', '--write', '--repo', overrideRepo, '--command', wrapper, '--json']);
    expect(overrideWrite.status, overrideWrite.stderr).toBe(0);
    expect(JSON.parse(overrideWrite.stdout).attributesStatus).toBe('updated');
    const checkAttr = git(overrideRepo, ['check-attr', 'diff', 'merge', '--', 'model.ifc']);
    expect(checkAttr.status, checkAttr.stderr).toBe(0);
    expect(checkAttr.stdout).toContain('diff: ifc');
    expect(checkAttr.stdout).toContain('merge: ifc');
  }, 60_000);
});
