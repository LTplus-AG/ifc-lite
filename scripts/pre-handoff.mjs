/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planRuns } from './lib/revert-oracle-plan-runs.mjs';
import { resolveCommand } from './lib/revert-oracle-run-plan.mjs';
import { classifyDiff, parseNameStatus } from './lib/revert-oracle.mjs';
import { discoverOracles, oracleArgs } from './revert-oracle-discover.mjs';
import { ciMirrorGates, UI_DRIFT } from './lib/pre-handoff-ci-mirror.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';

export function gateCommands(base) {
  return [
    { name: 'source-text-assertions', args: ['scripts/check-source-text-assertions.mjs', '--base', base], deps: ['typescript'] },
    { name: 'icon-standard', args: ['scripts/check-icon-standard.mjs'] },
    { name: 'test-wiring', args: ['scripts/check-test-wiring.mjs'] },
    { name: 'test-teardown-order', args: ['scripts/check-test-teardown-order.mjs'], deps: ['typescript'] },
    { name: 'module-size', args: ['scripts/check-module-size.mjs', '--base', base] },
    { name: 'ci-path-coverage', args: ['scripts/check-ci-path-coverage.mjs'] },
    { name: 'ci-aggregate-coverage', args: ['scripts/check-ci-aggregate-coverage.mjs'] },
    { name: 'workflow-report-paths', args: ['scripts/check-workflow-report-paths.mjs'], deps: ['yaml'] },
    { name: 'agents-md-size', args: ['scripts/check-agents-md-size.mjs'] },
    { name: 'silent-revert', args: ['scripts/check-silent-revert.mjs', '--base', base] },
    { name: 'no-retained-evidence', args: ['scripts/check-no-retained-evidence.mjs', '--base', base] },
    { name: 'license-headers', args: ['scripts/add-license-headers.mjs', '--check'] },
    { name: 'pr-review-signal lanes', args: ['--test', '--test-name-pattern=the REAL test.yml derives', 'scripts/lib/pr-review-signal.test.mjs'] },
    { name: 'retained-free viewer', args: ['scripts/check-viewer-retained-free.mjs'], needs: 'apps/viewer/dist' },
  ];
}

export function missingDependencies(root, dependencies = []) {
  const require = createRequire(resolve(root, 'package.json'));
  return dependencies.filter((dependency) => {
    try { require.resolve(dependency); return false; }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; return true; }
  });
}

/** Keep failures distinct from unavailable prerequisites; always finish the table. */
export function runGates(root, commands, log = console.log) {
  return commands.map(({ name, args, deps, needs, unavailable }) => {
    const missing = missingDependencies(root, deps);
    const reason = unavailable || (missing.length ? `missing ${missing.join(', ')}; run pnpm install`
      : needs && !existsSync(resolve(root, needs)) ? `${needs} absent; build the default viewer first` : null);
    if (reason) {
      log(`SKIPPED ${name}: ${reason}`);
      return { gate: name, result: 'SKIPPED', detail: reason };
    }
    log(`\nRUN node ${args.join(' ')}`);
    const run = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    if (run.stdout) log(run.stdout.trimEnd());
    if (run.stderr) log(run.stderr.trimEnd());
    const result = run.status === 0 && !run.error && !run.signal ? 'PASS' : 'FAIL';
    return { gate: name, result, detail: run.error?.message ?? `exit ${run.status}${run.signal ? ` (${run.signal})` : ''}` };
  });
}

/** Workspace packages a test dir loads (transitively) whose build output is absent. */
function unbuiltWorkspaceDeps(dir, seen = new Set(), top = true) {
  const manifest = resolve(dir, 'package.json');
  if (!existsSync(manifest)) return [];
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
  const deps = top ? { ...pkg.dependencies, ...pkg.devDependencies } : pkg.dependencies;
  const unbuilt = [];
  for (const [name, spec] of Object.entries(deps ?? {})) {
    const depDir = resolve(dir, 'node_modules', name);
    if (!String(spec).startsWith('workspace:') || seen.has(name) || !existsSync(depDir)) continue;
    seen.add(name);
    const dep = JSON.parse(readFileSync(resolve(depDir, 'package.json'), 'utf8'));
    if (dep.scripts?.build && dep.main && !existsSync(resolve(depDir, dep.main))) unbuilt.push(name);
    unbuilt.push(...unbuiltWorkspaceDeps(depDir, seen, false));
  }
  return unbuilt;
}

