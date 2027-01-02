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
 *   readerDistances?: Map<string, number>, seconds: Record<string, number>, budget: number, directBudget: number }} input
 *   `changed` starts the distances, `always` runs whatever it costs.
 * @returns {{ ran: string[], leftOut: string[], directLeftOut: string[], estimatedSeconds: number, untimed: string[] }}
 */
export function withinBudget({ affected, changed, always, dependencies, readerDistances = new Map(), seconds, budget, directBudget }) {
  const distance = new Map(changed.map((name) => [name, 0]));
  for (let near = changed, d = 1; near.length > 0; d++) {
    const next = [...dependencies].filter(([name, deps]) => !distance.has(name) && deps.some((dep) => near.includes(dep)));
    for (const [name] of next) distance.set(name, d);
    near = next.map(([name]) => name);
  }
  // A package that reads a changed file uses its shortest import hop distance
  // (`hops - 0.5`: 0.5 for direct readers, 1.5+ for transitive readers). When
  // no reader distance map is supplied, unknown non-dependents default to 0.5.
  const far = (name) => {
    const dep = distance.get(name);
    const hops = readerDistances.get(name);
    const read = hops === undefined ? undefined : hops - 0.5;
    if (dep !== undefined && read !== undefined) return Math.min(dep, read);
    return dep ?? read ?? 0.5;
  };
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
 *      outside files (hop distance <= 1);
 *   3. `transitive`: remaining selected packages (Rust fan-out, transitive
 *      readers reached through intermediate imports, transitive dependents).
 * Empty tiers are omitted; every element of `ran` appears in exactly one tier.
 *
 * @param {{ ran: string[], always: Set<string>, dependencies: Map<string, string[]>,
 *   readers?: Iterable<string>, readerDistances?: Map<string, number> }} input
 * @returns {{ name: 'changed' | 'direct' | 'transitive', packages: string[] }[]}
 */
export function executionTiers({ ran, always, dependencies, readers = [], readerDistances = new Map() }) {
  const directReaders = new Set(readers);
  for (const [name, hops] of readerDistances) {
    if (hops <= 1) directReaders.add(name);
  }
  const direct = new Set(
    ran.filter((name) => !always.has(name) && ((dependencies.get(name) ?? []).some((dep) => always.has(dep)) || directReaders.has(name))),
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

function recordMinDistance(distances, dir, hops) {
  const prev = distances.get(dir);
  if (prev === undefined || hops < prev) distances.set(dir, hops);
}

/**
 * The workspace dirs that read each outside path, with shortest hop distance
 * from the package (`1` when directly named/matched, `1 + importDepth` when
 * reached through intermediate imported files).
 * @param {{ outside: string[], named: Map<string, Set<string>>, files: Set<string>, read: (path: string) => string }} input
 * @returns {Map<string, Map<string, number>>} outside path -> sorted dir -> hop distance
 */
export function readerDistancesOf({ outside, named, files, read }) {
  const resolve = createResolver({ files });
  const entries = new Map();
  for (const [name, dirs] of named) {
    const hit = resolve('.', './' + name);
    if (hit.kind === 'file') entries.set(hit.path, new Set([...(entries.get(hit.path) ?? []), ...dirs]));
  }
  const graph = buildGraph({ tests: [...entries.keys()], read, resolve });
  return new Map(outside.map((path) => {
    const distances = new Map();
    if (RUST_SOURCE.test(path)) recordMinDistance(distances, 'packages/wasm', 1);
    for (const [name, by] of named) if (names(name, path)) for (const dir of by) recordMinDistance(distances, dir, 1);
    for (const [entry, depth] of affectedTests(graph, [path])) {
      for (const dir of entries.get(entry)) recordMinDistance(distances, dir, depth + 1);
    }
    return [path, new Map([...distances.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))];
  }));
}

/**
 * The workspace dirs that read each outside path.
 * @param {{ outside: string[], named: Map<string, Set<string>>, files: Set<string>, read: (path: string) => string }} input
 * @returns {Map<string, string[]>} outside path -> sorted dirs (empty: none; Rust source lists `packages/wasm`)
 */
export function readersOf(input) {
  return new Map([...readerDistancesOf(input)].map(([path, distances]) => [path, [...distances.keys()]]));
}
