/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Secondary CI workflow cache & toolchain contract:
 * - server-binaries.yml and ifcopenshell-parity.yml rely on rust-toolchain.toml
 *   via `rustup show` instead of installing an unused `dtolnay/rust-toolchain`
 *   `stable` toolchain.
 * - server-binaries.yml, autodesk-cloud.yml, and ifcopenshell-parity.yml cache
 *   Cargo artifacts with pinned `Swatinem/rust-cache` (`shared-key: main`,
 *   main-only `save-if`, and `workspaces: rust/python` for the standalone
 *   PyO3 workspace).
 * - ifcopenshell-parity.yml and export-schema-conformance.yml cache pip wheels
 *   keyed on `tools/ifcopenshell_reference/requirements.lock` and share
 *   main-seeded pnpm stores via `./.github/actions/restore-pnpm-store`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PIP_LOCK = 'tools/ifcopenshell_reference/requirements.lock';
const PINNED_ACTION_RE = /^[^@\s]+@[0-9a-f]{40}$/;

function loadWorkflow(relPath) {
  const doc = parseDocument(readFileSync(join(REPO_ROOT, relPath), 'utf8'), { uniqueKeys: true });
  assert.deepEqual(doc.errors, [], `${relPath} YAML parse errors: ${doc.errors.map((e) => e.message).join('; ')}`);
  return doc.toJS();
}

/** Evaluate the `==`, `!=`, `&&`, `||` subset of GitHub Actions expressions. */
function evalExpr(expression, context) {
  const code = String(expression)
    .replace(/^\$\{\{(.*)\}\}$/s, '$1')
    .replace(/\.([A-Za-z_][\w-]*)/g, '?.["$1"]');
  return Function(...Object.keys(context), `return (${code});`)(...Object.values(context));
}

function isAction(step, prefix) {
  return typeof step?.uses === 'string' && step.uses.startsWith(`${prefix}@`);
}

function assertPinned(step, label) {
  assert.match(String(step?.uses ?? ''), PINNED_ACTION_RE, `${label} must be pinned to a 40-hex commit SHA`);
}

function assertMainOnlyPnpmCache(steps, label) {
  const nodeIdx = steps.findIndex((s) => isAction(s, 'actions/setup-node'));
  assert.notEqual(nodeIdx, -1, `${label}: missing actions/setup-node`);
  const nodeStep = steps[nodeIdx];
  const cacheExpr = nodeStep.with?.cache;
  assert.ok(cacheExpr, `${label}: actions/setup-node must configure main-only pnpm cache`);
  assert.equal(evalExpr(cacheExpr, { github: { ref: 'refs/heads/main' } }), 'pnpm', `${label}: main must enable pnpm cache`);
  assert.equal(evalExpr(cacheExpr, { github: { ref: 'refs/pull/1/merge' } }), '', `${label}: PRs must not write pnpm cache via setup-node`);

  const restoreIdx = steps.findIndex((s) => s.uses === './.github/actions/restore-pnpm-store');
  assert.notEqual(restoreIdx, -1, `${label}: missing ./.github/actions/restore-pnpm-store`);
  assert.ok(restoreIdx > nodeIdx, `${label}: restore-pnpm-store must run after actions/setup-node`);
  const restoreStep = steps[restoreIdx];
  assert.ok(restoreStep.if, `${label}: restore-pnpm-store must be gated off main`);
  assert.equal(Boolean(evalExpr(restoreStep.if, { github: { ref: 'refs/heads/main' }, steps: { filter: { outputs: { cost: 'true' } } } })), false, `${label}: main must skip restore-pnpm-store`);
  assert.equal(Boolean(evalExpr(restoreStep.if, { github: { ref: 'refs/pull/1/merge' }, steps: { filter: { outputs: { cost: 'true' } } } })), true, `${label}: PRs must run restore-pnpm-store`);
}

test('pip cache dependency lockfile exists on disk', () => {
  assert.equal(existsSync(join(REPO_ROOT, PIP_LOCK)), true, `${PIP_LOCK} must exist`);
});

