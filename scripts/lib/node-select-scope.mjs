/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a PR's changed paths mean for the advisory Node package tests
 * (scripts/ci-node-test-shards.mjs --shadow-preflight / --shadow-run).
 *
 *   changed   a package's source or tests: that package and its dependents run.
 *             Rust source counts as `packages/wasm`, which is built from it.
 *   readers   docs, viewer source, scripts, Rust tests and package READMEs do
 *             not stop the selection (#14587). A package that names such a file
 *             (a fixture, an imported helper) runs too, without its dependents.
 *   ignored   those files when no package names them.
 *   unmapped  everything else: manifests, lockfile, configs, workflows, all of
 *             turbo.json's globalDependencies, and any path not listed here.
 *             One of these stops the whole selection.
 *
 * NAMES ARE LITERAL. A path is found as written in a package's code, relative
 * to the file or to the repo root, then followed through the imports of the
 * named file. A path joined from parts, or a file that a named script reads at
 * runtime, is not seen. The merge queue still runs every package's tests.
 */

import { posix } from 'node:path';

import { globToRegExp } from './ci-path-coverage.mjs';
import { isChangesetName } from './pending-changesets.mjs';
import { affectedTests, buildGraph, createResolver, extensionless } from './viewer-import-graph.mjs';

const PACKAGE_CODE =
  /^(packages\/[a-z0-9-]+)\/(?:(?:src|test|tests)\/.+|[^/.][^/]*\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx))$/s;
const PACKAGE_README = /^(packages\/[a-z0-9-]+)\/README\.md$/;
const CHANGESET_ENTRY = /^\.changeset\/([^/]+)$/;
const RUST_SOURCE = /^rust\/[^/]+\/(?:src\/.+|build\.rs)$/s;
const OUTSIDE = /^(?:docs\/|apps\/viewer\/src\/|scripts\/|rust\/[^/]+\/(?:src|tests|benches)\/)./s;

