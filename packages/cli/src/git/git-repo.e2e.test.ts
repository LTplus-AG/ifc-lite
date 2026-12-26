/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * End-to-end tests in a real temporary Git repository for `git-setup` and `git-diff`:
 *   1. `ifc-lite git-setup` prints diff-only config without modifying disk, then
 *      `git-setup --write` writes `.gitattributes` (`*.ifc diff=ifc`, no merge driver)
 *      and `.git/config` (`diff.ifc.command`) idempotently, respecting later overrides
 *      and preserving non-UTF-8 bytes in `.gitattributes`.
 *   2. Real `git diff` invokes `ifc-lite git-diff` and outputs element-level
 *      changes instead of raw STEP lines, including for tracked files named like
 *      CLI options (`--out=x.ifc`, `--help`) or shell metacharacters.
 */

import { renumberStepIds } from '@ifc-lite/export';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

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

describe('git-setup and git-diff temporary Git repository end-to-end', () => {
  it('prints diff-only config without writing by default, writes only with --write, and refuses non-repo writes', async () => {
    const workRoot = await makeTempDir('ifc-lite-git-setup-cli-');
    const wrapper = await createDriverWrapper(workRoot);

    const badFlags = runCli(wrapper, ['git-setup', '--local', '--global']);
    expect(badFlags.status).toBe(2);

    const nonRepo = await makeTempDir('ifc-lite-non-repo-');
    const dryRun = runCli(wrapper, ['git-setup', '--repo', nonRepo]);
    expect(dryRun.status, dryRun.stderr).toBe(0);
    expect(existsSync(join(nonRepo, '.gitattributes'))).toBe(false);
    expect(dryRun.stdout).toContain('*.ifc diff=ifc');
    expect(dryRun.stdout).toContain('ifc-lite git-diff');
    expect(dryRun.stdout).not.toContain('merge=ifc');
    expect(dryRun.stdout).not.toContain('git-merge');

    // A spaced executable path is shell-quoted; multi-word commands (including an existing executable + script) are not.
    const spacedJson = runCli(wrapper, ['git-setup', '--command', '/tmp/my dir/ifc-lite-driver.sh', '--json']);
    expect(spacedJson.status, spacedJson.stderr).toBe(0);
    expect(JSON.parse(spacedJson.stdout).plan.diffCommand).toBe("'/tmp/my dir/ifc-lite-driver.sh' git-diff");
    const nodeCmdJson = runCli(wrapper, ['git-setup', '--command', `${process.execPath} /opt/cli.js`, '--json']);
    expect(nodeCmdJson.status, nodeCmdJson.stderr).toBe(0);
    expect(JSON.parse(nodeCmdJson.stdout).plan.diffCommand).toBe(`${process.execPath} /opt/cli.js git-diff`);
    const npxJson = runCli(wrapper, ['git-setup', '--command', 'npx @ifc-lite/cli', '--json']);
    expect(npxJson.status, npxJson.stderr).toBe(0);
    expect(JSON.parse(npxJson.stdout).plan.diffCommand).toBe('npx @ifc-lite/cli git-diff');

    const nonRepoWrite = runCli(wrapper, ['git-setup', '--write', '--repo', nonRepo]);
    expect(nonRepoWrite.status).toBe(2);
  }, 60_000);

  it('drives real `git diff` inside a temporary Git repository without raw STEP noise', async () => {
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
    expect(JSON.parse(secondWriteRun.stdout).attributesStatus).toBe('unchanged');

    const gitattributes = await readFile(join(repoDir, '.gitattributes'), 'utf-8');
    expect(gitattributes.trim()).toBe('*.ifc diff=ifc');
    const gitConfig = execFileSync('git', ['config', '--local', '--list'], { cwd: repoDir, encoding: 'utf8' });
    expect(gitConfig).toContain('diff.ifc.command=');
    expect(gitConfig).not.toContain('merge.ifc.');

    // Commit base model on main.
    const modelPath = join(repoDir, 'building.ifc');
    await writeFile(modelPath, modelText(), 'utf-8');
    expect(git(repoDir, ['add', '.gitattributes', 'building.ifc']).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'base model']).status).toBe(0);

    // Edit Wall A's FireRating and renumber every STEP ID; `git diff` must show semantic change only.
    const edited = renumberStepIds(modelText({ wallAFire: '2HR' }), {
      random: seededRandom(101),
      reorder: true,
    }).text;
    await writeFile(modelPath, edited, 'utf-8');
    const diffOut = git(repoDir, ['diff', 'building.ifc']);
    expect(diffOut.status, diffOut.stderr).toBe(0);
    expect(diffOut.stdout).toContain('diff --ifc a/building.ifc b/building.ifc');
    expect(diffOut.stdout).toContain('Pset_WallCommon.FireRating');
    expect(diffOut.stdout).toContain('1HR');
    expect(diffOut.stdout).toContain('2HR');
    expect(diffOut.stdout).not.toContain('IFCPROJECT');
  }, 60_000);

  it('dispatches Git external diff before global CLI flags when tracked filenames look like options or shell syntax', async () => {
    const workRoot = await makeTempDir('ifc-lite-git-optname-');
    const repoDir = join(workRoot, 'repo');
    const wrapper = await createDriverWrapper(workRoot);

    execFileSync('git', ['init', '-b', 'main', repoDir], { encoding: 'utf8' });
    const setup = runCli(wrapper, ['git-setup', '--write', '--repo', repoDir, '--command', wrapper]);
    expect(setup.status, setup.stderr).toBe(0);

    const optFile = '--out=redirect.ifc';
    const helpFile = '--help';
    const shellFile = '$(touch pwned.txt).ifc';
    // Also attach `diff=ifc` to `--help` directly so Git invokes the driver with exact `--help` as path.
    await writeFile(join(repoDir, '.gitattributes'), '*.ifc diff=ifc\n--help diff=ifc\n', 'utf-8');
    await writeFile(join(repoDir, optFile), modelText({ wallAName: 'Base Opt' }), 'utf-8');
    await writeFile(join(repoDir, helpFile), modelText({ wallAName: 'Base Help' }), 'utf-8');
    await writeFile(join(repoDir, shellFile), modelText({ wallAName: 'Base Shell' }), 'utf-8');
    expect(git(repoDir, ['add', '--', '.gitattributes', optFile, helpFile, shellFile]).status).toBe(0);
    expect(git(repoDir, ['commit', '-m', 'base']).status).toBe(0);

    await writeFile(join(repoDir, optFile), modelText({ wallAName: 'Edited Opt' }), 'utf-8');
    await writeFile(join(repoDir, helpFile), modelText({ wallAName: 'Edited Help' }), 'utf-8');
    await writeFile(join(repoDir, shellFile), modelText({ wallAName: 'Edited Shell' }), 'utf-8');

    const diffOpt = git(repoDir, ['diff', '--', optFile]);
    expect(diffOpt.status, diffOpt.stderr).toBe(0);
    expect(diffOpt.stdout).toContain('Edited Opt');
    expect(existsSync(join(repoDir, 'redirect.ifc'))).toBe(false);

    const diffHelp = git(repoDir, ['diff', '--', helpFile]);
    expect(diffHelp.status, diffHelp.stderr).toBe(0);
    expect(diffHelp.stdout).toContain('Edited Help');

    const diffShell = git(repoDir, ['diff', '--', shellFile]);
    expect(diffShell.status, diffShell.stderr).toBe(0);
    expect(diffShell.stdout).toContain('Edited Shell');
    expect(existsSync(join(repoDir, 'pwned.txt'))).toBe(false);
  }, 60_000);

  it('refuses symlinked .gitattributes before mutating git config, respects later overrides, and preserves non-UTF-8 bytes', async () => {
    const workRoot = await makeTempDir('ifc-lite-git-setup-hardening-');
    const repoDir = join(workRoot, 'repo');
    const outsideTarget = join(workRoot, 'outside.txt');
    const wrapper = await createDriverWrapper(workRoot);

    execFileSync('git', ['init', '-b', 'main', repoDir], { encoding: 'utf8' });
    await writeFile(outsideTarget, 'untouched\n', 'utf-8');
    await symlink(outsideTarget, join(repoDir, '.gitattributes'));

    const refused = runCli(wrapper, ['git-setup', '--write', '--repo', repoDir, '--command', wrapper]);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('symlink');
    expect(await readFile(outsideTarget, 'utf-8')).toBe('untouched\n');
    const cfgAfterRefusal = execFileSync('git', ['config', '--local', '--list'], { cwd: repoDir, encoding: 'utf8' });
    expect(cfgAfterRefusal).not.toContain('diff.ifc.command=');

    // Replace symlink with a `.gitattributes` containing non-UTF-8 bytes and an existing `*.ifc -diff` rule.
    await rm(join(repoDir, '.gitattributes'));
    const latin1Comment = Buffer.from('# Kommentar: W\u00e4nde\n*.ifc diff=ifc\n*.ifc -diff\n', 'latin1');
    await writeFile(join(repoDir, '.gitattributes'), latin1Comment);

    // Without `--force`, `git-setup --write` refuses to override `*.ifc -diff` (G9).
    const refusedOverride = runCli(wrapper, ['git-setup', '--write', '--repo', repoDir, '--command', wrapper]);
    expect(refusedOverride.status).toBe(2);
    expect(refusedOverride.stderr).toContain('*.ifc -diff');
    expect((await readFile(join(repoDir, '.gitattributes'))).equals(latin1Comment)).toBe(true);

    // With `--force`, it appends raw ASCII bytes (preserving Latin-1), warns, and verifies `git check-attr`.
    const forced = runCli(wrapper, ['git-setup', '--write', '--force', '--repo', repoDir, '--command', wrapper, '--json']);
    expect(forced.status, forced.stderr).toBe(0);
    const forcedJson = JSON.parse(forced.stdout);
    expect(forcedJson.attributesStatus).toBe('updated');
    expect(forcedJson.verifiedAttr).toBe('ifc');
    expect(forcedJson.warnings?.some((w: string) => w.includes('*.ifc -diff'))).toBe(true);
    const updatedBytes = await readFile(join(repoDir, '.gitattributes'));
    expect(updatedBytes.subarray(0, latin1Comment.length).equals(latin1Comment)).toBe(true);
    expect(updatedBytes.subarray(latin1Comment.length).equals(Buffer.from('*.ifc diff=ifc\n', 'ascii'))).toBe(true);

    // Replacing a different existing `diff.ifc.command` also refuses without `--force` and warns with `--force` (G9).
    const refusedReplace = runCli(wrapper, ['git-setup', '--write', '--repo', repoDir, '--command', '/usr/local/bin/other-ifc-lite']);
    expect(refusedReplace.status).toBe(2);
    expect(refusedReplace.stderr).toContain('diff.ifc.command');

    // A subfolder `.gitattributes` overriding `*.ifc` refuses without `--force` (G9).
    await mkdir(join(repoDir, 'sub'), { recursive: true });
    await writeFile(join(repoDir, 'sub', '.gitattributes'), '*.ifc -diff\n', 'utf-8');
    const refusedSubfolder = runCli(wrapper, ['git-setup', '--write', '--repo', repoDir, '--command', wrapper]);
    expect(refusedSubfolder.status).toBe(2);
    expect(refusedSubfolder.stderr).toContain('sub/.gitattributes');

    // Glob/macro `.gitattributes` patterns (`models/*.ifc -diff`, `**/*.ifc -diff`, macros) are caught via `git check-attr` (K2).
    const globRepo = join(workRoot, 'glob-repo');
    execFileSync('git', ['init', '-b', 'main', globRepo], { encoding: 'utf8' });
    await mkdir(join(globRepo, 'models'), { recursive: true });
    await writeFile(join(globRepo, 'models', 'x.ifc'), modelText(), 'utf-8');
    expect(git(globRepo, ['add', 'models/x.ifc']).status).toBe(0);
    for (const rule of ['models/*.ifc -diff\n', '**/*.ifc -diff\n', '*.[iI][fF][cC] -diff\n', 'models/** -diff\n', '[attr]nodiff -diff\n*.ifc nodiff\n']) {
      await writeFile(join(globRepo, '.gitattributes'), rule, 'utf-8');
      const refusedGlob = runCli(wrapper, ['git-setup', '--write', '--repo', globRepo, '--command', wrapper]);
      expect(refusedGlob.status, `rule=${rule}`).toBe(2);
      expect(refusedGlob.stderr).toContain('Refusing to override');
    }

    // Non-ASCII path (umlaut) and repos with >200 tracked `.ifc` files are both checked via `ls-files -z` + `check-attr -z --stdin` (L1).
    const umlautRepo = join(workRoot, 'umlaut-repo');
    execFileSync('git', ['init', '-b', 'main', umlautRepo], { encoding: 'utf8' });
    await mkdir(join(umlautRepo, 'Gebäude'), { recursive: true });
    await writeFile(join(umlautRepo, 'Gebäude', 'x.ifc'), modelText(), 'utf-8');
    expect(git(umlautRepo, ['add', 'Gebäude/x.ifc']).status).toBe(0);
    await writeFile(join(umlautRepo, '.gitattributes'), 'Gebäude/*.ifc -diff\n', 'utf-8');
    const refusedUmlaut = runCli(wrapper, ['git-setup', '--write', '--repo', umlautRepo, '--command', wrapper]);
    expect(refusedUmlaut.status).toBe(2);
    expect(refusedUmlaut.stderr).toContain('Gebäude/x.ifc');

    const manyRepo = join(workRoot, 'many-repo');
    execFileSync('git', ['init', '-b', 'main', manyRepo], { encoding: 'utf8' });
    await mkdir(join(manyRepo, 'a'), { recursive: true });
    await mkdir(join(manyRepo, 'z'), { recursive: true });
    const stub = modelText();
    await Promise.all([
      ...Array.from({ length: 250 }, (_, i) => writeFile(join(manyRepo, 'a', `m${String(i).padStart(3, '0')}.ifc`), stub, 'utf-8')),
      writeFile(join(manyRepo, 'z', 'tail.ifc'), stub, 'utf-8'),
    ]);
    expect(git(manyRepo, ['add', 'a', 'z']).status).toBe(0);
    await writeFile(join(manyRepo, '.gitattributes'), 'z/*.ifc -diff\n', 'utf-8');
    const refusedMany = runCli(wrapper, ['git-setup', '--write', '--repo', manyRepo, '--command', wrapper]);
    expect(refusedMany.status).toBe(2);
    expect(refusedMany.stderr).toContain('z/tail.ifc');

    // Shell metacharacters such as `&` or spaces in `--command` are single-quoted and execute safely in Git (G8).
    const specialDir = join(workRoot, 'R&D bin');
    await mkdir(specialDir, { recursive: true });
    const specialWrapper = join(specialDir, 'ifc-lite-driver.sh');
    await writeFile(specialWrapper, await readFile(wrapper, 'utf-8'), 'utf-8');
    await chmod(specialWrapper, 0o755);
    const planRun = runCli(wrapper, ['git-setup', '--command', specialWrapper, '--json']);
    expect(planRun.status, planRun.stderr).toBe(0);
    const { plan } = JSON.parse(planRun.stdout);
    const snippetFile = join(workRoot, 'snippet.gitconfig');
    await writeFile(snippetFile, plan.gitConfigSnippet + '\n', 'utf-8');
    const parsedDiffCmd = execFileSync('git', ['config', '--file', snippetFile, 'diff.ifc.command'], { encoding: 'utf8' }).trim();
    expect(parsedDiffCmd).toBe(`'${specialWrapper}' git-diff`);

    // End-to-end check that Git invokes the `R&D bin` path without `&` splitting the command.
    const rdRepo = join(workRoot, 'rd-repo');
    execFileSync('git', ['init', '-b', 'main', rdRepo], { encoding: 'utf8' });
    const rdSetup = runCli(wrapper, ['git-setup', '--write', '--repo', rdRepo, '--command', specialWrapper]);
    expect(rdSetup.status, rdSetup.stderr).toBe(0);
    await writeFile(join(rdRepo, 'm.ifc'), modelText({ wallAName: 'Before' }), 'utf-8');
    expect(git(rdRepo, ['add', '.gitattributes', 'm.ifc']).status).toBe(0);
    expect(git(rdRepo, ['commit', '-m', 'base']).status).toBe(0);
    await writeFile(join(rdRepo, 'm.ifc'), modelText({ wallAName: 'After' }), 'utf-8');
    const rdDiff = git(rdRepo, ['diff', 'm.ifc']);
    expect(rdDiff.status, rdDiff.stderr).toBe(0);
    expect(rdDiff.stdout).toContain('After');

    // Pure rename (`git mv` + `git diff --cached -M`) prints both old and new filenames (G6).
    expect(git(rdRepo, ['checkout', '--', 'm.ifc']).status).toBe(0);
    expect(git(rdRepo, ['mv', 'm.ifc', 'renamed.ifc']).status).toBe(0);
    const renameDiff = git(rdRepo, ['diff', '--cached', '-M']);
    expect(renameDiff.status, renameDiff.stderr).toBe(0);
    expect(renameDiff.stdout).toContain('diff --ifc a/m.ifc b/renamed.ifc');
    expect(renameDiff.stdout).toContain('rename from m.ifc');
    expect(renameDiff.stdout).toContain('rename to renamed.ifc');
    expect(git(rdRepo, ['reset', '--hard', 'HEAD']).status).toBe(0);

    // Conflicted file during `git diff --cached` prints `* Unmerged path` and does not abort later files (G7).
    await writeFile(join(rdRepo, 'other.ifc'), modelText({ wallAName: 'Other Base' }), 'utf-8');
    expect(git(rdRepo, ['add', 'other.ifc']).status).toBe(0);
    expect(git(rdRepo, ['commit', '-m', 'add other']).status).toBe(0);
    expect(git(rdRepo, ['checkout', '-b', 'side']).status).toBe(0);
    await writeFile(join(rdRepo, 'm.ifc'), modelText({ wallAName: 'Side Edit' }), 'utf-8');
    expect(git(rdRepo, ['commit', '-am', 'side edit']).status).toBe(0);
    expect(git(rdRepo, ['checkout', 'main']).status).toBe(0);
    await writeFile(join(rdRepo, 'm.ifc'), modelText({ wallAName: 'Main Edit' }), 'utf-8');
    expect(git(rdRepo, ['commit', '-am', 'main edit']).status).toBe(0);
    const mergeRes = git(rdRepo, ['merge', 'side']);
    expect(mergeRes.status).not.toBe(0);
    await writeFile(join(rdRepo, 'other.ifc'), modelText({ wallAName: 'Other Staged' }), 'utf-8');
    expect(git(rdRepo, ['add', 'other.ifc']).status).toBe(0);
    const cachedDiff = git(rdRepo, ['diff', '--cached']);
    expect(cachedDiff.status, cachedDiff.stderr).toBe(0);
    expect(cachedDiff.stdout).toContain('* Unmerged path m.ifc');
    expect(cachedDiff.stdout).toContain('Other Staged');
  }, 60_000);

  it('installs global attributes with --write --global, appends on --force over glob conflicts, and treats --help as path when GIT_DIFF_PATH_COUNTER is set', async () => {
    const workRoot = await makeTempDir('ifc-git-greptile-');
    const wrapper = await createDriverWrapper(workRoot);

    // 1. r5057176348 + G1: --write --global uses XDG default without writing core.attributesfile,
    // preserves [include] attributes, refuses system core.attributesfile, and previews the global path.
    const fakeXdg = join(workRoot, 'xdg');
    const fakeGlobalCfg = join(workRoot, 'global.gitconfig');
    const globalEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: fakeGlobalCfg,
      GIT_CONFIG_NOSYSTEM: '1',
      XDG_CONFIG_HOME: fakeXdg,
    };
    const globalDryRun = spawnSync(wrapper, ['git-setup', '--global', '--command', wrapper], {
      cwd: workRoot, encoding: 'utf8', env: globalEnv,
    });
    expect(globalDryRun.status, globalDryRun.stderr).toBe(0);
    expect(globalDryRun.stdout).toContain(join(fakeXdg, 'git', 'attributes'));
    expect(globalDryRun.stdout).not.toContain('commit with your repository');

    const globalSetup = spawnSync(wrapper, ['git-setup', '--write', '--global', '--command', wrapper, '--json'], {
      cwd: workRoot, encoding: 'utf8', env: globalEnv,
    });
    expect(globalSetup.status, globalSetup.stderr).toBe(0);
    const globalParsed = JSON.parse(globalSetup.stdout);
    expect(globalParsed.attributesStatus).toBe('created');
    expect(globalParsed.attributesPath).toBe(join(fakeXdg, 'git', 'attributes'));
    expect(existsSync(globalParsed.attributesPath)).toBe(true);
    // Must NOT write core.attributesfile to global config (Git reads XDG default natively).
    const writtenCoreAttr = spawnSync('git', ['config', '--global', '--get', 'core.attributesfile'], {
      cwd: workRoot, encoding: 'utf8', env: globalEnv,
    });
    expect(writtenCoreAttr.status).not.toBe(0);
    const globalRepo = join(workRoot, 'no-local-attrs');
    execFileSync('git', ['init', '-b', 'main', globalRepo], { encoding: 'utf8', env: globalEnv });
    const checkedGlobal = execFileSync('git', ['check-attr', 'diff', '--', 'sample.ifc'], {
      cwd: globalRepo, encoding: 'utf8', env: globalEnv,
    });
    expect(checkedGlobal).toContain('diff: ifc');

    // G1a: global [include] sets core.attributesfile with *.png filter=lfs -> must preserve LFS rule and append *.ifc diff=ifc there.
    const incRoot = join(workRoot, 'inc-global');
    await mkdir(incRoot, { recursive: true });
    const incAttrs = join(incRoot, 'user.gitattributes');
    const incSubCfg = join(incRoot, 'extra.gitconfig');
    const incMainCfg = join(incRoot, 'main.gitconfig');
    await writeFile(incAttrs, '*.png filter=lfs\n', 'utf-8');
    await writeFile(incSubCfg, `[core]\n\tattributesfile = ${incAttrs}\n`, 'utf-8');
    await writeFile(incMainCfg, `[include]\n\tpath = ${incSubCfg}\n`, 'utf-8');
    const incEnv = { ...process.env, GIT_CONFIG_GLOBAL: incMainCfg, GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: join(incRoot, 'xdg') };
    const incSetup = spawnSync(wrapper, ['git-setup', '--write', '--global', '--command', wrapper, '--json'], {
      cwd: incRoot, encoding: 'utf8', env: incEnv,
    });
    expect(incSetup.status, incSetup.stderr).toBe(0);
    expect(JSON.parse(incSetup.stdout).attributesPath).toBe(incAttrs);
    const incRepo = join(incRoot, 'repo');
    execFileSync('git', ['init', '-b', 'main', incRepo], { encoding: 'utf8', env: incEnv });
    expect(execFileSync('git', ['check-attr', 'filter', '--', 'a.png'], { cwd: incRepo, encoding: 'utf8', env: incEnv })).toContain('filter: lfs');
    expect(execFileSync('git', ['check-attr', 'diff', '--', 'sample.ifc'], { cwd: incRepo, encoding: 'utf8', env: incEnv })).toContain('diff: ifc');

    // G1b: system config sets core.attributesfile with *.png filter=lfs -> refuse without mutating system file or overriding core.attributesfile.
    const sysRoot = join(workRoot, 'sys-global');
    await mkdir(sysRoot, { recursive: true });
    const sysAttrs = join(sysRoot, 'system.gitattributes');
    const sysCfg = join(sysRoot, 'system.gitconfig');
    const sysGlobalCfg = join(sysRoot, 'global.gitconfig');
    await writeFile(sysAttrs, '*.png filter=lfs\n', 'utf-8');
    await writeFile(sysCfg, `[core]\n\tattributesfile = ${sysAttrs}\n`, 'utf-8');
    const sysEnv = { ...process.env, GIT_CONFIG_SYSTEM: sysCfg, GIT_CONFIG_GLOBAL: sysGlobalCfg, XDG_CONFIG_HOME: join(sysRoot, 'xdg') };
    delete (sysEnv as Record<string, string | undefined>).GIT_CONFIG_NOSYSTEM;
    const sysSetup = spawnSync(wrapper, ['git-setup', '--write', '--global', '--command', wrapper], {
      cwd: sysRoot, encoding: 'utf8', env: sysEnv,
    });
    expect(sysSetup.status).toBe(2);
    expect(sysSetup.stderr).toContain(sysAttrs);
    expect(sysSetup.stderr).toContain('*.ifc diff=ifc');
    const sysRepo = join(sysRoot, 'repo');
    execFileSync('git', ['init', '-b', 'main', sysRepo], { encoding: 'utf8', env: sysEnv });
    expect(execFileSync('git', ['check-attr', 'filter', '--', 'a.png'], { cwd: sysRepo, encoding: 'utf8', env: sysEnv })).toContain('filter: lfs');

    // Should-fix 1: global attributes file with `*.ifc diff=ifc` then `models/*.ifc -diff` refuses without --force, overrides with --force.
    const globGlobalAttrs = join(fakeXdg, 'git', 'attributes');
    await writeFile(globGlobalAttrs, '*.ifc diff=ifc\nmodels/*.ifc -diff\n', 'utf-8');
    const refusedGlobalGlob = spawnSync(wrapper, ['git-setup', '--write', '--global', '--command', wrapper], {
      cwd: workRoot, encoding: 'utf8', env: globalEnv,
    });
    expect(refusedGlobalGlob.status).toBe(2);
    const forcedGlobalGlob = spawnSync(wrapper, ['git-setup', '--write', '--force', '--global', '--command', wrapper, '--json'], {
      cwd: workRoot, encoding: 'utf8', env: globalEnv,
    });
    expect(forcedGlobalGlob.status, forcedGlobalGlob.stderr).toBe(0);
    expect(JSON.parse(forcedGlobalGlob.stdout).attributesStatus).toBe('updated');
    expect(execFileSync('git', ['check-attr', 'diff', '--', 'models/a.ifc'], { cwd: globalRepo, encoding: 'utf8', env: globalEnv })).toContain('diff: ifc');

    // Should-fix 2 (global later non-.ifc rule): warns that a later rule may still turn off IFC diffs.
    await writeFile(globGlobalAttrs, '*.ifc diff=ifc\nmodels/** -diff\n', 'utf-8');
    const warnGlobalRule = spawnSync(wrapper, ['git-setup', '--write', '--global', '--command', wrapper, '--json'], {
      cwd: workRoot, encoding: 'utf8', env: globalEnv,
    });
    expect(warnGlobalRule.status, warnGlobalRule.stderr).toBe(0);
    const warnGlobalParsed = JSON.parse(warnGlobalRule.stdout);
    expect(warnGlobalParsed.warnings?.some((w: string) => w.includes('may still turn off IFC diffs'))).toBe(true);

    // G2: `--force` appends once (and stays unchanged on second `--force`) for patterns unknown to text matching (`models/** -diff`, macros).
    for (const [label, secondRule] of [
      ['dir-glob', 'models/** -diff\n'],
      ['macro', '[attr]noifc -diff\nmodels/*.ifc noifc\n'],
    ] as const) {
      const g2Repo = join(workRoot, `g2-${label}`);
      execFileSync('git', ['init', '-b', 'main', g2Repo], { encoding: 'utf8' });
      await mkdir(join(g2Repo, 'models'), { recursive: true });
      await writeFile(join(g2Repo, 'models', 'house.ifc'), modelText({ wallAName: 'H1' }), 'utf-8');
      await writeFile(join(g2Repo, '.gitattributes'), `*.ifc diff=ifc\n${secondRule}`, 'utf-8');
      expect(git(g2Repo, ['add', '.gitattributes', 'models/house.ifc']).status).toBe(0);
      expect(runCli(wrapper, ['git-setup', '--write', '--repo', g2Repo, '--command', wrapper]).status).toBe(2);
      const force1 = runCli(wrapper, ['git-setup', '--write', '--force', '--repo', g2Repo, '--command', wrapper, '--json']);
      expect(force1.status, `${label} force1: ${force1.stderr}`).toBe(0);
      expect(JSON.parse(force1.stdout).attributesStatus).toBe('updated');
      expect(execFileSync('git', ['check-attr', 'diff', '--', 'models/house.ifc'], { cwd: g2Repo, encoding: 'utf8' })).toContain('diff: ifc');
      const force2 = runCli(wrapper, ['git-setup', '--write', '--force', '--repo', g2Repo, '--command', wrapper, '--json']);
      expect(force2.status, `${label} force2: ${force2.stderr}`).toBe(0);
      expect(JSON.parse(force2.stdout).attributesStatus).toBe('unchanged');
    }

    // 2. r5057176352 + should-fix 2: *.ifc diff=ifc followed by models/*.ifc -diff -> --force appends once;
    // repeated --force with a subfolder .gitattributes conflict stays unchanged instead of duplicating lines.
    const globRepo = join(workRoot, 'glob-override');
    execFileSync('git', ['init', '-b', 'main', globRepo], { encoding: 'utf8' });
    await mkdir(join(globRepo, 'models'), { recursive: true });
    await writeFile(join(globRepo, 'models', 'a.ifc'), modelText({ wallAName: 'M1' }), 'utf-8');
    await writeFile(join(globRepo, '.gitattributes'), '*.ifc diff=ifc\nmodels/*.ifc -diff\n', 'utf-8');
    expect(git(globRepo, ['add', '.gitattributes', 'models/a.ifc']).status).toBe(0);
    const refused = runCli(wrapper, ['git-setup', '--write', '--repo', globRepo, '--command', wrapper]);
    expect(refused.status).toBe(2);
    const forced = runCli(wrapper, ['git-setup', '--write', '--force', '--repo', globRepo, '--command', wrapper, '--json']);
    expect(forced.status, forced.stderr).toBe(0);
    expect(JSON.parse(forced.stdout).attributesStatus).toBe('updated');
    const checkedGlob = execFileSync('git', ['check-attr', 'diff', '--', 'models/a.ifc'], { cwd: globRepo, encoding: 'utf8' });
    expect(checkedGlob).toContain('diff: ifc');
    await writeFile(join(globRepo, 'models', '.gitattributes'), '*.ifc -diff\n', 'utf-8');
    const forcedRepeat1 = runCli(wrapper, ['git-setup', '--write', '--force', '--repo', globRepo, '--command', wrapper, '--json']);
    const forcedRepeat2 = runCli(wrapper, ['git-setup', '--write', '--force', '--repo', globRepo, '--command', wrapper, '--json']);
    expect(JSON.parse(forcedRepeat1.stdout).attributesStatus).toBe('unchanged');
    expect(JSON.parse(forcedRepeat2.stdout).attributesStatus).toBe('unchanged');

    // 3. r5057176362: conflicted tracked path named --help prints `* Unmerged path --help` when GIT_DIFF_PATH_COUNTER is set.
    const unmergedHelp = spawnSync(wrapper, ['git-diff', '--help'], {
      cwd: workRoot, encoding: 'utf8', env: { ...process.env, GIT_DIFF_PATH_COUNTER: '1' },
    });
    expect(unmergedHelp.status, unmergedHelp.stderr).toBe(0);
    expect(unmergedHelp.stdout).toContain('* Unmerged path --help');
    const normalHelp = spawnSync(wrapper, ['git-diff', '--help'], {
      cwd: workRoot, encoding: 'utf8', env: { ...process.env, GIT_DIFF_PATH_COUNTER: '' },
    });
    expect(normalHelp.status, normalHelp.stderr).toBe(0);
    expect(normalHelp.stdout).toContain('ifc-lite git-diff');
  }, 60_000);
});
