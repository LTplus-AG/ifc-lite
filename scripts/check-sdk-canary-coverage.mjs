#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ratchet: test.yml's `sdk_canary` path filter, which gates the `sdk-canary`
 * lane, must cover every workspace package that lane runs.
 *
 * THE DEFECT (#3452). The canary runs the CLI and the extensions SDK, built
 * with the FULL transitive workspace-dependency closure of both (turbo's
 * `build` depends on `^build`). The trigger once named only
 * `packages/extensions/**` and `packages/cli/**`: two of about thirty packages
 * the canaries actually run. A PR touching any other package in the closure
 * (`parser`, `sdk`, `wasm`, ...) triggered no run at all: not a failure, no row,
 * indistinguishable from a pass to anyone reading the check list.
 *
 * `scripts/check-ci-path-coverage.mjs` cannot see this class: it follows path
 * literals in gate scripts, and this lane's input is a package graph, not a
 * path. This gate exists to cover exactly that blind spot.
 *
 * WHAT THIS DOES. Takes the packages the lane runs (`SDK_CANARY_PACKAGES` in
 * ci-run-sdk-canaries.mjs), walks the REAL `dependencies` + `devDependencies`
 * workspace graph (both -- turbo's package graph does not distinguish them) to
 * the full transitive closure, and checks every package's directory against the
 * filters the lane's `if:` names. Anything uncovered is a NAMED violation.
 *
 * Until #13305 the lane was its own workflow (sdk-canary.yml) with an
 * `on.pull_request.paths` list and a `pnpm turbo build --filter=...` step this
 * gate read. It now lives in test.yml and reuses `build`'s build-output.
 *
 * FAILS CLOSED. A missing workflow or lane, an unparseable filter block, a
 * filter the lane names that does not exist, a closure package with no
 * `packages/<dir>` on disk, or a dependency name the workspace scan never saw --
 * each is a NAMED failure, never a silent pass.
 *
 * Run via `node scripts/check-sdk-canary-coverage.mjs` (CI Node tests job).
 * `--root <dir>` points it at a mutated copy of the tree and `--targets a,b`
 * replaces the package list; that is how `check-sdk-canary-coverage.test.mjs`
 * proves it fires.
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { gatingFilters, matchesAny, parseFilterBlock, splitJobs } from './lib/ci-path-coverage.mjs';
import { listWorkspacePackages } from './lib/list-workspace-packages.mjs';
import { SDK_CANARY_PACKAGES } from './ci-run-sdk-canaries.mjs';

const flag = (name) => {
  const at = process.argv.indexOf(name);
  return at !== -1 ? process.argv[at + 1] : undefined;
};
const ROOT = flag('--root') ?? join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = flag('--targets')?.split(',').filter(Boolean) ?? SDK_CANARY_PACKAGES;

const WORKFLOW = '.github/workflows/test.yml';
const JOB = 'sdk-canary';
const abs = (p) => join(ROOT, p);

class CheckFailure extends Error {}
function fail(message) {
  throw new CheckFailure(message);
}

function main() {
  let text;
  try {
    text = readFileSync(abs(WORKFLOW), 'utf8');
  } catch (err) {
    fail(`cannot read ${WORKFLOW}: ${err.code || err.message}.`);
  }
  const targets = TARGETS;
  if (targets.length === 0) fail('no canary packages to check. Refusing to check coverage of an empty target set as if it were correct.');

  // 2. The real workspace dependency graph: every packages/* package, keyed
  //    by its package.json `name`, with the union of its `dependencies` and
  //    `devDependencies` that use the `workspace:` protocol.
  const { packages } = listWorkspacePackages(ROOT, fail, ['packages']);
  const byName = new Map();
  for (const pkg of packages) {
    const name = pkg.pkgJson?.name;
    if (typeof name !== 'string' || name === '') {
      fail(`${pkg.dir}/package.json has no string "name" -- cannot key the dependency graph.`);
    }
    const deps = { ...(pkg.pkgJson.dependencies || {}), ...(pkg.pkgJson.devDependencies || {}) };
    const workspaceDeps = Object.entries(deps)
      .filter(([, spec]) => typeof spec === 'string' && spec.startsWith('workspace:'))
      .map(([dep]) => dep);
    byName.set(name, { rel: pkg.rel, workspaceDeps });
  }

  // 3. BFS the transitive closure from every build target.
  const closure = new Set();
  const queue = [...targets];
  while (queue.length > 0) {
    const name = queue.pop();
    if (closure.has(name)) continue;
    closure.add(name);
    const info = byName.get(name);
    if (!info) {
      fail(
        `${WORKFLOW}:${JOB} runs "${name}", which is not a package name found under packages/*. ` +
          'Either the workspace moved it or this gate\'s package scan is stale -- either way ' +
          'the closure below would be short, not empty, so refusing rather than proceeding.',
      );
    }
    for (const dep of info.workspaceDeps) queue.push(dep);
  }

  // 4. The trigger: the union of the `changes` filters the lane's `if:` names.
  //    A lane with no filter in its `if:` runs on every path, so nothing can be
  //    uncovered -- the same convention check-ci-path-coverage uses.
  const job = splitJobs(text).find((j) => j.id === JOB);
  if (!job) fail(`${WORKFLOW} has no \`${JOB}\` job. This gate reads that job by name; if it moved, move it here too.`);
  const gating = gatingFilters(job.text, JOB);
  if (gating === null) {
    console.log(`✅ check-sdk-canary-coverage: ${WORKFLOW}:${JOB} is not path-filtered -- every path reaches it.`);
    return;
  }
  let filters;
  try {
    filters = parseFilterBlock(text);
  } catch (err) {
    fail(`cannot read the path filters of ${WORKFLOW}: ${err.message}`);
  }
  const paths = gating.flatMap((name) => filters.get(name) ?? fail(`${WORKFLOW}:${JOB} is gated on filter \`${name}\`, which the changes job does not define.`));

  // 5. The mechanical diff: every closure package's directory must be
  //    covered by some glob in `paths`.
  const violations = [];
  for (const name of [...closure].sort()) {
    const info = byName.get(name);
    if (!matchesAny(info.rel, paths)) {
      violations.push({ name, rel: info.rel });
    }
  }

  if (violations.length > 0) {
    console.error(
      `\n❌ check-sdk-canary-coverage: ${WORKFLOW}:${JOB} runs ${closure.size} package(s) ` +
        `(transitively, from ${targets.join(', ')}) but its filters (${gating.join(', ')}) cover only ` +
        `${closure.size - violations.length} of them.\n`,
    );
    for (const v of violations) {
      console.error(`  • ${v.name} (${v.rel}/**) can break the canary without triggering it.`);
    }
    console.error(
      '\nA change to any of the packages above breaks the canary job without the job ever\n' +
        `running. Add each missing directory to the \`sdk_canary\` filter in ${WORKFLOW}.\n`,
    );
    process.exitCode = 1;
    return;
  }

  console.log(
    `✅ check-sdk-canary-coverage: ${WORKFLOW}:${JOB}'s filters (${gating.join(', ')}) cover all ` +
      `${closure.size} package(s) transitively built from ${targets.join(', ')}.`,
  );
}

try {
  main();
} catch (err) {
  if (err instanceof CheckFailure) {
    console.error(`❌ check-sdk-canary-coverage: ${err.message}`);
    process.exit(1);
  }
  throw err;
}