/** Any reference to the harness module, static or dynamic. */
const CONTRAST_HARNESS_IMPORT = /['"][^'"]*\/(?:render-harness|rendered-text-contrast)(?:\.[jt]sx?)?['"]/;
const contrastBrowserByRoot = new Map();

/** Which browser the viewer's contrast harness would use under the revert
 *  oracle, which runs tests with `CI=1`: asks the harness's own resolver. */
export function probeContrastBrowser(root) {
  if (contrastBrowserByRoot.has(root)) return contrastBrowserByRoot.get(root);
  const code = "const { resolveHostContrastBrowser } = await import('./src/test/contrast/browser-resolution.ts');"
    + "process.stdout.write(resolveHostContrastBrowser({ ...process.env, CI: '1' }).source);";
  const probe = spawnSync(process.execPath, ['--import', 'tsx/esm', '--input-type=module', '-e', code],
    { cwd: resolve(root, 'apps/viewer'), encoding: 'utf8', timeout: 60000 });
  if (probe.status !== 0) throw new Error(`contrast browser probe failed: ${(probe.stderr || probe.error?.message || '').trim()}`);
  contrastBrowserByRoot.set(root, probe.stdout.trim());
  return contrastBrowserByRoot.get(root);
}

/** Preflight derived runners so a missing local toolchain is explicitly skipped. */
export function oraclePrerequisites(root, oracle, base, contrastBrowser = probeContrastBrowser) {
  const tests = oracle.test ? [oracle.test] : classifyDiff(parseNameStatus(execFileSync('git',
    ['diff', '--name-status', `${base}...HEAD`], { cwd: root, encoding: 'utf8' }))).test
    .map((entry) => entry.path).filter((path) => existsSync(resolve(root, path)));
  const missing = new Set();
  for (const { runner, dir } of planRuns(tests, root).plans) {
    if (!runner) continue; // An unsupported adapter is a failure, not a dependency skip.
    const command = resolveCommand(runner.bin, dir, root);
    if (!command) missing.add(`${runner.bin} (run pnpm install)`);
    else if (['cargo', 'python3'].includes(runner.bin)) {
      const probe = spawnSync(command.bin, [...command.prefix, '--version'], { cwd: root, encoding: 'utf8', timeout: 10000 });
      if (probe.error?.code === 'ENOENT' || probe.status !== 0) missing.add(`${runner.bin} toolchain`);
    }
    for (const dependency of runner.args.filter((arg) => ['tsx', 'tsx/esm'].includes(arg))) {
      if (missingDependencies(dir, [dependency]).length) missing.add(`${dependency} (run pnpm install)`);
    }
    const unbuilt = unbuiltWorkspaceDeps(dir);
    if (unbuilt.length) missing.add(`built packages (${unbuilt.length} unbuilt, e.g. ${unbuilt.slice(0, 3).join(', ')}; run pnpm build)`);
  }
  // Under the oracle's CI=1 the harness fails at launch instead of skipping,
  // which would read as a regression; name the missing browser instead.
  const contrastTests = tests.filter((path) => /\.test\.tsx?$/.test(path)
    && CONTRAST_HARNESS_IMPORT.test(readFileSync(resolve(root, path), 'utf8')));
  if (contrastTests.length > 0) {
    let browser;
    try { browser = contrastBrowser(root); }
    catch (error) { missing.add(`a contrast browser answer (${error.message.split('\n')[0]})`); }
    if (browser === 'missing') {
      missing.add(`Google Chrome for the contrast harness (${contrastTests.length} test file(s); `
        + 'install it or set IFCLITE_TEST_CHROME_EXECUTABLE)');
    }
  }
  return missing.size ? `unavailable prerequisites: ${[...missing].join(', ')}` : null;
}

