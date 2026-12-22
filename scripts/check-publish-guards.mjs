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
 *       i.e. have an npm trusted publisher configured for release.yml;
 *   (c) every newly introduced/un-privatized public package (or newly added
 *       trusted-publisher entry) must already exist on npm, because npm OIDC
 *       Trusted Publishing rejects a package's first publish with HTTP 404;
 *   (d) every public package must have exactly `publishConfig: { access: 'public' }`,
 *       which the stable release requires of each packed archive, and name this
 *       repository, which npm requires for a publish with provenance.
 *
 * Dependency-free on purpose: it runs in test.yml's `changes` job, before any
 * `pnpm install`, so a PR that would break the next release fails in seconds.
 *
 * Usage:
 *   node scripts/check-publish-guards.mjs [--root <dir>] [--base <git-ref>] [--check-registry] [--offline]
 *
 * Exit 0 clean, 1 on a guard failure, 2 when arguments or the tree cannot be read.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';
import {
  checkRegistryPackages,
  collectAllRegistryPackages,
  computeNewlyIntroducedPublicPackages,
  findBadPublishConfigs,
  findMissingTrustedPublishers,
  findUnresolvedCatalogSpecs,
  parseWorkspaceCatalogs,
} from './lib/publish-guards.mjs';

export const LIST_FILE = 'scripts/npm-trusted-publishers.json';
// Every pnpm-workspace.yaml package glob (`packages/*`, `apps/*`, `examples/*`):
// changesets publishes any non-private workspace package, wherever it sits.
export const PARENTS = ['packages', 'apps', 'examples'];
const MANIFEST_PATH_RE = new RegExp(`^(?:${PARENTS.join('|')})\\/[^/]+\\/package\\.json$`);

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
  const configProblems = findBadPublishConfigs(manifests);
  return { manifests, listed: list.packages, catalogProblems, trustProblems, configProblems, stale };
}

