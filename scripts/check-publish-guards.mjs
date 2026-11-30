#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pre-merge publish guards (see scripts/lib/publish-guards.mjs for the why):
 *
 *   (a) a published package may not use a `catalog:` spec the workspace's
 *       pnpm-workspace.yaml does not define;
 *   (b) every public package must be listed in scripts/npm-trusted-publishers.json,
 *       i.e. have an npm trusted publisher configured for release.yml.
 *
 * Dependency-free on purpose: it runs in test.yml's `changes` job, before any
 * `pnpm install`, so a PR that would break the next release fails in seconds.
 *
 * Usage: node scripts/check-publish-guards.mjs [--root <dir>]
 * Exit 0 clean, 1 on a guard failure, 2 when the tree cannot be read.
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { findMissingTrustedPublishers, findUnresolvedCatalogSpecs, parseWorkspaceCatalogs } from './lib/publish-guards.mjs';

export const LIST_FILE = 'scripts/npm-trusted-publishers.json';
// Every pnpm-workspace.yaml package glob (`packages/*`, `apps/*`, `examples/*`):
// changesets publishes any non-private workspace package, wherever it sits.
export const PARENTS = ['packages', 'apps', 'examples'];

export function readManifests(root) {
  const manifests = [];
  for (const parent of PARENTS) {
    const dir = join(root, parent);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(dir, entry.name, 'package.json');
      if (!existsSync(path)) continue;
      manifests.push({ path: relative(root, path), json: JSON.parse(readFileSync(path, 'utf8')) });
    }
  }
  return manifests;
}

export function runGuards(root) {
  const manifests = readManifests(root);
  if (manifests.length === 0) throw new Error(`no package.json under ${PARENTS.join('/ or ')}/ in ${root}`);
  const workspace = join(root, 'pnpm-workspace.yaml');
  const catalogs = existsSync(workspace) ? parseWorkspaceCatalogs(readFileSync(workspace, 'utf8')) : new Map();
  const list = JSON.parse(readFileSync(join(root, LIST_FILE), 'utf8'));
  if (!Array.isArray(list.packages)) throw new Error(`${LIST_FILE} has no "packages" array`);
  const catalogProblems = findUnresolvedCatalogSpecs(manifests, catalogs);
  const { problems: trustProblems, stale } = findMissingTrustedPublishers(manifests, list.packages, LIST_FILE);
  return { manifests, catalogProblems, trustProblems, stale };
}

function main() {
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf('--root');
  const root = rootIdx >= 0 ? args[rootIdx + 1] : join(dirname(fileURLToPath(import.meta.url)), '..');
  let res;
  try {
    res = runGuards(root);
  } catch (error) {
    console.log(`::error title=publish guards::cannot read the tree: ${error.message}`);
    process.exit(2);
  }
  const { manifests, catalogProblems, trustProblems, stale } = res;
  for (const p of catalogProblems) console.log(`::error title=Unresolved catalog spec::${p}`);
  for (const p of trustProblems) console.log(`::error title=No npm trusted publisher::${p}`);
  for (const n of stale) console.log(`note: ${LIST_FILE} lists ${n}, which is no longer a public workspace package`);
  const publicCount = manifests.filter((m) => !m.json.private && m.json.name).length;
  if (catalogProblems.length + trustProblems.length > 0) {
    console.error(
      `\n❌ publish guards: ${catalogProblems.length} unresolved catalog spec(s), ` +
        `${trustProblems.length} public package(s) without a listed trusted publisher.`,
    );
    process.exit(1);
  }
  console.log(`✅ publish guards: ${publicCount} public package(s) — catalog specs resolve, trusted publishers listed.`);
}

if (isMainEntry(import.meta.url)) main();