test('server-binaries.yml drops unused stable toolchain, caches validation jobs, and keeps release cache-isolated', () => {
  const wf = loadWorkflow('.github/workflows/server-binaries.yml');
  const validatedJobs = [
    'validate-server-binaries',
    'validate-server-binaries-cross',
  ];

  for (const jobId of validatedJobs) {
    const steps = wf.jobs[jobId]?.steps ?? [];
    assert.equal(
      steps.some((s) => isAction(s, 'dtolnay/rust-toolchain')),
      false,
      `${jobId} must not install unused dtolnay/rust-toolchain stable`,
    );

    const rustupIdx = steps.findIndex((s) => typeof s.run === 'string' && /\brustup show\b/.test(s.run));
    const cacheIdx = steps.findIndex((s) => isAction(s, 'Swatinem/rust-cache'));
    const buildIdx = steps.findIndex((s) => s.name === 'Build Server Binary');

    assert.notEqual(rustupIdx, -1, `${jobId}: missing rustup show step`);
    assert.notEqual(cacheIdx, -1, `${jobId}: missing Swatinem/rust-cache step`);
    assert.notEqual(buildIdx, -1, `${jobId}: missing Build Server Binary step`);
    assert.ok(rustupIdx < cacheIdx && cacheIdx < buildIdx, `${jobId}: rustup show -> rust-cache -> Build Server Binary order`);

    const cacheStep = steps[cacheIdx];
    assertPinned(cacheStep, `${jobId} rust-cache`);
    // Literal GitHub Actions expression in YAML, not a JS template literal.
    // eslint-disable-next-line no-template-curly-in-string
    assert.equal(cacheStep.with?.['prefix-key'], 'ci-server-bin-${{ matrix.target }}');
    assert.equal(cacheStep.with?.['shared-key'], 'main');
    assert.ok(cacheStep.with?.['save-if'], `${jobId}: rust-cache must define save-if`);

    assert.equal(
      Boolean(evalExpr(cacheStep.with['save-if'], { github: { ref: 'refs/heads/main' } })),
      true,
      `${jobId}: save-if must be true on main`,
    );
    assert.equal(
      Boolean(evalExpr(cacheStep.with['save-if'], { github: { ref: 'refs/pull/42/merge' } })),
      false,
      `${jobId}: save-if must be false on PRs`,
    );
  }

  // Publishing job (`contents: write`) must drop unused stable toolchain too,
  // but must NOT restore Cargo cache shared with validation jobs.
  const releaseSteps = wf.jobs['release-server-binaries']?.steps ?? [];
  assert.equal(
    releaseSteps.some((s) => isAction(s, 'dtolnay/rust-toolchain')),
    false,
    'release-server-binaries must not install unused dtolnay/rust-toolchain stable',
  );
  assert.notEqual(
    releaseSteps.findIndex((s) => typeof s.run === 'string' && /\brustup show\b/.test(s.run)),
    -1,
    'release-server-binaries: missing rustup show step',
  );
  assert.equal(
    releaseSteps.some((s) => isAction(s, 'Swatinem/rust-cache')),
    false,
    'release-server-binaries must remain cache-isolated (no Swatinem/rust-cache step)',
  );
});

test('autodesk-cloud.yml caches Cargo before building ifc-lite-cloud-import', () => {
  const wf = loadWorkflow('.github/workflows/autodesk-cloud.yml');
  const steps = wf.jobs['forma-contract']?.steps ?? [];

  const rustupIdx = steps.findIndex((s) => typeof s.run === 'string' && /\brustup show\b/.test(s.run));
  const cacheIdx = steps.findIndex((s) => isAction(s, 'Swatinem/rust-cache'));
  const buildIdx = steps.findIndex((s) => typeof s.run === 'string' && /\bcargo build\b/.test(s.run));

  assert.notEqual(rustupIdx, -1, 'forma-contract: missing rustup show');
  assert.notEqual(cacheIdx, -1, 'forma-contract: missing Swatinem/rust-cache');
  assert.notEqual(buildIdx, -1, 'forma-contract: missing cargo build');
  assert.ok(rustupIdx < cacheIdx && cacheIdx < buildIdx, 'forma-contract: rustup show -> rust-cache -> cargo build');

  const cacheStep = steps[cacheIdx];
  assertPinned(cacheStep, 'autodesk-cloud rust-cache');
  assert.equal(cacheStep.with?.['prefix-key'], 'ci-autodesk-cloud');
  assert.equal(cacheStep.with?.['shared-key'], 'main');
  assert.equal(Boolean(evalExpr(cacheStep.with?.['save-if'], { github: { ref: 'refs/heads/main' } })), true);
  assert.equal(Boolean(evalExpr(cacheStep.with?.['save-if'], { github: { ref: 'refs/pull/1/merge' } })), false);
});

