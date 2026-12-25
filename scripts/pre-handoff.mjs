/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planRuns } from './lib/revert-oracle-plan-runs.mjs';
import { resolveCommand } from './lib/revert-oracle-run-plan.mjs';
import { classifyDiff, parseNameStatus } from './lib/revert-oracle.mjs';
import { discoverOracles, oracleArgs } from './revert-oracle-discover.mjs';
import { ciMirrorGates, UI_DRIFT } from './lib/pre-handoff-ci-mirror.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';

export function gateCommands(base, tip) {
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
    { name: 'silent-revert', args: ['scripts/check-silent-revert.mjs', '--base', tip] },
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

/** Bounded worker count for read-only gates; override with PRE_HANDOFF_CONCURRENCY. */
export function defaultConcurrency(env = process.env) {
  const raw = env.PRE_HANDOFF_CONCURRENCY;
  if (raw === undefined || raw === '') return Math.min(availableParallelism(), 6);
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`PRE_HANDOFF_CONCURRENCY must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  return parsed;
}

function spawnGate(root, args) {
  return new Promise((resolveRun) => {
    execFile(process.execPath, args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolveRun({ status: 0, signal: null, stdout, stderr, error: null });
      if (typeof err.code === 'number' || err.signal) {
        return resolveRun({ status: typeof err.code === 'number' ? err.code : null, signal: err.signal ?? null, stdout, stderr, error: null });
      }
      resolveRun({ status: null, signal: null, stdout, stderr, error: err });
    });
  });
}

async function executeGates(root, commands, { concurrency } = {}) {
  const slots = new Array(commands.length);
  const runnable = [];
  for (let index = 0; index < commands.length; index += 1) {
    const { name, args, deps, needs, unavailable } = commands[index];
    const missing = missingDependencies(root, deps);
    const reason = unavailable || (missing.length ? `missing ${missing.join(', ')}; run pnpm install`
      : needs && !existsSync(resolve(root, needs)) ? `${needs} absent; build the default viewer first` : null);
    if (reason) slots[index] = { lines: [`SKIPPED ${name}: ${reason}`], row: { gate: name, result: 'SKIPPED', detail: reason } };
    else runnable.push({ index, name, args });
  }
  const workers = Math.max(1, Math.min(concurrency ?? defaultConcurrency(), runnable.length || 1));
  let next = 0;
  const worker = async () => {
    while (next < runnable.length) {
      const { index, name, args } = runnable[next++];
      const run = await spawnGate(root, args);
      const lines = [`\nRUN node ${args.join(' ')}`];
      if (run.stdout) lines.push(run.stdout.trimEnd());
      if (run.stderr) lines.push(run.stderr.trimEnd());
      const result = run.status === 0 && !run.error && !run.signal ? 'PASS' : 'FAIL';
      const detail = run.error?.message ?? `exit ${run.status}${run.signal ? ` (${run.signal})` : ''}`;
      slots[index] = { lines, row: { gate: name, result, detail } };
    }
  };
  if (runnable.length > 0) await Promise.all(Array.from({ length: workers }, worker));
  return slots;
}

function flushSlots(slots, log = console.log) {
  for (const slot of slots) for (const line of slot.lines) log(line);
  return slots.map((slot) => slot.row);
}

/** Keep failures distinct from unavailable prerequisites; always finish the table. */
export async function runGates(root, commands, log = console.log, options = {}) {
  return flushSlots(await executeGates(root, commands, options), log);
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

/**
 * The environment for git calls that must fail rather than wait for a human.
 * An empty GIT_ASKPASS beats core.askPass and SSH_ASKPASS in git's own lookup.
 * SSH gets BatchMode only when nobody configured it (no GIT_SSH_COMMAND,
 * core.sshCommand or GIT_SSH). A configured command is passed through as is:
 * if it prompts, the timeout kills git and the run falls back with a WARN.
 * The ssh it started can outlive git; that prompt is the user's own setup.
 */
export function nonInteractiveGitEnv(root, env = process.env) {
  const sshConfigured = env.GIT_SSH_COMMAND !== undefined || env.GIT_SSH !== undefined
    || spawnSync('git', ['config', '--get', 'core.sshCommand'], { cwd: root, encoding: 'utf8', env }).status === 0;
  return {
    ...env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '',
    ...(sshConfigured ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }),
  };
}

/** git with that environment, killed outright once `timeout` ms pass. */
export function nonInteractiveGit(root, { timeout = 60000, env = process.env } = {}) {
  const gitEnv = nonInteractiveGitEnv(root, env);
  return (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout, killSignal: 'SIGKILL', env: gitEnv });
}

const FETCH_REF_DIR = 'refs/worktree/pre-handoff';
const FETCH_REF_PREFIX = `${FETCH_REF_DIR}/`;
const FETCH_REF_PID = /^(\d+)-[0-9a-f]+(?:\.lock)?$/;

function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function isLiveFetchRefEntry(name) {
  const match = FETCH_REF_PID.exec(name);
  return match !== null && isPidAlive(Number(match[1]));
}

/**
 * Remove leftover per-worktree fetch refs and `.lock` files left behind when
 * a previous pre-handoff run was killed (SIGKILL/Ctrl-C) before its `finally`
 * ran. Entries belonging to a still-running PID on this host are left untouched
 * so concurrent runs in the same worktree do not interfere. Note: PID liveness
 * only sees the local PID namespace; if a container and host share a worktree,
 * a concurrent run across namespaces could have its throwaway ref swept and
 * safely fall back to the local ref with a WARN row.
 */
export function sweepStaleFetchRefs(root, git = nonInteractiveGit(root)) {
  const dirRes = git(['rev-parse', '--git-path', FETCH_REF_DIR]);
  if (dirRes.status === 0 && dirRes.stdout.trim()) {
    const refDir = resolve(root, dirRes.stdout.trim());
    let entries = [];
    try {
      entries = readdirSync(refDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code !== 'ENOENT') console.warn(`Pre-handoff: could not read ${refDir}: ${error.message}`);
    }
    // Remove stale `.lock` files before `git update-ref -d` so a dead run's
    // lock cannot block deleting its committed ref.
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.lock') || isLiveFetchRefEntry(entry.name)) continue;
      try {
        unlinkSync(resolve(refDir, entry.name));
      } catch (error) {
        if (error?.code !== 'ENOENT') console.warn(`Pre-handoff: could not remove stale lock ${entry.name}: ${error.message}`);
      }
    }
  }
  const refsRes = git(['for-each-ref', '--format=%(refname)', FETCH_REF_PREFIX]);
  if (refsRes.status !== 0) return;
  for (const refName of refsRes.stdout.split('\n').map((line) => line.trim()).filter(Boolean)) {
    const leaf = refName.slice(FETCH_REF_PREFIX.length);
    if (!leaf || isLiveFetchRefEntry(leaf)) continue;
    const del = git(['update-ref', '-d', refName]);
    if (del.status !== 0) {
      const why = del.error?.message ?? (del.stderr?.trim().split('\n')[0] || `exit ${del.status}`);
      console.warn(`Pre-handoff: could not remove stale ref ${refName}: ${why}`);
    }
  }
}

/**
 * Pin the base to SHAs once. `origin/main` is only as fresh as the checkout's
 * fetch refspec: on fleet mirrors `git fetch origin main` left it stale, and
 * `stale...HEAD` then pulled unrelated main commits into the oracle's revert
 * set (a false OBSERVED). So main is fetched with an explicit refspec into a
 * throwaway per-worktree ref, read once, and deleted. `--refmap=` keeps the
 * configured refspec out of it: a mirror's `+refs/*:refs/*` would otherwise
 * rewrite local branches, main included. `--no-auto-maintenance` and
 * `--no-recurse-submodules` keep background/foreground gc and submodule work
 * from tripping the 60 s fetch timeout.
 * Both refs are fully qualified: a bare `main` fetch source resolves a tag
 * named `main` before the branch, and a bare `origin/main` resolves a local
 * branch named `origin/main` before the remote-tracking ref.
 * The fetch is bounded and asks for no credentials (see nonInteractiveGitEnv),
 * so an unreachable remote falls back to the local ref instead of hanging the
 * handoff; `stale` then carries the reason for the results table.
 * Note: an explicit `--base origin/main` also triggers this fetch path (exact
 * match on `'origin/main'`); pass a commit SHA or `refs/remotes/origin/main`
 * to skip the fetch.
 * Returns the merge base (diff-scoped gates, oracle) and the base tip
 * (silent-revert merges against the tip), or null when either is unresolvable.
 */
export function resolveFetchedBase(root, ref, git = nonInteractiveGit(root)) {
  sweepStaleFetchRefs(root, git);
  const sha = (args) => { const r = git(args); return r.status === 0 ? r.stdout.trim() || null : null; };
  const isOriginMain = ref === 'origin/main';
  let tip = null, stale = null;
  if (isOriginMain) {
    const fetched = `${FETCH_REF_PREFIX}${process.pid}-${randomBytes(4).toString('hex')}`;
    let why = null;
    try {
      const fetch = git(['-c', 'credential.interactive=never', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head',
        '--no-auto-maintenance', '--no-recurse-submodules', '--refmap=', 'origin', `+refs/heads/main:${fetched}`]);
      if (fetch.status !== 0) why = fetch.error?.message ?? (fetch.signal ? `killed by ${fetch.signal}` : fetch.stderr?.trim().split('\n')[0] || `exit ${fetch.status}`);
      else tip = sha(['rev-parse', '--verify', '--quiet', `${fetched}^{commit}`]);
      if (!why && !tip) why = 'the fetched ref did not resolve to a commit';
    } finally {
      git(['update-ref', '-d', fetched]);
    }
    if (why) {
      stale = `git fetch origin main failed (${why}); diffed against the local refs/remotes/origin/main, which may be stale`;
      console.warn(`Pre-handoff: ${stale}.`);
    }
  }
  tip ??= sha(['rev-parse', '--verify', '--quiet', `${isOriginMain ? 'refs/remotes/origin/main' : ref}^{commit}`]);
  const mergeBase = tip && sha(['merge-base', 'HEAD', tip]);
  return mergeBase ? { tip, mergeBase, stale } : null;
}

export async function main(argv = process.argv.slice(2), root = fileURLToPath(new URL('..', import.meta.url)), commands = gateCommands,
  git = nonInteractiveGit(root)) {
  let ref = 'origin/main';
  if (argv.length) {
    if (argv.length !== 2 || argv[0] !== '--base' || !argv[1]) throw new Error('Usage: node scripts/pre-handoff.mjs [--base origin/main]');
    ref = argv[1];
  }
  // A dirty/untracked manifest would otherwise silently escape HEAD discovery.
  const status = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();
  if (status) throw new Error('Commit local changes before pre-handoff; mutation checks require a clean tree.');
  const resolved = resolveFetchedBase(root, ref, git);
  const baseMissing = resolved ? null : `${ref} not found or shares no history with HEAD; fetch it (git fetch origin +refs/heads/main:refs/remotes/origin/main) or deepen a shallow clone`;
  const base = resolved?.mergeBase ?? ref;
  const tip = resolved?.tip ?? ref;
  const diff = baseMissing ? [] : execFileSync('git', ['diff', '--name-only', '-z', `${base}...HEAD`], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  console.log(baseMissing ? `Pre-handoff: ${baseMissing}; diff-scoped gates are skipped.`
    : `Pre-handoff: ${diff.length} changed paths vs ${ref} (merge base ${base.slice(0, 12)}, tip ${tip.slice(0, 12)}); global CI invariants scan their full input scope.`);
  let oracles = [], discoveryError;
  if (!baseMissing) {
    try { oracles = discoverOracles(root, base); }
    catch (error) { discoveryError = error.message; }
  }
  // The two PR-only CI gates agents kept failing late, invoked exactly as test.yml does.
  const production = baseMissing ? [] : classifyDiff(parseNameStatus(execFileSync('git',
    ['diff', '--name-status', `${base}...HEAD`], { cwd: root, encoding: 'utf8' }))).production;
  let mirror, mirrorError = null;
  try {
    mirror = ciMirrorGates({
      base, baseMissing, paths: diff, production, oracleArgs: oracleArgs(oracles),
      workflowText: readFileSync(resolve(root, '.github/workflows/test.yml'), 'utf8'),
      // The diff's own tests plus every manifest slice's --test witness.
      prerequisites: () => [{}, ...oracles].map((oracle) => oraclePrerequisites(root, oracle, base))
        .filter(Boolean).join('; ') || null,
    });
  } catch (error) { mirror = [UI_DRIFT]; mirrorError = error.message; }

  // Read-only gates run concurrently; tree-mutating revert-oracle gates run strictly
  // sequentially AFTER every read-only gate finishes.
  const isMutatingGate = (gate) => gate.args?.[0] === 'scripts/check-test-revert-oracle.mjs';
  const primaryGates = commands(base, tip).map((gate) => (baseMissing && gate.args.includes(base) ? { ...gate, unavailable: baseMissing } : gate));
  const mirrorReadOnly = mirror.filter((gate) => !isMutatingGate(gate));
  const mirrorMutating = mirror.filter(isMutatingGate);
  const readOnlySlots = await executeGates(root, [...primaryGates, ...mirrorReadOnly]);
  const results = flushSlots(readOnlySlots.slice(0, primaryGates.length));
  const mirrorReadOnlySlots = readOnlySlots.slice(primaryGates.length);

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
    results.push(...await runGates(root, [{ name: oracle.manifest, deps, unavailable, args: [
      'scripts/check-test-revert-oracle.mjs', '--base', base, '--ci', '--json',
      '--verify-restored', '--timeout-ms', '120000', ...oracleArgs([oracle]),
    ] }], console.log, { concurrency: 1 }));
  }
  if (mirrorError) results.push({ gate: 'CI mirror', result: 'FAIL', detail: mirrorError });
  results.push(...await runGates(root, mirrorMutating, console.log, { concurrency: 1 }));
  results.push(...flushSlots(mirrorReadOnlySlots));
  // Every diff-scoped gate above is SKIPPED without a base; that is not a passing handoff.
  if (baseMissing) results.push({ gate: 'base', result: 'FAIL', detail: baseMissing });
  // A stale base is the bug this resolution exists for; never let it pass unseen.
  else if (resolved.stale) results.push({ gate: 'base', result: 'WARN', detail: resolved.stale });
  console.table(results);
  return results.some((row) => row.result === 'FAIL') ? 1 : 0;
}

if (isMainEntry(import.meta.url)) {
  try { process.exitCode = await main(); }
  catch (error) { console.table([{ gate: 'pre-handoff', result: 'FAIL', detail: error.message }]); process.exitCode = 1; }
}