export function parseArgs(argv, defaultRoot = join(dirname(fileURLToPath(import.meta.url)), '..')) {
  const options = { root: defaultRoot, base: null, checkRegistry: false, offline: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check-registry') {
      options.checkRegistry = true;
    } else if (arg === '--offline') {
      options.offline = true;
    } else if (arg === '--root' || arg === '--base') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
      if (arg === '--root') options.root = value;
      else options.base = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

/** Verify a git revision resolves to a commit, returning its SHA or null. */
export function resolveGitRef(root, ref) {
  try {
    const out = execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

/**
 * Determine a base git ref automatically when running inside CI `pull_request`
 * (without explicit `--base` or `--check-registry`). Returns `null` when not
 * in a PR context or when no base parent commit is readable locally.
 */
export function resolveAutoBaseRef(root, env = process.env) {
  const eventName = env.GITHUB_EVENT_NAME || env.EVENT || '';
  const isPullRequest =
    eventName === 'pull_request' ||
    eventName === 'pull_request_target' ||
    (!eventName && Boolean(env.GITHUB_BASE_REF));
  if (!isPullRequest) return null;

  // GitHub Actions checks out `refs/pull/<n>/merge` with fetch-depth: 2, so
  // HEAD is a merge commit whose first parent HEAD^1 is the base branch tip.
  if (resolveGitRef(root, 'HEAD^2') && resolveGitRef(root, 'HEAD^1')) {
    return 'HEAD^1';
  }
  if (env.GITHUB_BASE_REF) {
    const candidates = [`origin/${env.GITHUB_BASE_REF}`, env.GITHUB_BASE_REF];
    for (const candidate of candidates) {
      if (resolveGitRef(root, candidate)) return candidate;
    }
  }
  if (resolveGitRef(root, 'HEAD^1')) return 'HEAD^1';
  return null;
}

function readGitBlobs(root, ref, paths) {
  const blobs = new Map();
  if (paths.length === 0) return blobs;
  const input = `${paths.map((p) => `${ref}:${p}`).join('\n')}\n`;
  const out = execFileSync('git', ['cat-file', '--batch'], {
    cwd: root,
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let offset = 0;
  for (const path of paths) {
    const nl = out.indexOf(0x0a, offset);
    if (nl < 0) break;
    const header = out.subarray(offset, nl).toString('utf8');
    offset = nl + 1;
    if (header.endsWith(' missing')) continue;
    const parts = header.split(' ');
    const size = Number(parts[2]);
    if (!Number.isFinite(size) || size < 0) {
      throw new Error(`unexpected git cat-file header for ${ref}:${path}: ${header}`);
    }
    blobs.set(path, out.subarray(offset, offset + size).toString('utf8'));
    offset += size + 1;
  }
  return blobs;
}

/**
 * Read workspace package manifests and `scripts/npm-trusted-publishers.json`
 * directly from a git commit ref without modifying the working tree.
 */
export function readBaseStateAtGitRef(root, ref) {
  const sha = resolveGitRef(root, ref);
  if (!sha) throw new Error(`cannot resolve git base ref "${ref}"`);
  const listedPaths = execFileSync('git', ['ls-tree', '-r', '--name-only', sha, '--', ...PARENTS], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .split(/\r?\n/)
    .filter((p) => MANIFEST_PATH_RE.test(p));
  const blobs = readGitBlobs(root, sha, [...listedPaths, LIST_FILE]);
  const manifests = [];
  for (const path of listedPaths) {
    const text = blobs.get(path);
    if (text === undefined) continue;
    manifests.push({ path, json: JSON.parse(text) });
  }
  let listed = [];
  const listText = blobs.get(LIST_FILE);
  if (listText !== undefined) {
    const parsed = JSON.parse(listText);
    if (Array.isArray(parsed.packages)) listed = parsed.packages;
  }
  return { sha, manifests, listed };
}

export async function runPublishGuards({
  root,
  base = null,
  checkRegistry = false,
  offline = false,
  env = process.env,
  fetchFn,
  registryUrl,
  retries,
  baseDelayMs,
  timeoutMs,
  sleepFn,
  concurrency,
} = {}) {
  const local = runGuards(root);
  let registryMode = 'skipped';
  let baseRef = base;
  let candidates = [];
  let registryMissing = [];
  let registryWarnings = [];
  let registryChecked = 0;

  if (offline) {
    registryMode = 'offline';
  } else if (base) {
    const baseState = readBaseStateAtGitRef(root, base);
    candidates = computeNewlyIntroducedPublicPackages(local.manifests, baseState.manifests, local.listed, baseState.listed);
    registryMode = 'diff';
  } else if (checkRegistry) {
    candidates = collectAllRegistryPackages(local.manifests, local.listed);
    registryMode = 'full';
  } else {
    const autoBase = resolveAutoBaseRef(root, env);
    if (autoBase) {
      try {
        const baseState = readBaseStateAtGitRef(root, autoBase);
        baseRef = autoBase;
        candidates = computeNewlyIntroducedPublicPackages(local.manifests, baseState.manifests, local.listed, baseState.listed);
        registryMode = 'diff-auto';
      } catch (error) {
        registryMode = 'skipped-base-error';
        registryWarnings.push(
          `Automatic npm registry check skipped: failed to read base state at ${autoBase} (${error?.message ?? String(error)}).`,
        );
      }
    } else {
      registryMode = 'skipped-no-base';
    }
  }

  if (candidates.length > 0) {
    const resolvedRegistryUrl = registryUrl || env.NPM_REGISTRY_URL || undefined;
    const res = await checkRegistryPackages(candidates, {
      fetchFn,
      registryUrl: resolvedRegistryUrl,
      retries,
      baseDelayMs,
      timeoutMs,
      sleepFn,
      concurrency,
    });
    registryMissing = res.missing;
    registryWarnings.push(...res.warnings);
    registryChecked = res.checked;
  }

  return {
    ...local,
    registryMode,
    baseRef,
    candidates,
    registryChecked,
    registryMissing,
    registryWarnings,
  };
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.log(`::error title=publish guards::${error.message}`);
    process.exit(2);
  }
  let res;
  try {
    res = await runPublishGuards(options);
  } catch (error) {
    console.log(`::error title=publish guards::cannot read the tree: ${error.message}`);
    process.exit(2);
  }
  const { manifests, catalogProblems, trustProblems, configProblems, stale, registryMode, baseRef, registryChecked, registryMissing, registryWarnings } = res;
  for (const p of catalogProblems) console.log(`::error title=Unresolved catalog spec::${p}`);
  for (const p of trustProblems) console.log(`::error title=No npm trusted publisher::${p}`);
  for (const p of configProblems) console.log(`::error title=Bad publish metadata::${p}`);
  for (const p of registryMissing) console.log(`::error title=Unbootstrapped npm package::${p}`);
  for (const w of registryWarnings) console.log(`::warning title=npm registry check skipped::${w}`);
  for (const n of stale) console.log(`note: ${LIST_FILE} lists ${n}, which is no longer a public workspace package`);
  const publicCount = manifests.filter((m) => !m.json.private && m.json.name).length;
  if (catalogProblems.length + trustProblems.length + configProblems.length + registryMissing.length > 0) {
    console.error(
      `\n❌ publish guards: ${catalogProblems.length} unresolved catalog spec(s), ` +
        `${trustProblems.length} public package(s) without a listed trusted publisher, ` +
        `${configProblems.length} publishConfig or repository problem(s), ` +
        `${registryMissing.length} unbootstrapped npm package(s).`,
    );
    process.exit(1);
  }
  const registryNote =
    registryMode === 'full'
      ? `, ${registryChecked} package(s) checked on npm`
      : registryMode === 'diff' || registryMode === 'diff-auto'
        ? `, ${registryChecked} newly introduced package(s) checked on npm (vs ${baseRef})`
        : registryMode === 'skipped-base-error'
          ? ', automatic npm registry check skipped (base read error)'
          : '';
  console.log(`✅ publish guards: ${publicCount} public package(s) — catalog specs resolve, trusted publishers listed, publishConfig and repository set${registryNote}.`);
}

if (isMainEntry(import.meta.url)) await main();
