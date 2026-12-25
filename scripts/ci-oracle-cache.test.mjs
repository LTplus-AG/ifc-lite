/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW_PATH = join(ROOT, '.github/workflows/test.yml');
const ORACLE_COMMIT = '97d8add207104d5801c0c8d62e40fa7066e848f8';
const EXPECTED_CACHE_KEY = `diff-main-oracle-v1-\${{ runner.os }}-${ORACLE_COMMIT}`;
const EXPECTED_CACHE_PATH = `~/.cache/ifc-lite-diff-main-oracle/${ORACLE_COMMIT}`;
const SECTION_LOCKFILE = 'tools/ifcopenshell_reference/requirements.lock';
const SETUP_PYTHON_USES = 'actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0';
const RUST_TOOLCHAIN_USES = 'dtolnay/rust-toolchain@d915a31d3cb64096b97269d1c7dd6373c82e7d31';

const VALID_ORACLE_SOURCE = [
  'export function createIdentityMapSidecar() {}',
  'export function createLineageSidecar() {}',
  'export function validateLineageSidecar() {}',
  'export function rekeyByLineage() {}',
  '',
].join('\n');

function loadWorkflow() {
  const doc = parseDocument(readFileSync(WORKFLOW_PATH, 'utf8'));
  assert.deepEqual(doc.errors, [], `test.yml YAML parse errors: ${doc.errors.map((e) => e.message).join('; ')}`);
  return doc.toJS();
}

function findStep(job, predicate, label) {
  assert.ok(Array.isArray(job?.steps), `expected steps array on job for ${label}`);
  const step = job.steps.find(predicate);
  assert.ok(step, `missing step: ${label}`);
  return step;
}

function writeExecutable(dir, name, content) {
  const full = join(dir, name);
  writeFileSync(full, content, 'utf8');
  chmodSync(full, 0o755);
  return full;
}

function parseKeyValues(filePath) {
  const out = {};
  for (const line of readFileSync(filePath, 'utf8').split('\n')) {
    const [key, ...rest] = line.split('=');
    if (key && rest.length > 0) out[key] = rest.join('=');
  }
  return out;
}

/** Run a detect step's bash script inside a real temp git repo comparing origin/main...HEAD. */
function runDetectStepForPaths(runScript, changedPaths) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-oracle-detect-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');
    writeFileSync(join(dir, 'README.md'), 'base\n');
    git('add', 'README.md');
    git('commit', '-m', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', '-b', 'pr');

    for (const rel of changedPaths) {
      const full = join(dir, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, 'changed\n');
    }
    git('add', '-A');
    git('commit', '-m', 'change');

    const githubOutput = join(dir, 'github-output.txt');
    writeFileSync(githubOutput, '');
    const res = spawnSync('bash', ['-e', '-c', runScript], {
      cwd: dir,
      env: { ...process.env, GITHUB_OUTPUT: githubOutput },
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `detect step failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    return parseKeyValues(githubOutput);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Execute a Stage diff-oracle step's bash script in an isolated HOME + RUNNER_TEMP + stubbed PATH. */
function runStageStep(runScript, { cacheHit, cachedOracleSource = null }) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-oracle-stage-'));
  try {
    const home = join(dir, 'home');
    const runnerTemp = join(dir, 'temp');
    const binDir = join(dir, 'bin');
    const logFile = join(dir, 'commands.log');
    const githubEnv = join(dir, 'github-env.txt');
    mkdirSync(home, { recursive: true });
    mkdirSync(runnerTemp, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    writeFileSync(logFile, '');
    writeFileSync(githubEnv, '');

    const oracleDir = join(home, '.cache/ifc-lite-diff-main-oracle', ORACLE_COMMIT, 'packages/diff');
    if (cachedOracleSource !== null) {
      mkdirSync(join(oracleDir, 'dist'), { recursive: true });
      writeFileSync(join(oracleDir, 'package.json'), JSON.stringify({ name: '@ifc-lite/diff', type: 'module' }));
      writeFileSync(join(oracleDir, 'dist/index.js'), cachedOracleSource);
    }

    writeExecutable(
      binDir,
      'git',
      `#!/usr/bin/env bash
set -euo pipefail
echo "git $*" >> ${JSON.stringify(logFile)}
case "$1" in
  worktree)
    case "$2" in
      prune) exit 0 ;;
      add)
        target="$4"
        mkdir -p "$target/packages/diff"
        printf '%s' '{"name":"@ifc-lite/diff","type":"module"}' > "$target/packages/diff/package.json"
        exit 0
        ;;
      remove)
        rm -rf "$4"
        exit 0
        ;;
    esac
    ;;
  rev-parse)
    echo ${JSON.stringify(ORACLE_COMMIT)}
    exit 0
    ;;
  diff)
    exit 0
    ;;
