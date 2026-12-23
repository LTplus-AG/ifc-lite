/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * test.yml's `build` job on a used WASM cache hit. scripts/build-wasm.sh
 * rebuilds whenever wasm-pack is on the runner, so a hit is only worth
 * something while the job leaves wasm-pack out. Queue batches need cargo on
 * every run, and got wasm-pack with it: every queue hit rebuilt the WASM.
 *
 * These cases evaluate the real `if:` and `with:` expressions of the workflow
 * and the setup action, and run the real guard step.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { resolveDecision } from './ci-wasm-cache.mjs';
import { REPO_ROOT } from './lib/ci-wasm-cache-fixture.mjs';

const ACTION = './.github/actions/setup-wasm-build';
const load = (path) => parse(readFileSync(join(REPO_ROOT, path), 'utf8'));
const action = load('.github/actions/setup-wasm-build/action.yml');
const buildSteps = load('.github/workflows/test.yml').jobs.build.steps;

const stepNamed = (name) => {
  const step = buildSteps.find((s) => s.name === name);
  assert.ok(step, `the build job has no step named '${name}'`);
  return step;
};

/** The `==`, `!=`, `&&`, `||` subset of Actions expressions, which JS shares. */
function evaluate(expression, context) {
  const code = String(expression).replace(/^\$\{\{(.*)\}\}$/s, '$1').replace(/\.([A-Za-z_][\w-]*)/g, '?.["$1"]');
  return Function(...Object.keys(context), `return (${code});`)(...Object.values(context));
}
const runs = (step, context) => step.if === undefined || Boolean(evaluate(step.if, context));

/** What the build job sets up; `build` is Resolve's output, undefined when it wrote none. */
function buildJob({ rust, prebuilt = false, build }) {
  const context = {
    needs: { changes: { outputs: { rust: String(rust), wasm_prebuilt: String(prebuilt) } } },
    steps: { wasm: { outputs: build === undefined ? {} : { build: String(build) } } },
  };
  const setup = buildSteps.find((s) => s.uses === ACTION);
  const check = stepNamed('Verify imported geometry artifacts are current');
  const armed = runs(setup, context);
  const value = setup.with['wasm-pack'];
  const inputs = value === undefined ? {} : { 'wasm-pack': String(evaluate(value, context)) };
  return { rust: armed, wasmPack: armed && installsWasmPack(inputs), geometryCheck: runs(check, context) };
}

const isWasmPackStep = (step) => /wasm-pack/.test(step.name);

/** All of the action's wasm-pack steps run, or none does: half an install is neither. */
function installsWasmPack(given) {
  const defaults = Object.fromEntries(Object.entries(action.inputs).map(([name, input]) => [name, input.default]));
  const context = { inputs: { ...defaults, ...given }, steps: { 'wasm-pack-cache': { outputs: { 'cache-hit': '' } } } };
  const ran = action.runs.steps.filter(isWasmPackStep).map((step) => runs(step, context));
  assert.ok(ran.length > 0, 'the action has wasm-pack steps');
  assert.equal(new Set(ran).size, 1, `the action runs only some of its wasm-pack steps: ${ran}`);
  return ran[0];
}

test('a used hit on a queue batch sets up cargo for the geometry check, without wasm-pack', () => {
  const { build } = resolveDecision({ verify: false, store: false, hit: true, valid: true });
  assert.deepEqual(buildJob({ rust: true, build }), { rust: true, wasmPack: false, geometryCheck: true });
});

test('a used hit with no Rust change sets up no toolchain', () => {
  assert.deepEqual(buildJob({ rust: false, build: false }), { rust: false, wasmPack: false, geometryCheck: false });
});

test('a miss, a rejected entry, a verify run and a missing Resolve output all install wasm-pack', () => {
  const decide = (over) => resolveDecision({ verify: false, store: false, hit: true, valid: true, ...over }).build;
  const cases = {
    miss: decide({ hit: false, valid: false }),
    rejected: decide({ valid: false }),
    'shadow, or a push to main': decide({ verify: true }),
    'cache off, or Resolve crashed': undefined,
  };
  for (const [name, build] of Object.entries(cases)) {
    for (const rust of [true, false]) {
      const job = buildJob({ rust, build });
      assert.deepEqual(job, { rust: true, wasmPack: true, geometryCheck: rust }, `${name}, rust=${rust}`);
    }
  }
});

test('the prebuilt path keeps its setup: nothing, or the full toolchain with a Rust change', () => {
  assert.deepEqual(buildJob({ rust: false, prebuilt: true }), { rust: false, wasmPack: false, geometryCheck: false });
  assert.deepEqual(buildJob({ rust: true, prebuilt: true }), { rust: true, wasmPack: true, geometryCheck: true });
});

test('the setup action installs wasm-pack unless it is told exactly `false`', () => {
  assert.equal(installsWasmPack({}), true, 'callers that do not pass the input');
  for (const value of ['true', '', 'no']) assert.equal(installsWasmPack({ 'wasm-pack': value }), true, `'${value}'`);
  assert.equal(installsWasmPack({ 'wasm-pack': 'false' }), false);
  const others = action.runs.steps.filter((step) => !isWasmPackStep(step));
  assert.ok(others.length >= 2, 'Rust and the Cargo cache');
  const context = { inputs: { 'wasm-pack': 'false' }, env: { CARGO_TARGET_DIR: '' } };
  for (const step of others) assert.ok(runs(step, context), `${step.name} still runs without wasm-pack`);
});

test('the guard warns, without failing, when wasm-pack would rebuild a used hit', (t) => {
  const guard = stepNamed('Warn when a used WASM cache hit would be rebuilt');
  const at = (step) => buildSteps.indexOf(step);
  assert.ok(at(guard) > at(buildSteps.find((s) => s.uses === ACTION)) && at(guard) < at(stepNamed('Build packages')));
  const when = (build) => runs(guard, { steps: { wasm: { outputs: { build } } } });
  assert.deepEqual(['false', 'true', undefined].map(when), [true, false, false]);

  const dir = mkdtempSync(join(tmpdir(), 'wasm-pack-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const install = (bin) => {
    mkdirSync(join(dir, bin), { recursive: true });
    writeFileSync(join(dir, bin, 'wasm-pack'), '#!/bin/sh\n');
    chmodSync(join(dir, bin, 'wasm-pack'), 0o755);
  };
  install('on-path');
  install('home/.cargo/bin');
  const run = (home, path) => {
    // An absolute bash: the probe's PATH holds only what the case puts there.
    const res = spawnSync('/bin/bash', ['-e', '-c', guard.run], { encoding: 'utf-8', env: { HOME: join(dir, home), PATH: path } });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout;
  };
  const empty = join(dir, 'empty');
  assert.equal(run('empty', empty), '');
  assert.match(run('empty', join(dir, 'on-path')), /^::warning /);
  assert.match(run('home', empty), /^::warning /);
});