test('ifcopenshell-parity.yml shares rust/python cache, pip cache, pnpm store, and cost wasm prefix', () => {
  const wf = loadWorkflow('.github/workflows/ifcopenshell-parity.yml');

  for (const jobId of ['quick', 'full']) {
    const steps = wf.jobs[jobId]?.steps ?? [];
    assert.equal(
      steps.some((s) => isAction(s, 'dtolnay/rust-toolchain')),
      false,
      `${jobId} must not install unused dtolnay/rust-toolchain stable`,
    );

    const rustupIdx = steps.findIndex((s) => typeof s.run === 'string' && /\brustup show\b/.test(s.run));
    const cacheIdx = steps.findIndex((s) => isAction(s, 'Swatinem/rust-cache'));
    assert.notEqual(rustupIdx, -1, `${jobId}: missing rustup show`);
    assert.notEqual(cacheIdx, -1, `${jobId}: missing Swatinem/rust-cache`);
    assert.ok(rustupIdx < cacheIdx, `${jobId}: rustup show must precede Swatinem/rust-cache`);

    const cacheStep = steps[cacheIdx];
    assertPinned(cacheStep, `${jobId} rust-cache`);
    assert.equal(cacheStep.with?.workspaces, 'rust/python');
    assert.equal(cacheStep.with?.['prefix-key'], 'ci-ifcopenshell-parity');
    assert.equal(cacheStep.with?.['shared-key'], 'main');
    assert.equal(Boolean(evalExpr(cacheStep.with?.['save-if'], { github: { ref: 'refs/heads/main' } })), true);
    assert.equal(Boolean(evalExpr(cacheStep.with?.['save-if'], { github: { ref: 'refs/pull/1/merge' } })), false);

    const pythonSteps = steps.filter((s) => isAction(s, 'actions/setup-python'));
    assert.ok(pythonSteps.length > 0, `${jobId}: expected setup-python steps`);
    for (const py of pythonSteps) {
      assert.equal(py.with?.cache, 'pip', `${jobId}: setup-python must enable pip cache`);
      assert.equal(py.with?.['cache-dependency-path'], PIP_LOCK, `${jobId}: setup-python must key on ${PIP_LOCK}`);
    }
  }

  assertMainOnlyPnpmCache(wf.jobs.full.steps, 'ifcopenshell-parity.yml:full');

  const costFullPy = wf.jobs['cost-full'].steps.find((s) => isAction(s, 'actions/setup-python'));
  assert.ok(costFullPy, 'cost-full: missing setup-python');
  assert.equal(costFullPy.with?.cache, 'pip');
  assert.equal(costFullPy.with?.['cache-dependency-path'], PIP_LOCK);

  const costQuickWasm = wf.jobs['cost-quick'].steps.find((s) => s.uses === './.github/actions/setup-wasm-build');
  const costFullWasm = wf.jobs['cost-full'].steps.find((s) => s.uses === './.github/actions/setup-wasm-build');
  assert.ok(costQuickWasm && costFullWasm, 'cost-quick and cost-full must use setup-wasm-build');
  assert.equal(costFullWasm.with?.['cache-prefix'], costQuickWasm.with?.['cache-prefix']);
});

test('export-schema-conformance.yml caches pnpm stores and pip wheels in both jobs', () => {
  const wf = loadWorkflow('.github/workflows/export-schema-conformance.yml');

  for (const jobId of ['validate', 'terrain-imagery']) {
    const steps = wf.jobs[jobId]?.steps ?? [];
    assertMainOnlyPnpmCache(steps, `export-schema-conformance.yml:${jobId}`);

    const py = steps.find((s) => isAction(s, 'actions/setup-python'));
    assert.ok(py, `${jobId}: missing setup-python`);
    assert.equal(py.with?.cache, 'pip');
    assert.equal(py.with?.['cache-dependency-path'], PIP_LOCK);
  }
});