esac
echo "unexpected git call: $*" >&2
exit 99
`,
    );

    writeExecutable(
      binDir,
      'pnpm',
      `#!/usr/bin/env bash
set -euo pipefail
echo "pnpm $*" >> ${JSON.stringify(logFile)}
if [ "$1" = "install" ]; then
  exit 0
fi
if [ "$1" = "--filter" ] && [ "$2" = "@ifc-lite/diff" ] && [ "$3" = "build" ]; then
  mkdir -p packages/diff/dist
  cat <<'EOF' > packages/diff/dist/index.js
${VALID_ORACLE_SOURCE}EOF
  exit 0
fi
echo "unexpected pnpm call: $*" >&2
exit 99
`,
    );

    const res = spawnSync('bash', ['-e', '-c', runScript], {
      cwd: dir,
      env: {
        ...process.env,
        HOME: home,
        RUNNER_TEMP: runnerTemp,
        GITHUB_ENV: githubEnv,
        ORACLE_CACHE_HIT: cacheHit ? 'true' : '',
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
      },
      encoding: 'utf8',
    });

    const commands = readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
    const exportedEnv = parseKeyValues(githubEnv);
    return { status: res.status, stdout: res.stdout, stderr: res.stderr, commands, exportedEnv, oracleDir, runnerTemp };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('test.yml diff-main-oracle cache, revert-oracle path gates, and shard-3 pip cache', () => {
  const workflow = loadWorkflow();
  const revertOracle = workflow.jobs['revert-oracle'];
  const nodeTests = workflow.jobs['node-tests'];

  test('both revert-oracle and node-tests cache the immutable diff-main-oracle with identical main-cache key and path', () => {
    const revertCache = findStep(revertOracle, (s) => s.id === 'diff-oracle-cache', 'revert-oracle diff-oracle-cache');
    const nodeCache = findStep(nodeTests, (s) => s.id === 'diff-oracle-cache', 'node-tests diff-oracle-cache');

    for (const [jobName, step] of [['revert-oracle', revertCache], ['node-tests', nodeCache]]) {
      assert.equal(step.uses, './.github/actions/main-cache', `${jobName} must use main-cache`);
      assert.equal(step.with?.key, EXPECTED_CACHE_KEY, `${jobName} cache key must pin ${ORACLE_COMMIT}`);
      assert.equal(step.with?.path, EXPECTED_CACHE_PATH, `${jobName} cache path must pin ${ORACLE_COMMIT}`);
    }

    assert.equal(nodeCache.if, 'matrix.shard == 4', 'node-tests diff-oracle-cache must run only on shard 4');
    assert.equal(revertCache.if, "steps.diff-oracle.outputs.needed == 'true'", 'revert-oracle diff-oracle-cache must be path-gated');
  });

  test('both revert-oracle and node-tests skip worktree/install/build on cache hit yet always run ORACLE_PROOF', () => {
    const expectedSha = createHash('sha256').update(VALID_ORACLE_SOURCE).digest('hex');

    for (const [jobName, job, expectedIf] of [
      ['revert-oracle', revertOracle, "steps.diff-oracle.outputs.needed == 'true'"],
      ['node-tests', nodeTests, 'matrix.shard == 4'],
    ]) {
      const stage = findStep(
        job,
        (s) => s.name === 'Stage independent current-main TS diff oracle (#8042)',
        `${jobName} stage oracle`,
      );
      assert.equal(stage.if, expectedIf, `${jobName} stage step must not skip on cache hit`);
      assert.equal(
        stage.env?.ORACLE_CACHE_HIT,
        // Literal GitHub Actions expression, not a JS template string.
        // eslint-disable-next-line no-template-curly-in-string
        '${{ steps.diff-oracle-cache.outputs.cache-hit }}',
        `${jobName} must wire diff-oracle-cache cache-hit into env`,
      );

      // 1. Cache hit with valid oracle: skips git worktree + pnpm install + build, still runs ORACLE_PROOF.
      const hit = runStageStep(stage.run, { cacheHit: true, cachedOracleSource: VALID_ORACLE_SOURCE });
      assert.equal(hit.status, 0, `${jobName} cache hit failed:\n${hit.stderr}`);
      assert.deepEqual(hit.commands, [], `${jobName} must not invoke git or pnpm on cache hit`);
      const receipt = JSON.parse(hit.stdout.trim());
      assert.equal(receipt.oracle, 'current-main-production-TS');
      assert.equal(receipt.sourceCommit, ORACLE_COMMIT);
      assert.equal(receipt.sha256, expectedSha);
      assert.equal(hit.exportedEnv.IFC_LITE_CURRENT_MAIN_DIFF_ORACLE, join(hit.oracleDir, 'dist/index.js'));

      // 2. Cache hit with invalid facade module: ORACLE_PROOF must still fail closed.
      const tampered = runStageStep(stage.run, {
        cacheHit: true,
        cachedOracleSource: `${VALID_ORACLE_SOURCE}export function initDiff() {}\n`,
      });
      assert.notEqual(tampered.status, 0, `${jobName} ORACLE_PROOF must reject facade module even on cache hit`);
      assert.deepEqual(tampered.commands, [], `${jobName} tampered hit should fail in ORACLE_PROOF without rebuilding`);

      // 3. Cache miss: builds via detached worktree, cleans worktree, copies dist + package.json, runs ORACLE_PROOF.
      const miss = runStageStep(stage.run, { cacheHit: false });
      assert.equal(miss.status, 0, `${jobName} cache miss failed:\n${miss.stderr}`);
      const worktreePath = join(miss.runnerTemp, 'diff-main-oracle-src');
      assert.deepEqual(miss.commands, [
        'git worktree prune',
        `git worktree add --detach ${worktreePath} ${ORACLE_COMMIT}`,
        'git rev-parse HEAD',
        'pnpm install --frozen-lockfile',
        'pnpm --filter @ifc-lite/diff build',
        'git diff --exit-code HEAD --',
        `git worktree remove --force ${worktreePath}`,
      ], `${jobName} cache miss must execute the exact isolated build and cleanup sequence`);
      const missReceipt = JSON.parse(miss.stdout.trim());
      assert.equal(missReceipt.sourceCommit, ORACLE_COMMIT);
      assert.equal(missReceipt.sha256, expectedSha);
    }
  });

  test('revert-oracle skips diff-main-oracle on unrelated paths and enables it for wasm/diff paths', () => {
    const detect = findStep(revertOracle, (s) => s.id === 'diff-oracle', 'revert-oracle diff-oracle detect');

    for (const affected of [
      ['packages/wasm/test/diff-host-date.test.mjs'],
      ['packages/diff/src/index.ts'],
      ['rust/diff/src/lib.rs'],
      ['rust/diff-wasm/src/diff.rs'],
    ]) {
      const out = runDetectStepForPaths(detect.run, affected);
      assert.equal(out.needed, 'true', `expected diff-oracle needed=true for ${affected.join(', ')}`);
    }

    for (const unaffected of [
      ['apps/viewer/src/App.tsx'],
      ['packages/renderer/src/index.ts'],
      ['packages/export/src/ifc-exporter.ts'],
      ['rust/geometry/src/lib.rs'],
      ['scripts/check-ci-path-coverage.mjs'],
    ]) {
      const out = runDetectStepForPaths(detect.run, unaffected);
      assert.equal(out.needed, 'false', `expected diff-oracle needed=false for ${unaffected.join(', ')}`);
    }
  });

  test('revert-oracle skips rustfmt on unrelated paths and enables it for Rust/codegen paths', () => {
    const detect = findStep(revertOracle, (s) => s.id === 'rustfmt', 'revert-oracle rustfmt detect');
    const install = findStep(revertOracle, (s) => s.uses === RUST_TOOLCHAIN_USES, 'revert-oracle dtolnay/rust-toolchain');

    assert.equal(install.if, "steps.rustfmt.outputs.needed == 'true'");
    assert.equal(install.with?.toolchain, 'stable');
    assert.equal(install.with?.components, 'rustfmt');

    for (const affected of [
      ['rust/core/src/generated/schema.rs'],
      ['packages/codegen/src/rust-generator.ts'],
      ['packages/parser/src/generated/schema-registry.ts'],
      ['packages/data/src/ifc-schema/generated/entities.ts'],
      ['scripts/check-codegen-sync.mjs'],
      ['scripts/check-codegen-sync.test.mjs'],
      ['scripts/lib/check-canonical-rust-codegen.mjs'],
      ['Cargo.toml'],
      ['Cargo.lock'],
      ['rust-toolchain.toml'],
    ]) {
      const out = runDetectStepForPaths(detect.run, affected);
      assert.equal(out.needed, 'true', `expected rustfmt needed=true for ${affected.join(', ')}`);
    }

    for (const unaffected of [
      ['apps/viewer/src/App.tsx'],
      ['packages/renderer/src/index.ts'],
      ['packages/cli/src/index.ts'],
      ['packages/wasm/test/diff-host-date.test.mjs'],
      ['scripts/ci-node-test-shards.mjs'],
    ]) {
      const out = runDetectStepForPaths(detect.run, unaffected);
      assert.equal(out.needed, 'false', `expected rustfmt needed=false for ${unaffected.join(', ')}`);
    }
  });

  test('node-tests shard 3 caches pip against tools/ifcopenshell_reference/requirements.lock', () => {
    assert.equal(existsSync(join(ROOT, SECTION_LOCKFILE)), true, `lockfile must exist: ${SECTION_LOCKFILE}`);

    const setupPython = findStep(
      nodeTests,
      (s) => s.name === 'Setup independent section-export oracle',
      'node-tests shard 3 setup-python',
    );
    assert.equal(setupPython.if, 'matrix.shard == 3');
    assert.equal(setupPython.uses, SETUP_PYTHON_USES);
    assert.equal(setupPython.with?.['python-version'], '3.12');
    assert.equal(setupPython.with?.cache, 'pip');
    assert.equal(setupPython.with?.['cache-dependency-path'], SECTION_LOCKFILE);

    const reopenStep = findStep(
      nodeTests,
      (s) => s.name === 'Reopen current Haus crop with IfcOpenShell',
      'node-tests shard 3 reopen Haus crop',
    );
    assert.equal(reopenStep.if, 'matrix.shard == 3');

    // Execute the reopen step with stubbed pip and python to verify it installs the exact cached lockfile.
    const dir = mkdtempSync(join(tmpdir(), 'ci-oracle-pip-'));
    try {
      const binDir = join(dir, 'bin');
      const pipArgsFile = join(dir, 'pip-args.txt');
      mkdirSync(binDir, { recursive: true });
      writeExecutable(binDir, 'pip', `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > ${JSON.stringify(pipArgsFile)}\n`);
      writeExecutable(binDir, 'python', '#!/usr/bin/env bash\nexit 0\n');
      const res = spawnSync('bash', ['-e', '-c', reopenStep.run], {
        cwd: dir,
        env: { ...process.env, IFC_LITE_SECTION_EVIDENCE_DIR: dir, PATH: `${binDir}:${process.env.PATH ?? ''}` },
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, `reopen step failed: ${res.stderr}`);
      const pipArgs = readFileSync(pipArgsFile, 'utf8').trim().split('\n');
      assert.deepEqual(pipArgs, ['install', '-r', SECTION_LOCKFILE]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
