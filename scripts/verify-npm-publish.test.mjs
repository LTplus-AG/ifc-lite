/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression harness for the anti-vacuity floors in verify-npm-publish.js
 * (#3200, finding 7).
 *
 * The gate derives its workspace root from its own location, so a copy of the
 * one file into a synthetic tree IS the whole reproduction — no fixtures, no
 * network. `npm` itself is stubbed on PATH for the positive controls; nothing
 * here reaches a registry.
 *
 * Every case asserts the EXIT CODE and the text, because the thing being
 * guarded is precisely a run that says nothing went wrong.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, chmodSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, 'verify-npm-publish.js');

/** A synthetic workspace holding nothing but a copy of the gate and its lib module. */
function makeTree() {
  const root = mkdtempSync(join(tmpdir(), 'verify-npm-publish-'));
  mkdirSync(join(root, 'scripts', 'lib'), { recursive: true });
  copyFileSync(GATE, join(root, 'scripts', 'verify-npm-publish.js'));
  for (const lib of ['npm-publish-result.mjs', 'verify-npm-clock.mjs']) {
    copyFileSync(join(HERE, 'lib', lib), join(root, 'scripts', 'lib', lib));
  }
  return root;
}

function addPackage(root, parent, dir, pkg) {
  mkdirSync(join(root, parent, dir), { recursive: true });
  writeFileSync(join(root, parent, dir, 'package.json'), JSON.stringify(pkg));
}

/**
 * A stub `npm` answering `npm view <name>@<version> version` with the version
 * it was asked for, so a package reads as published. `missing` names the one
 * spec it should 404 on, for the negative control.
 */
function stubNpm(root, { missing = null, colorMissing = null, flaky = null, erroring = null, slowSeconds = 0 } = {}) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const npm = join(bin, 'npm');
  // Every query is appended to npm-calls.log, so a test can count exactly
  // which specs the gate asked about, and how often.
  const log = join(root, 'npm-calls.log');
  const lines = ['#!/bin/sh', 'spec="$2"', `echo "$spec" >> "${log}"`];
  // `slowSeconds`: every query takes this long, as a slow or hanging registry would.
  if (slowSeconds > 0) lines.push(`sleep ${slowSeconds}`);
  // `missing`: one spec or a list, answered E404 every time.
  for (const m of [missing].flat().filter(Boolean)) {
    lines.push(`if [ "$spec" = "${m}" ]; then echo "npm error code E404" >&2; exit 1; fi`);
  }
  // `colorMissing`: answered E404 with npm's colour codes, as with --color=always.
  for (const m of [colorMissing].flat().filter(Boolean)) {
    lines.push(`if [ "$spec" = "${m}" ]; then printf '\\033[31mnpm\\033[39m \\033[31merror\\033[39m \\033[35mcode\\033[39m E404\\n' >&2; exit 1; fi`);
  }
  // `erroring`: one spec or a list, answered with a registry 503 every time.
  for (const e of [erroring].flat().filter(Boolean)) {
    lines.push(`if [ "$spec" = "${e}" ]; then echo "npm error code E503" >&2; exit 1; fi`);
  }
  // `flaky`: answered with a transient 503 on its FIRST query only.
  if (flaky) {
    lines.push(
      `if [ "$spec" = "${flaky}" ] && [ "$(grep -cx "${flaky}" "${log}")" = 1 ]; then echo "npm error code E503" >&2; exit 1; fi`,
    );
  }
  // `sed` rather than a `${spec##*@}` expansion: the literal `${` in a
  // JavaScript single-quoted string trips eslint(no-template-curly-in-string).
  lines.push('echo "$spec" | sed "s/.*@//"', '');
  writeFileSync(npm, lines.join('\n'));
  chmodSync(npm, 0o755);
  return bin;
}

function run(root, { bin = null, env: extra = {}, retries = 1, delay = 1, args = [] } = {}) {
  const env = { ...process.env };
  // Hermetic: the release.yml inputs must come from the test, never the host.
  delete env.NPM_PUBLISH_RESULT;
  delete env.PUBLISH_OUTCOME;
  delete env.RELEASE_RESULT;
  // A host export would put the real-clock tests on the virtual clock.
  delete env.VERIFY_NPM_PUBLISH_TEST_QUERY_MS;
  Object.assign(env, extra);
  if (bin) env.PATH = `${bin}:${env.PATH}`;
  const res = spawnSync(
    process.execPath,
    [join(root, 'scripts', 'verify-npm-publish.js'), '--retries', String(retries), '--delay', String(delay), ...args],
    { encoding: 'utf-8', env },
  );
  return { status: res.status, out: `${res.stdout ?? ''}${res.stderr ?? ''}` };
}

