/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WORKFLOW = join(ROOT, '.github/workflows/test.yml');

const EXPECTED_LANES = ['feature builds', 'feature builds (geometry)'];

const EXPECTED_COMMANDS_BY_LANE = {
  'feature builds': [
    'cargo test -p ifc-lite-export --features parquet-bos',
    'cargo test --locked -p ifc-lite-semantic-wasm --features meter-cli --bin meter-semantic-wasm',
    'cargo test -p ifc-lite-wasm --lib --features retained-browser retained_browser',
    'cargo clippy -p ifc-lite-wasm --features retained-browser --all-targets -- -D warnings',
    'cargo test --locked -p ifc-lite-wasm --features ifcx-param-slice --test ifcx_param_slice --test ifcx_param_file',
    'cargo clippy --locked -p ifc-lite-wasm --features ifcx-param-slice --all-targets -- -D warnings',
    'cargo test --manifest-path rust/python/Cargo.toml',
    'cargo clippy -p ifc-lite-export --features parquet-bos --all-targets -- -D warnings',
    'cargo clippy --locked -p ifc-lite-semantic-wasm --features meter-cli --all-targets -- -D warnings',
  ],
  'feature builds (geometry)': [
    'cargo test -p ifc-lite-geometry --features csg_manifold_gate',
    'cargo clippy -p ifc-lite-geometry --features csg_manifold_gate --all-targets -- -D warnings',
    'cargo clippy -p ifc-lite-geometry --all-features --all-targets -- -D warnings',
    'cargo test -p ifc-lite-geometry --features csg_capture',
    'cargo test -p ifc-lite-geometry --features opening-perf-trace --lib -- csg::consolidate::ring_ops::tests kernel::abutting::tests',
    'cargo test -p ifc-lite-processing --features opening-perf-trace --example opening_work_probe',
    'cargo clippy -p ifc-lite-processing --features opening-perf-trace --example opening_work_probe -- -D warnings',
    'cargo clippy -p ifc-lite-processing --features csg-capture --example csg_scaling_bench -- -D warnings',
    'cargo test --locked -p ifc-lite-processing --features probe-phase-timings --test probe_phase_timings --example perf_probe',
  ],
};

function cargoLines(step) {
  return String(step.run ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('cargo test ') || line.startsWith('cargo clippy '));
}

function lanesMatchingCondition(cond) {
  if (!cond) return [...EXPECTED_LANES];
  return EXPECTED_LANES.filter((lane) => cond.includes(`matrix.lane == '${lane}'`));
}

test('rust-full splits into two balanced matrix legs preserving the required check name', () => {
  const wf = parse(readFileSync(WORKFLOW, 'utf8'));
  const job = wf.jobs['rust-full'];
  assert.ok(job, 'rust-full job must exist');
  assert.equal(job.strategy?.['fail-fast'], false, 'fail-fast must be false so both legs report');
  assert.deepEqual(job.strategy?.matrix?.lane, EXPECTED_LANES);
  assert.equal(job.name, 'Rust tests ($' + '{{ matrix.lane }})', 'template name keeps skipped runs off the required check');

  const cacheStep = job.steps.find((s) => s.name === 'Cargo cache');
  assert.ok(cacheStep, 'Cargo cache step must exist');
  const prefix = String(cacheStep.with?.['prefix-key'] ?? '');
  assert.match(prefix, /matrix\.lane == 'feature builds'/, 'each lane must use its own cache prefix');
  assert.match(prefix, /'ci-rust-full'/, 'first lane reuses the existing ci-rust-full cache');
  assert.match(prefix, /'ci-rust-full-geometry'/, 'second lane uses a distinct cache prefix');
});

test('every rust-full cargo command runs in exactly one lane with zero omissions or duplicates', () => {
  const wf = parse(readFileSync(WORKFLOW, 'utf8'));
  const job = wf.jobs['rust-full'];
  const observed = {
    'feature builds': [],
    'feature builds (geometry)': [],
  };

  for (const step of job.steps) {
    const lines = cargoLines(step);
    if (lines.length === 0) continue;
    const matched = lanesMatchingCondition(step.if);
    assert.equal(
      matched.length,
      1,
      `step "${step.name}" must be gated on exactly one rust-full lane, matched ${JSON.stringify(matched)} (if: ${step.if ?? 'none'})`,
    );
    observed[matched[0]].push(...lines);
  }

  assert.deepEqual(observed, EXPECTED_COMMANDS_BY_LANE);
  const allObserved = [...observed['feature builds'], ...observed['feature builds (geometry)']];
  assert.equal(new Set(allObserved).size, allObserved.length, 'no cargo command may be duplicated across lanes');
});