/** `git grep -E` pattern that finds the lines `namedPaths` needs. */
export const NAMES_OUTSIDE = '(docs|apps/viewer/src|scripts|rust)/';
const NAMED = /(?:^|[\s'"`=(])((?:\.{1,2}\/)*(?:docs|apps\/viewer\/src|scripts|rust)\/[^\s'"`)]*)/g;
const COMMENT_LINE = /^\s*(?:\/\/|\/?\*)/;

/** turbo.json's globalDependencies as a predicate. */
export function globalDependency(globs) {
  const patterns = globs.map((glob) => globToRegExp(glob));
  return (path) => patterns.some((pattern) => pattern.test(path));
}

/** Sort the changed paths into the classes above; `outside` still needs its readers. */
export function classifyPaths(paths, isGlobal) {
  const changed = new Set();
  const readers = new Set();
  const outside = [];
  const unmapped = [];
  for (const path of paths) {
    const code = PACKAGE_CODE.exec(path);
    const readme = PACKAGE_README.exec(path);
    const changeset = CHANGESET_ENTRY.exec(path);
    if (code) changed.add(code[1]);
    else if (readme) readers.add(readme[1]);
    else if (changeset && isChangesetName(changeset[1])) continue;
    // `rust/**` is a global dependency because the WASM is built from it.
    else if (!OUTSIDE.test(path) || (!path.startsWith('rust/') && isGlobal(path))) unmapped.push(path);
    else outside.push(path);
  }
  const packageDirs = [...changed];
  if (outside.some((path) => RUST_SOURCE.test(path))) changed.add('packages/wasm');
  return { packageDirs, changed, readers, outside, unmapped };
}

/**
 * Outside paths named by package code.
 * @param {{ file: string, text: string }[]} lines
 * @returns {Map<string, Set<string>>} path, or prefix ending in `/` or cut at `${` -> workspace dirs
 */
export function namedPaths(lines) {
  const out = new Map();
  for (const { file, text } of lines) {
    if (COMMENT_LINE.test(text)) continue;
    const dir = file.split('/').slice(0, 2).join('/');
    for (const [, raw] of text.matchAll(NAMED)) {
      const literal = raw.replace(/[?#].*$/, '').replace(/\$\{.*$/s, '${');
      for (const base of [posix.dirname(file), '.']) {
        const path = posix.normalize(posix.join(base, literal));
        // A bare root such as `scripts/` names no file.
        if (!OUTSIDE.test(path) || path.endsWith('/${') && path.split('/').length < 3) continue;
        if (!out.has(path)) out.set(path, new Set());
        out.get(path).add(dir);
      }
    }
  }
  return out;
}

/**
 * Which of the affected packages to test. One running total, two caps:
 *   1. the changed packages (`always`), whatever they cost;
 *   2. their direct dependents while the total stays within `directBudget`,
 *      shortest suite first, so that when they do not all fit the fewest are
 *      lost. Any that do not fit are `directLeftOut`: the caller must not
 *      report that sample as a pass;
 *   3. the rest (packages/wasm for a Rust change and what depends on it, readers,
 *      transitive dependents) while the total, tiers 1 and 2 included, stays
 *      within `budget`: nearest first and, at one distance, the longest suite
 *      first (the big suites are the integration-heavy ones).
 * A package that does not fit is skipped and a shorter, later one may still run.
 *
 * @param {{ affected: string[], changed: string[], always: Set<string>, dependencies: Map<string, string[]>,
 *   seconds: Record<string, number>, budget: number, directBudget: number }} input
 *   `changed` starts the distances, `always` runs whatever it costs.
 * @returns {{ ran: string[], leftOut: string[], directLeftOut: string[], estimatedSeconds: number, untimed: string[] }}
 */
export function withinBudget({ affected, changed, always, dependencies, seconds, budget, directBudget }) {
  const distance = new Map(changed.map((name) => [name, 0]));
  for (let near = changed, d = 1; near.length > 0; d++) {
    const next = [...dependencies].filter(([name, deps]) => !distance.has(name) && deps.some((dep) => near.includes(dep)));
    for (const [name] of next) distance.set(name, d);
    near = next.map(([name]) => name);
  }
  // A package that only reads a changed file is not a dependent: before the dependents of tier 3.
  const far = (name) => distance.get(name) ?? 0.5;
  const known = Object.values(seconds).sort((a, b) => a - b);
  const cost = (name) => seconds[name] ?? known[known.length >> 1] ?? 0;
  const direct = new Set(affected.filter((name) => !always.has(name) && (dependencies.get(name) ?? []).some((dep) => always.has(dep))));
  const tier = (name) => (always.has(name) ? 0 : direct.has(name) ? 1 : 2);
  const order = [...affected].sort((a, b) => tier(a) - tier(b)
    || (direct.has(a) ? cost(a) - cost(b) : far(a) - far(b) || cost(b) - cost(a))
    || (a < b ? -1 : 1));
  const ran = [];
  const leftOut = [];
  let used = 0;
  for (const name of order) {
    if (always.has(name) || used + cost(name) <= (direct.has(name) ? directBudget : budget)) {
      ran.push(name);
      used += cost(name);
    } else leftOut.push(name);
  }
  return {
    ran,
    leftOut,
    directLeftOut: leftOut.filter((name) => direct.has(name)),
    estimatedSeconds: Math.round(used),
    untimed: affected.filter((name) => seconds[name] === undefined),
  };
}

/**
 * Partition a selected `ran` list into priority execution tiers so each tier
 * completes in its own Turbo invocation before the next begins:
 *   1. `changed`: directly changed packages (`always`);
 *   2. `direct`: direct dependents of `always` plus direct readers of changed
 *      outside files;
 *   3. `transitive`: remaining selected packages (Rust fan-out, transitive rest).
 * Empty tiers are omitted; every element of `ran` appears in exactly one tier.
 *
 * @param {{ ran: string[], always: Set<string>, dependencies: Map<string, string[]>, readers?: Iterable<string> }} input
 * @returns {{ name: 'changed' | 'direct' | 'transitive', packages: string[] }[]}
 */
export function executionTiers({ ran, always, dependencies, readers = [] }) {
  const readerSet = new Set(readers);
  const direct = new Set(
    ran.filter((name) => !always.has(name) && ((dependencies.get(name) ?? []).some((dep) => always.has(dep)) || readerSet.has(name))),
  );
  return [
    { name: 'changed', packages: ran.filter((name) => always.has(name)) },
    { name: 'direct', packages: ran.filter((name) => direct.has(name)) },
    { name: 'transitive', packages: ran.filter((name) => !always.has(name) && !direct.has(name)) },
  ].filter((group) => group.packages.length > 0);
}

const names = (name, path) => (name.endsWith('${')
  ? path.startsWith(name.slice(0, -2))
  : path === name || extensionless(path) === extensionless(name) || path.startsWith(name.replace(/\/?$/, '/')));

/**
 * The workspace dirs that read each outside path.
 * @param {{ outside: string[], named: Map<string, Set<string>>, files: Set<string>, read: (path: string) => string }} input
 * @returns {Map<string, string[]>} outside path -> sorted dirs (empty: none; Rust source lists `packages/wasm`)
 */
export function readersOf({ outside, named, files, read }) {
  const resolve = createResolver({ files });
  const entries = new Map();
  for (const [name, dirs] of named) {
    const hit = resolve('.', './' + name);
    if (hit.kind === 'file') entries.set(hit.path, new Set([...(entries.get(hit.path) ?? []), ...dirs]));
  }
  const graph = buildGraph({ tests: [...entries.keys()], read, resolve });
  return new Map(outside.map((path) => {
    const dirs = new Set(RUST_SOURCE.test(path) ? ['packages/wasm'] : []);
    for (const [name, by] of named) if (names(name, path)) for (const dir of by) dirs.add(dir);
    for (const entry of affectedTests(graph, [path]).keys()) for (const dir of entries.get(entry)) dirs.add(dir);
    return [path, [...dirs].sort()];
  }));
}