const VCLOCK = (ms) => ({ VERIFY_NPM_PUBLISH_TEST_QUERY_MS: String(ms) });

/** 25 publishable packages — PUBLISHABLE_FLOOR exactly, the healthy shape. */
function fillToFloor(root) {
  for (let i = 0; i < 25; i++) {
    addPackage(root, 'packages', `p${i}`, { name: `@x/p${i}`, version: '1.0.0' });
  }
}

test('a workspace with no manifests at all is refused, not reported verified', () => {
  const root = makeTree();
  mkdirSync(join(root, 'packages'));
  mkdirSync(join(root, 'apps'));
  const { status, out } = run(root);
  assert.equal(status, 2, out);
  assert.match(out, /nothing was verified/);
  rmSync(root, { recursive: true, force: true });
});

test('discovery that finds only private packages is refused, naming the floor it expected', () => {
  const root = makeTree();
  addPackage(root, 'packages', 'priv', { name: '@x/priv', version: '1.0.0', private: true });
  const { status, out } = run(root);
  assert.equal(status, 2, out);
  // Was: `No publishable packages found.` and exit 0 — a release reported
  // verified on zero registry queries.
  assert.match(out, /only 0 publishable package\(s\) found among 1 manifest\(s\)/);
  assert.match(out, /expected at least 25/);
  assert.doesNotMatch(
    out,
    /No publishable packages found/,
    'the pre-#3200 success line must be gone, not merely accompanied',
  );
  // The remedy must NAME the constant. A message that says only "discovery is
  // wrong" is actively misleading to someone who really did retire packages.
  assert.match(out, /lower PUBLISHABLE_FLOOR in this file/);
  rmSync(root, { recursive: true, force: true });
});

test('a workspace parent that cannot be LISTED is fatal, not a warning', () => {
  const root = makeTree();
  // ENOTDIR rather than a chmod, because it takes the same branch for EVERY
  // user including root, so this case cannot be reduced to a skip on any
  // machine. (An earlier version of this comment claimed the CI lane runs as
  // root and that a chmod fixture would therefore test nothing there. Checked:
  // .github/workflows/test.yml declares no `container:` and its jobs run on
  // ubuntu-latest / depot-ubuntu-24.04-4 as the non-root `runner` user, so a
  // chmod fixture does bite in CI — see the EACCES case below, which needs it.)
  writeFileSync(join(root, 'packages'), 'not a directory');
  addPackage(root, 'apps', 'pub', { name: '@x/pub', version: '2.0.0' });
  const { status, out } = run(root, { bin: stubNpm(root) });
  assert.equal(status, 2, out);
  assert.match(out, /could not list .*packages \(ENOTDIR\)/);
  assert.match(out, /an unreadable workspace parent is not an empty one/);
  assert.doesNotMatch(out, /All packages are published/);
  rmSync(root, { recursive: true, force: true });
});

test('a stray FILE under packages/ is ordinary, not fatal', () => {
  // This asserted the opposite and was wrong. A plain file under packages/
  // makes packages/<file>/package.json ENOTDIR, and the gate deliberately
  // treats that as "not a package" rather than as an unreadable path.
  //
  // Checked against the real tree rather than argued: this repo carries
  // `packages/.DS_Store` and `apps/.DS_Store` right now. Both are gitignored,
  // so the release lane never sees them -- the run this would break is a local
  // one on macOS, which is where anyone debugging a release runs it.
  //
  // TWO strays on purpose, one dotted and one not. With only the dotfile, a
  // future `if (entry.startsWith('.')) continue;` upstream of the stat would
  // make this test pass while child ENOTDIR was fatal again, and the property
  // would have no coverage left -- measured, that mutation turns all 8 green.
  // `README.txt` is the case that has no dot to hide behind: an editor backup
  // or a build turd under packages/ must stay ordinary too.
  //
  // The genuinely-unclassifiable case is the test below. ENOTDIR one level UP
  // (packages/ itself being a file) stays fatal and is covered separately,
  // because that one really does shrink the verified set by a whole tree.
  const root = makeTree();
  fillToFloor(root);
  writeFileSync(join(root, 'packages', '.DS_Store'), 'not a directory');
  writeFileSync(join(root, 'packages', 'README.txt'), 'not a directory either');
  const { status, out } = run(root, { bin: stubNpm(root) });
  assert.equal(status, 0, out);
  assert.match(out, /Verifying 25 package\(s\)/);
  assert.doesNotMatch(out, /could not stat/);
  rmSync(root, { recursive: true, force: true });
});