export function main(argv = process.argv.slice(2), root = fileURLToPath(new URL('..', import.meta.url)), commands = gateCommands) {
  let base = 'origin/main';
  if (argv.length) {
    if (argv.length !== 2 || argv[0] !== '--base' || !argv[1]) throw new Error('Usage: node scripts/pre-handoff.mjs [--base origin/main]');
    base = argv[1];
  }
  // A dirty/untracked manifest would otherwise silently escape HEAD discovery.
  const status = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();
  if (status) throw new Error('Commit local changes before pre-handoff; mutation checks require a clean tree.');
  const baseMissing = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { cwd: root }).status === 0
    ? null : `${base} not found; run git fetch origin main`;
  const diff = baseMissing ? [] : execFileSync('git', ['diff', '--name-only', '-z', `${base}...HEAD`], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  console.log(baseMissing ? `Pre-handoff: ${baseMissing}; diff-scoped gates are skipped.`
    : `Pre-handoff: ${diff.length} changed paths vs ${base}; global CI invariants scan their full input scope.`);
  let oracles = [], discoveryError;
  if (!baseMissing) {
    try { oracles = discoverOracles(root, base); }
    catch (error) { discoveryError = error.message; }
  }
  const results = runGates(root, commands(base).map((gate) => (baseMissing && gate.args.includes(base) ? { ...gate, unavailable: baseMissing } : gate)));
  results.push(baseMissing ? { gate: 'oracle discovery', result: 'SKIPPED', detail: baseMissing }
    : { gate: 'oracle discovery', result: discoveryError ? 'FAIL' : 'PASS', detail: discoveryError ?? `${oracles.length} added manifests` });
  for (const oracle of oracles) {
    // The existing oracle derives each language's runner and validates actual
    // assertion evidence. Missing tooling remains a visible failure to explain,
    // unless the entire dependency installation is unavailable up front.
    let unavailable;
    try { unavailable = oraclePrerequisites(root, oracle, base); }
    catch (error) { results.push({ gate: oracle.manifest, result: 'FAIL', detail: error.message }); continue; }
    const deps = oracle.test && /\.[cm]?tsx?$/.test(oracle.test) ? ['typescript'] : [];
    results.push(...runGates(root, [{ name: oracle.manifest, deps, unavailable, args: [
      'scripts/check-test-revert-oracle.mjs', '--base', base, '--ci', '--json',
      '--verify-restored', '--timeout-ms', '120000', ...oracleArgs([oracle]),
    ] }]));
  }
  // The two PR-only CI gates agents kept failing late, invoked exactly as test.yml does.
  const production = baseMissing ? [] : classifyDiff(parseNameStatus(execFileSync('git',
    ['diff', '--name-status', `${base}...HEAD`], { cwd: root, encoding: 'utf8' }))).production;
  let mirror;
  try {
    mirror = ciMirrorGates({
      base, baseMissing, paths: diff, production, oracleArgs: oracleArgs(oracles),
      workflowText: readFileSync(resolve(root, '.github/workflows/test.yml'), 'utf8'),
      // The diff's own tests plus every manifest slice's --test witness.
      prerequisites: () => [{}, ...oracles].map((oracle) => oraclePrerequisites(root, oracle, base))
        .filter(Boolean).join('; ') || null,
    });
  } catch (error) { mirror = [UI_DRIFT]; results.push({ gate: 'CI mirror', result: 'FAIL', detail: error.message }); }
  results.push(...runGates(root, mirror));
  // Every diff-scoped gate above is SKIPPED without a base; that is not a passing handoff.
  if (baseMissing) results.push({ gate: 'base', result: 'FAIL', detail: baseMissing });
  console.table(results);
  return results.some((row) => row.result === 'FAIL') ? 1 : 0;
}

if (isMainEntry(import.meta.url)) {
  try { process.exitCode = main(); }
  catch (error) { console.table([{ gate: 'pre-handoff', result: 'FAIL', detail: error.message }]); process.exitCode = 1; }
}
