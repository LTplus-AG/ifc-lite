/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the nightly holds back while create-ifc-lite 1.16.2 is npm `latest`,
 * and the one package let through anyway. release-nightly.mjs's `prune`,
 * `vet` and `verify` modes use it.
 *
 * create-ifc-lite <= 1.16.2 pins SCAFFOLD_PINNED into new projects by taking
 * the newest entry of npm's `versions` list, prereleases included, so a
 * nightly of one of them would reach stable users. Holding their changeset
 * entries back keeps them unversioned, but main's source of a held package
 * is then ahead of its published version, and a nightly built against that
 * source while declaring the published version can break at load (the sdk
 * imports a parser export only a held changeset adds). So every package
 * that depends, at any depth, on a held package that lost an entry is
 * dropped too, unless NIGHTLY_ALLOW lists it and its smoke test passes
 * against the published versions before publishing.
 *
 * REMOVE this module, the `prune` and `verify` modes and their workflow
 * steps once a create-ifc-lite newer than 1.16.2 (which skips prereleases)
 * is `latest`.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { readManifests } from '../check-publish-guards.mjs';

export const SCAFFOLD_PINNED = ['@ifc-lite/data', '@ifc-lite/geometry', '@ifc-lite/parser', '@ifc-lite/renderer', '@ifc-lite/server-bin', '@ifc-lite/server-client'];

/**
 * Packages that ship a nightly although they depend on held packages: name
 * to its smoke script, run in a clean install of the packed tarball where
 * every dependency resolves to its published version (see `verifyAllowed`).
 * What they depend on is held too, so they pin those published versions.
 */
export const NIGHTLY_ALLOW = new Map([['@ifc-lite/lca', 'scripts/nightly-smoke/lca.mjs']]);

/** `roots` and everything they reach through `depsOf`. */
export function closure(roots, depsOf) {
  const seen = new Set();
  for (const queue = [...roots]; queue.length > 0; ) {
    const name = queue.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    queue.push(...depsOf(name));
  }
  return seen;
}

/**
 * Packages whose changeset entries are held back: SCAFFOLD_PINNED, what a
 * publishable allowlisted package depends on, and all of their dependencies.
 * Any bump cascades to dependents (`updateInternalDependencies`), so no
 * entry for any of these may reach `changeset version`.
 * @param {(name: string) => string[]} depsOf
 * @param {(name: string) => boolean} [isPrivate] a private allowlisted package never ships, so holds nothing
 */
export const heldBack = (depsOf, isPrivate = () => false) =>
  closure([...SCAFFOLD_PINNED, ...[...NIGHTLY_ALLOW.keys()].filter((n) => !isPrivate(n)).flatMap(depsOf)], depsOf);

/** Each workspace manifest (with its `dir`), and each package's workspace dependencies. */
export function nightlyManifests(cwd) {
  const manifests = new Map(readManifests(cwd).map((m) => [m.json.name, { ...m.json, dir: join(cwd, dirname(m.path)) }]));
  const workspaceDeps = (name) => ['dependencies', 'peerDependencies', 'optionalDependencies']
    .flatMap((field) => Object.entries(manifests.get(name)?.[field] ?? {}))
    .filter(([dependency]) => manifests.has(dependency));
  const depsOf = (name) => workspaceDeps(name).map(([dependency]) => dependency);
  // Keep the full graph for hold and stale checks. For an allowlisted tarball,
  // an exact pin to a different registry version does not need the workspace
  // release. The later clean-install smoke still has to resolve that pin.
  const planDepsOf = (name) => workspaceDeps(name)
    .filter(([dependency, specifier]) => !NIGHTLY_ALLOW.has(name)
      || !/^\d+\.\d+\.\d+$/.test(specifier)
      || specifier === manifests.get(dependency).version)
    .map(([dependency]) => dependency);
  return { manifests, depsOf, planDepsOf };
}

/**
 * Strip the held entries from parsed changesets. `edits` says, per touched
 * file, its new text or null to delete it (nothing left); `stale` is every
 * held package that lost an entry, whose main source is ahead of npm.
 * @param {{file: string, releases: {name: string, type: string}[], summary: string}[]} changesets
 * @param {Set<string>} held
 */
export function pruneChangesets(changesets, held) {
  const stale = new Set();
  const edits = [];
  let kept = 0;
  for (const { file, releases, summary } of changesets) {
    const hits = releases.filter((r) => held.has(r.name));
    const rest = releases.filter((r) => !held.has(r.name));
    if (rest.length > 0) kept++;
    if (hits.length === 0) continue;
    for (const r of hits) stale.add(r.name);
    const content = rest.length > 0 ? `---\n${rest.map((r) => `${JSON.stringify(r.name)}: ${r.type}`).join('\n')}\n---\n\n${summary}\n` : null;
    edits.push({ file, held: hits.map((r) => r.name), content });
  }
  return { kept, edits, stale: [...stale].sort() };
}

/**
 * Why `name` cannot ship as a nightly because it was built against main's
 * source of a stale held package, or null. Allowlisted packages pass here;
 * `verifyAllowed` decides for them.
 */
export function staleReason(name, depsOf, stale) {
  if (NIGHTLY_ALLOW.has(name)) return null;
  const hit = [...closure(depsOf(name), depsOf)].find((d) => stale.has(d));
  return hit ? `built against main's ${hit}, whose held-back changes are not on npm` : null;
}

/**
 * For each allowlisted package: pack it from its built directory, install
 * the tarball in a clean directory outside the repo (so every dependency
 * comes from npm, at its published version), and run its smoke script
 * there. Returns the packages that failed, with the first line of why.
 * @param {{ names: string[], dirOf: (name: string) => string, root: string, workDir: string,
 *   exec?: (cmd: string, args: string[], opts: {cwd: string}) => unknown }} input
 */
export function verifyAllowed({ names, dirOf, root, workDir, exec = execQuiet }) {
  const failed = new Map();
  for (const name of names) {
    const dir = join(workDir, name.replace(/[@/]/g, '_'));
    try {
      mkdirSync(dir, { recursive: true });
      exec('pnpm', ['pack', '--out', join(dir, 'package.tgz')], { cwd: dirOf(name) });
      writeFileSync(join(dir, 'package.json'), '{ "private": true, "type": "module" }\n');
      exec('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', './package.tgz'], { cwd: dir });
      copyFileSync(join(root, NIGHTLY_ALLOW.get(name)), join(dir, 'smoke.mjs'));
      exec('node', ['smoke.mjs'], { cwd: dir });
    } catch (error) {
      // pnpm prints its errors to stdout, node to stderr: the first error line of either.
      const lines = `${error?.stderr ?? ''}\n${error?.stdout ?? ''}`.split('\n').map((l) => l.trim());
      failed.set(name, lines.find((l) => /^\w*Error:|ERR_/.test(l)) ?? lines.find((l) => /error/i.test(l)) ?? String(error?.message ?? error).split('\n')[0]);
    }
  }
  return failed;
}

const execQuiet = (cmd, args, { cwd }) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 600_000 });