test('a non-directory under packages/ is NAMED, so a clobbered package leaves a trace', () => {
  // ENOTDIR proves only that the entry is not a directory, so a stray file and
  // a package directory replaced by a file are indistinguishable here. Treating
  // it as ordinary is right; treating it as SILENT is not. The only backstop is
  // PUBLISHABLE_FLOOR, and against 42 real publishable packages with a floor of
  // 25, up to 17 could vanish this way and the gate would still report green.
  //
  // So the run must NAME them. `.DS_Store` is the ordinary case and `p26` is a
  // package directory clobbered into a file; both appear, because the gate
  // genuinely cannot tell them apart and should not pretend to.
  const root = makeTree();
  fillToFloor(root);
  writeFileSync(join(root, 'packages', '.DS_Store'), 'stray');
  writeFileSync(join(root, 'packages', 'p26'), 'a package directory, clobbered');
  const { status, out } = run(root, { bin: stubNpm(root) });
  assert.equal(status, 0, out);
  assert.match(out, /are not directories and hold no package/);
  assert.match(out, /p26/, `a clobbered package directory must be named:\n${out}`);
  assert.match(out, /\.DS_Store/);
  // Still verifies the real ones -- the note is not a substitute for the work.
  assert.match(out, /Verifying 25 package\(s\)/);
  rmSync(root, { recursive: true, force: true });
});

test('a manifest path that cannot be STATed is fatal, not skipped', (t) => {
  // EACCES, not ENOTDIR: a path that exists in some form the gate could not
  // classify. Skipping it would drop a package the release was supposed to
  // publish, and every remaining package would still report a tick.
  if (process.getuid?.() === 0) {
    // Say so out loud. A permission fixture is meaningless as root, and a
    // guard test that quietly passes because its fixture did not bite is the
    // exact shape #3200 is about.
    t.skip('running as root: chmod 000 does not deny access, fixture cannot bite');
    return;
  }
  const root = makeTree();
  const denied = join(root, 'packages', 'broken');
  mkdirSync(denied, { recursive: true });
  chmodSync(denied, 0o000);
  try {
    const { status, out } = run(root);
    assert.equal(status, 2, out);
    assert.match(out, /could not stat .*broken[/\\]package\.json \(EACCES\)/);
  } finally {
    chmodSync(denied, 0o755);
    rmSync(root, { recursive: true, force: true });
  }
});

test('a directory with no package.json is still ordinary and skipped in silence', () => {
  const root = makeTree();
  fillToFloor(root);
  mkdirSync(join(root, 'packages', 'not-a-package'), { recursive: true });
  const { status, out } = run(root, { bin: stubNpm(root) });
  assert.equal(status, 0, out);
  assert.match(out, /Verifying 25 package\(s\)/);
  assert.doesNotMatch(out, /could not stat/);
  rmSync(root, { recursive: true, force: true });
});

test('positive control: a healthy workspace at the floor still passes, with its count', () => {
  const root = makeTree();
  fillToFloor(root);
  const { status, out } = run(root, { bin: stubNpm(root) });
  assert.equal(status, 0, out);
  assert.match(out, /Verifying 25 package\(s\)/);
  assert.match(out, /All packages are published/);
  rmSync(root, { recursive: true, force: true });
});

test('negative control: one package missing from the registry still exits 1', () => {
  const root = makeTree();
  fillToFloor(root);
  const { status, out } = run(root, { bin: stubNpm(root, { missing: '@x/p7@1.0.0' }) });
  assert.equal(status, 1, out);
  assert.match(out, /1 package\(s\) missing from npm after publish/);
  assert.match(out, /@x\/p7@1\.0\.0/);
  rmSync(root, { recursive: true, force: true });
});

/** The npm specs the stub was asked about, in order. */
function npmCalls(root) {
  try {
    return readFileSync(join(root, 'npm-calls.log'), 'utf-8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

// ── Fail fast on a failed publish (Release runs 46256234582, 46261481714,
//    46307768159 polled ~60 minutes after the publish step had failed) ──────

test('fail fast: a failed publish names the failures, asks each package ONCE, never polls, exits 1', () => {
  const root = makeTree();
  fillToFloor(root);
  const result = {
    schema: 1,
    exitCode: 1,
    published: [{ name: '@x/p0', version: '1.0.0' }],
    failed: [
      { name: '@x/p3', version: '1.0.0', reason: 'E404: Not Found - PUT https://registry.npmjs.org/@x%2fp3 - Not found' },
      { name: '@x/p4', version: '1.0.0', reason: null },
    ],
  };
  const { status, out } = run(root, {
    bin: stubNpm(root, { missing: ['@x/p3@1.0.0', '@x/p4@1.0.0'] }),
    env: { NPM_PUBLISH_RESULT: JSON.stringify(result), PUBLISH_OUTCOME: 'failure', RELEASE_RESULT: 'failure' },
    retries: 50,
  });
  assert.equal(status, 1, out);
  assert.match(out, /::error title=npm publish failed::@x\/p3@1\.0\.0 — E404/);
  assert.match(out, /::error title=npm publish failed::@x\/p4@1\.0\.0/);
  assert.match(out, /npm publish failed for 2 package\(s\): @x\/p3@1\.0\.0, @x\/p4@1\.0\.0/);
  const calls = npmCalls(root);
  assert.equal(calls.length, 25, 'every package asked about once');
  assert.equal(new Set(calls).size, 25, 'no package asked twice: no polling');
  assert.doesNotMatch(out, /waiting/);
  rmSync(root, { recursive: true, force: true });
});

test('fail fast, run 46256234582 shape: 11 published, 3 E404, 21 never attempted are each reported', () => {
  const root = makeTree();
  for (let i = 0; i < 35; i++) addPackage(root, 'packages', `p${i}`, { name: `@x/p${i}`, version: '1.0.0' });
  const spec = (i) => ({ name: `@x/p${i}`, version: '1.0.0' });
  const published = Array.from({ length: 11 }, (_, i) => spec(i));
  const failed = [11, 12, 13].map((i) => ({ ...spec(i), reason: `E404: Not Found - PUT https://registry.npmjs.org/@x%2fp${i} - Not found` }));
  const neverAttempted = Array.from({ length: 21 }, (_, i) => `@x/p${14 + i}@1.0.0`);
  const { status, out } = run(root, {
    bin: stubNpm(root, { missing: [...failed.map((p) => `${p.name}@1.0.0`), ...neverAttempted] }),
    env: {
      NPM_PUBLISH_RESULT: JSON.stringify({ schema: 1, exitCode: 1, published, failed }),
      PUBLISH_OUTCOME: 'failure',
      RELEASE_RESULT: 'failure',
    },
    retries: 50,
  });
  assert.equal(status, 1, out);
  assert.match(out, /11 published this run, 0 already on npm, 0 published but not visible yet, 3 failed, 21 never attempted/);
  assert.match(out, /✅ {2}@x\/p0@1\.0\.0 \(published this run\)/);
  assert.match(out, /❌ {2}@x\/p12@1\.0\.0 — failed to publish: E404/);
  assert.match(out, /❌ {2}@x\/p20@1\.0\.0 — not on npm and never attempted by this run/);
  assert.match(out, /::error title=npm packages never attempted::21 package\(s\)/);
  assert.equal(npmCalls(root).length, 35, 'each of the 35 asked once, none polled');
  rmSync(root, { recursive: true, force: true });
});

test('fail fast: a failed publish step with no recorded result exits 1 without polling', () => {
  const root = makeTree();
  fillToFloor(root);
  const { status, out } = run(root, {
    bin: stubNpm(root),
    env: { PUBLISH_OUTCOME: 'failure', RELEASE_RESULT: 'failure' },
    retries: 50,
  });
  assert.equal(status, 1, out);
  assert.match(out, /::error title=Verify npm publish::the Release publish step ended "failure"/);
  const calls = npmCalls(root);
  assert.equal(calls.length, 25);
  assert.equal(new Set(calls).size, 25, 'no polling');
  rmSync(root, { recursive: true, force: true });
});

test('only packages this run published are polled up front; the rest are asked once', () => {
  const root = makeTree();
  fillToFloor(root);
  const result = { schema: 1, exitCode: 0, published: [{ name: '@x/p1', version: '1.0.0' }], failed: [] };
  // p1 never becomes visible: it alone is retried, 3 rounds; the other 24 are asked once.
  const { status, out } = run(root, {
    bin: stubNpm(root, { missing: '@x/p1@1.0.0' }),
    env: { NPM_PUBLISH_RESULT: JSON.stringify(result), PUBLISH_OUTCOME: 'success', RELEASE_RESULT: 'success' },
    retries: 3,
  });
  assert.equal(status, 1, out);
  const calls = npmCalls(root);
  assert.equal(calls.filter((c) => c === '@x/p1@1.0.0').length, 3, calls.join(' '));
  assert.equal(calls.length, 24 + 3, calls.join(' '));
  assert.match(out, /1 published this run .*24 checked once/);
  assert.match(out, /::error title=npm package missing::@x\/p1@1\.0\.0/);
  rmSync(root, { recursive: true, force: true });
});

test('a transient error on a single check does not fail a healthy release: the miss joins the polling', () => {
  const root = makeTree();
  fillToFloor(root);
  const result = { schema: 1, exitCode: 0, published: [], failed: [] };
  const { status, out } = run(root, {
    bin: stubNpm(root, { flaky: '@x/p9@1.0.0' }),
    env: { NPM_PUBLISH_RESULT: JSON.stringify(result), PUBLISH_OUTCOME: 'success' },
    retries: 3,
  });
  assert.equal(status, 0, out);
  assert.equal(npmCalls(root).filter((c) => c === '@x/p9@1.0.0').length, 2, 'one miss, then found in the first round');
  assert.match(out, /All packages are published/);
  rmSync(root, { recursive: true, force: true });
});

test('a package this run did not publish and npm lacks fails once the shared polling deadline is spent', () => {
  const root = makeTree();
  fillToFloor(root);
  const result = { schema: 1, exitCode: 0, published: [], failed: [] };
  const { status, out } = run(root, {
    bin: stubNpm(root, { missing: '@x/p9@1.0.0' }),
    env: { NPM_PUBLISH_RESULT: JSON.stringify(result), PUBLISH_OUTCOME: 'success' },
    retries: 3,
  });
  assert.equal(status, 1, out);
  assert.equal(npmCalls(root).filter((c) => c === '@x/p9@1.0.0').length, 1 + 3);
  assert.match(out, /@x\/p9@1\.0\.0 — NOT found on npm, and this run did not publish it/);
  rmSync(root, { recursive: true, force: true });
});

test('positive control: a recovery re-run (nothing left to publish) checks every package once and passes', () => {
  const root = makeTree();
  fillToFloor(root);
  const result = { schema: 1, exitCode: 0, published: [], failed: [] };
  const { status, out } = run(root, {
    bin: stubNpm(root),
    // The crates.io half may have failed the step; npm's own record is clean.
    env: { NPM_PUBLISH_RESULT: JSON.stringify(result), PUBLISH_OUTCOME: 'failure', RELEASE_RESULT: 'failure' },
    retries: 50,
  });
  assert.equal(status, 0, out);
  assert.equal(npmCalls(root).length, 25);
  assert.match(out, /All packages are published/);
  rmSync(root, { recursive: true, force: true });
});

test('--budget: once the wall-clock budget is spent no further npm query runs, and the run fails unverified', () => {
  const root = makeTree();
  fillToFloor(root);
  const result = { schema: 1, exitCode: 0, published: [], failed: [] };
  // Virtual clock: every query takes 300 ms of it, so a 500 ms budget lets exactly two start.
  const { status, out } = run(root, {
    bin: stubNpm(root),
    env: { NPM_PUBLISH_RESULT: JSON.stringify(result), PUBLISH_OUTCOME: 'success', ...VCLOCK(300) },
    retries: 50,
    args: ['--budget', '500'],
  });
  assert.equal(status, 1, out);
  const calls = npmCalls(root).length;
  assert.equal(calls, 2, `queries stop once the budget is spent (made ${calls} of 25)`);
  assert.match(out, /not checked: the verification --budget was spent/);
  assert.doesNotMatch(out, /TypeError|undefined/, 'every unverified package is reported with a reason');
  assert.doesNotMatch(out, /waiting/, 'and does not sleep through rounds it cannot use');
  rmSync(root, { recursive: true, force: true });
});

test('bad --retries / --delay / --budget exit 2 with a clear message, before any npm query', () => {
  for (const [args, message] of [
    [['--retries', '0'], /--retries must be at least 1, got: 0/],
    [['--retries', 'abc'], /--retries expects a non-negative integer, got: abc/],
    [['--delay', '-1'], /--delay expects a non-negative integer, got: -1/],
    [['--budget', 'abc'], /--budget expects a non-negative integer, got: abc/],
    [['--budget', '0'], /--budget must be greater than 0 ms \(omit it for no budget\), got: 0/],
    [['--retries'], /--retries requires a value/],
    [['--typo', '3'], /Unknown argument: --typo/],
  ]) {
    const root = makeTree();
    fillToFloor(root);
    const { status, out } = run(root, { bin: stubNpm(root), args });
    assert.equal(status, 2, `${args.join(' ')}: ${out}`);
    assert.match(out, message, args.join(' '));
    assert.match(out, /Usage: node scripts\/verify-npm-publish\.js/);
    assert.doesNotMatch(out, /TypeError/);
    assert.deepEqual(npmCalls(root), [], `${args.join(' ')}: no npm query on a bad command line`);
    rmSync(root, { recursive: true, force: true });
  }
});

test('valid arguments still run: --retries 1 --delay 0 --budget 600000', () => {
  const root = makeTree();
  fillToFloor(root);
  const { status, out } = run(root, { bin: stubNpm(root), args: ['--retries', '1', '--delay', '0', '--budget', '600000'] });
  assert.equal(status, 0, out);
  assert.match(out, /All packages are published/);
  rmSync(root, { recursive: true, force: true });
});

// ── #12078: budget and report follow-ups ────────────────────────────────────

const FAILED_RELEASE = {
  NPM_PUBLISH_RESULT: JSON.stringify({ schema: 1, exitCode: 1, published: [], failed: [{ name: '@x/p0', version: '1.0.0', reason: null }] }),
  PUBLISH_OUTCOME: 'failure',
  RELEASE_RESULT: 'failure',
};

test('#12078 fail fast: an npm view error is reported unverified, not "never attempted"', () => {
  const root = makeTree();
  fillToFloor(root);
  const { status, out } = run(root, {
    bin: stubNpm(root, { missing: ['@x/p0@1.0.0', '@x/p1@1.0.0'], erroring: '@x/p2@1.0.0' }),
    env: FAILED_RELEASE,
  });
  assert.equal(status, 1, out);
  assert.match(out, /❌ {2}@x\/p1@1\.0\.0 — not on npm and never attempted by this run \(npm said: npm error code E404\)/);
  assert.match(out, /❌ {2}@x\/p2@1\.0\.0 — could not be verified: npm error code E503/);
  assert.match(out, /1 failed, 1 never attempted, 1 could not be verified\./);
  assert.match(out, /::error title=npm packages never attempted::1 package\(s\) .*: @x\/p1@1\.0\.0$/m);
  assert.match(out, /::error title=npm packages unverified::1 package\(s\) could not be verified .*: @x\/p2@1\.0\.0$/m);
  rmSync(root, { recursive: true, force: true });
});

test('#12078 fail fast: packages the budget never reached are unverified, not "never attempted"', () => {
  const root = makeTree();
  fillToFloor(root);
  const { status, out } = run(root, {
    bin: stubNpm(root),
    env: { ...FAILED_RELEASE, ...VCLOCK(300) },
    args: ['--budget', '500'],
  });
  assert.equal(status, 1, out);
  assert.doesNotMatch(out, /never attempted by this run/);
  assert.match(out, /could not be verified: not checked: the verification --budget was spent/);
  const m = out.match(/0 never attempted, (\d+) could not be verified\./);
  assert.ok(m && Number(m[1]) === 23, out);
  rmSync(root, { recursive: true, force: true });
});

test('#12078: a persistent npm view error fails the run as unverified, apart from missing packages', () => {
  const root = makeTree();
  fillToFloor(root);
  const { status, out } = run(root, {
    bin: stubNpm(root, { missing: '@x/p7@1.0.0', erroring: '@x/p8@1.0.0' }),
    env: { NPM_PUBLISH_RESULT: JSON.stringify({ schema: 1, exitCode: 0, published: [], failed: [] }), PUBLISH_OUTCOME: 'success' },
    retries: 2,
  });
  assert.equal(status, 1, out);
  assert.match(out, /1 package\(s\) missing from npm after publish/);
  assert.match(out, /::error title=npm package missing::@x\/p7@1\.0\.0/);
  assert.match(out, /1 package\(s\) could not be verified/);
  assert.match(out, /::error title=npm package unverified::@x\/p8@1\.0\.0 — npm error code E503/);
  assert.doesNotMatch(out, /@x\/p8@1\.0\.0 — NOT found on npm/);
  rmSync(root, { recursive: true, force: true });
});

test('#12078: the wait between rounds is capped at the budget left', () => {
  const root = makeTree();
  fillToFloor(root);
  const { status, out } = run(root, {
    bin: stubNpm(root, { missing: '@x/p3@1.0.0' }),
    env: { NPM_PUBLISH_RESULT: JSON.stringify({ schema: 1, exitCode: 0, published: [], failed: [] }), PUBLISH_OUTCOME: 'success', ...VCLOCK(10) },
    retries: 50,
    delay: 60000,
    args: ['--budget', '1500'],
  });
  assert.equal(status, 1, out);
  const waits = [...out.matchAll(/waiting ([\d.]+)s/g)].map((m) => Number(m[1]));
  // 25 first checks (250 ms) + one 10 ms re-query, so the 60 s delay is cut to the 1.24 s left.
  assert.deepEqual(waits, [1.24], out);
  rmSync(root, { recursive: true, force: true });
});

test('#12078: one npm view is cut off at the budget, not at the 30 s query timeout', () => {
  const root = makeTree();
  fillToFloor(root);
  const start = Date.now();
  const { status, out } = run(root, {
    bin: stubNpm(root, { slowSeconds: 20 }),
    env: { NPM_PUBLISH_RESULT: JSON.stringify({ schema: 1, exitCode: 0, published: [], failed: [] }), PUBLISH_OUTCOME: 'success' },
    args: ['--budget', '700'],
  });
  const took = Date.now() - start;
  assert.equal(status, 1, out);
  assert.ok(took < 10000, `took ${took} ms against a 0.7 s budget`);
  assert.match(out, /could not be verified: npm view timed out after 0\.\d+s/);
  rmSync(root, { recursive: true, force: true });
});

test('#12078: --budget must be finite and at most 6 h', () => {
  for (const budget of ['9'.repeat(400), String(6 * 60 * 60 * 1000 + 1)]) {
    const root = makeTree();
    fillToFloor(root);
    const { status, out } = run(root, { bin: stubNpm(root), args: ['--budget', budget] });
    assert.equal(status, 2, out);
    assert.match(out, /--budget must be at most 21600000 ms/);
    assert.deepEqual(npmCalls(root), []);
    rmSync(root, { recursive: true, force: true });
  }
  const root = makeTree();
  fillToFloor(root);
  const { status, out } = run(root, { bin: stubNpm(root), args: ['--budget', String(6 * 60 * 60 * 1000)] });
  assert.equal(status, 0, out);
  rmSync(root, { recursive: true, force: true });
});

test('#12078: a public package under examples/ is verified like one under packages/', () => {
  const root = makeTree();
  fillToFloor(root);
  addPackage(root, 'examples', 'demo', { name: '@x/demo', version: '1.0.0' });
  addPackage(root, 'examples', 'private-demo', { name: '@x/private-demo', version: '1.0.0', private: true });
  const { status, out } = run(root, { bin: stubNpm(root, { missing: '@x/demo@1.0.0' }) });
  assert.equal(status, 1, out);
  assert.match(out, /Verifying 26 package\(s\)/);
  assert.match(out, /::error title=npm package missing::@x\/demo@1\.0\.0/);
  assert.equal(npmCalls(root).filter((c) => c === '@x/private-demo@1.0.0').length, 0, 'private examples are skipped');
  rmSync(root, { recursive: true, force: true });
});

test('#12078: only npm\'s own E404 code line means "not on npm"; E404 in a prerelease version does not', () => {
  const root = makeTree();
  for (let i = 0; i < 24; i++) addPackage(root, 'packages', `p${i}`, { name: `@x/p${i}`, version: '1.0.0' });
  addPackage(root, 'packages', 'pre', { name: '@x/pre', version: '1.0.0-E404' });
  addPackage(root, 'packages', 'gone', { name: '@x/gone', version: '1.0.0-E404' });
  const { status, out } = run(root, {
    // `@x/pre` fails with a 503 while the echoed command carries `E404`;
    // `@x/gone` gets npm's real E404 answer.
    bin: stubNpm(root, { erroring: '@x/pre@1.0.0-E404', missing: '@x/gone@1.0.0-E404' }),
    env: { NPM_PUBLISH_RESULT: JSON.stringify({ schema: 1, exitCode: 0, published: [], failed: [] }), PUBLISH_OUTCOME: 'success' },
  });
  assert.equal(status, 1, out);
  assert.match(out, /::error title=npm package unverified::@x\/pre@1\.0\.0-E404 — npm error code E503/);
  assert.doesNotMatch(out, /@x\/pre@1\.0\.0-E404 — NOT found on npm/);
  assert.match(out, /::error title=npm package missing::@x\/gone@1\.0\.0-E404/);
  rmSync(root, { recursive: true, force: true });
});

test('#12078: a package still missing when the budget ends the polling is unverified, not "NOT found"', () => {
  const root = makeTree();
  fillToFloor(root);
  const { status, out } = run(root, {
    bin: stubNpm(root, { missing: '@x/p3@1.0.0' }),
    // Virtual clock (10 ms per query, sleeps advance it): the budget ends the
    // polling after a fixed number of rounds however loaded the runner is.
    env: { NPM_PUBLISH_RESULT: JSON.stringify({ schema: 1, exitCode: 0, published: [], failed: [] }), PUBLISH_OUTCOME: 'success', ...VCLOCK(10) },
    retries: 50,
    delay: 200,
    args: ['--budget', '1500'],
  });
  assert.equal(status, 1, out);
  assert.match(
    out,
    /::error title=npm package unverified::@x\/p3@1\.0\.0 — not verified: the --budget was spent while still polling \(last answer: npm error code E404\)/,
  );
  assert.doesNotMatch(out, /NOT found on npm/);
  assert.doesNotMatch(out, /missing from npm after publish/);
  // Virtual time: 250 ms of first checks, then 10 ms + 200 ms per round, the sixth wait cut to the 190 ms left.
  const waits = [...out.matchAll(/waiting ([\d.]+)s/g)].map((m) => Number(m[1]));
  assert.deepEqual(waits, [0.2, 0.2, 0.2, 0.2, 0.2, 0.19], out);
  rmSync(root, { recursive: true, force: true });
});

test('the test clock seam needs a strictly positive query cost, so a virtual budget always advances', () => {
  const root = makeTree();
  for (const bad of ['0', '-5', 'abc']) {
    const { status, out } = run(root, { env: VCLOCK(bad) });
    assert.notEqual(status, 0, out);
    assert.match(out, /VERIFY_NPM_PUBLISH_TEST_QUERY_MS must be a positive number/);
  }
  rmSync(root, { recursive: true, force: true });
});

test('#12078: a colourised E404 still means "not on npm"', () => {
  const root = makeTree();
  fillToFloor(root);
  const { status, out } = run(root, {
    bin: stubNpm(root, { colorMissing: '@x/p6@1.0.0' }),
    env: { NPM_PUBLISH_RESULT: JSON.stringify({ schema: 1, exitCode: 0, published: [], failed: [] }), PUBLISH_OUTCOME: 'success' },
  });
  assert.equal(status, 1, out);
  assert.match(out, /::error title=npm package missing::@x\/p6@1\.0\.0/);
  assert.doesNotMatch(out, /npm package unverified/);
  rmSync(root, { recursive: true, force: true });
});
