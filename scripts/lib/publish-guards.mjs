/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pre-merge publish guards: ways a release fails AFTER merge that a PR can be
 * refused for up front. Pure functions; scripts/check-publish-guards.mjs is
 * the CLI that feeds them the real tree.
 *
 * (a) CATALOG SPECS. pnpm rewrites `catalog:` / `catalog:<name>` ranges from
 *     pnpm-workspace.yaml when it packs a package. A published package naming
 *     a catalog (or a catalog entry) the workspace does not define cannot be
 *     packed, so `changeset publish` fails on it. Real case: packages/mcp
 *     `"esbuild": "catalog:"` with no `catalog:` in pnpm-workspace.yaml (#12004).
 *
 * (b) NPM TRUSTED PUBLISHERS. Releases publish over OIDC trusted publishing,
 *     which needs a trusted publisher configured per package on npmjs.com.
 *     Without one npm answers E404 on PUT: on 2026-11-29 that failed
 *     @ifc-lite/a2ui, source-bimcollab and validate, and the rest of the npm
 *     half never ran (Release run 46256234582). scripts/npm-trusted-publishers.json
 *     lists the packages that have one; a public package missing from it fails.
 *
 * (c) LIVE NPM BOOTSTRAP EXISTENCE (#14090). npm OIDC Trusted Publishing
 *     rejects the very first publish of a brand-new package with HTTP 404 on
 *     PUT even if the package was added to scripts/npm-trusted-publishers.json.
 *     Newly introduced or un-privatized public packages (and newly added
 *     trusted-publisher entries) are checked against registry.npmjs.org so an
 *     unbootstrapped package fails pre-merge instead of freezing the release.
 *
 * (d) PUBLISH CONFIG (#13830). The stable release packs every package and
 *     verifyManifest (scripts/release-param-runtime.mjs) refuses an archive
 *     whose `publishConfig` is not exactly `{ "access": "public" }`. npm itself
 *     refuses a publish with provenance whose `repository` is not the one the
 *     provenance names. Either one, missing in one package, stops the release
 *     after merge.
 */

import { isDeepStrictEqual } from 'node:util';

/** The dependency fields pnpm rewrites `catalog:` in when it packs. */
export const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

const unquote = (s) => {
  const t = s.trim();
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) return t.slice(1, -1);
  return t;
};

/**
 * The catalogs pnpm-workspace.yaml defines, as `Map<catalogName, Set<depName>>`.
 * The top-level `catalog:` block is the catalog named `default`, as is
 * `catalogs.default`.
 *
 * A deliberately small reader for the two block-style shapes pnpm documents,
 * so this guard needs no `pnpm install` and runs in the first CI job. Anything
 * it does not understand under those keys (flow-style maps other than `{}`,
 * anchors) is thrown, not guessed: a guard that misreads the catalog would
 * pass the exact spec it exists to refuse.
 */
export function parseWorkspaceCatalogs(yamlText) {
  const catalogs = new Map();
  const add = (cat, dep) => {
    if (!catalogs.has(cat)) catalogs.set(cat, new Set());
    if (dep !== null) catalogs.get(cat).add(dep);
  };
  let top = null; // 'catalog' | 'catalogs' | other
  let currentCatalog = null;
  let catalogIndent = null;
  const lines = String(yamlText).split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.replace(/\s+#.*$/, '');
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    if (indent === 0) {
      const m = /^([^:]+):\s*(.*)$/.exec(body);
      top = m ? unquote(m[1]) : null;
      currentCatalog = null;
      catalogIndent = null;
      if (top === 'catalog' || top === 'catalogs') {
        const rest = m[2].trim();
        if (rest === '{}') {
          if (top === 'catalog') add('default', null);
        } else if (rest !== '') {
          throw new Error(`pnpm-workspace.yaml: unsupported inline \`${top}:\` value ${JSON.stringify(rest)}; use block style`);
        } else if (top === 'catalog') {
          add('default', null);
        }
      }
      continue;
    }
    if (top === 'catalog') {
      const m = /^([^:]+):\s*(.+)$/.exec(body);
      if (!m) throw new Error(`pnpm-workspace.yaml: cannot read catalog entry ${JSON.stringify(body)}`);
      add('default', unquote(m[1]));
    } else if (top === 'catalogs') {
      if (catalogIndent === null || indent <= catalogIndent) {
        const m = /^([^:]+):\s*(.*)$/.exec(body);
        if (!m) throw new Error(`pnpm-workspace.yaml: cannot read catalog name ${JSON.stringify(body)}`);
        catalogIndent = indent;
        currentCatalog = unquote(m[1]);
        const rest = m[2].trim();
        if (rest !== '' && rest !== '{}') {
          throw new Error(`pnpm-workspace.yaml: unsupported inline catalog ${currentCatalog}: ${JSON.stringify(rest)}; use block style`);
        }
        add(currentCatalog, null);
      } else {
        const m = /^([^:]+):\s*(.+)$/.exec(body);
        if (!m) throw new Error(`pnpm-workspace.yaml: cannot read catalog entry ${JSON.stringify(body)}`);
        add(currentCatalog, unquote(m[1]));
      }
    }
  }
  return catalogs;
}

/**
 * Guard (a). `manifests` is `[{ path, json }]` for every workspace package.
 * Returns one message per `catalog:` spec in a published (non-private) package
 * that the workspace cannot resolve.
 */
export function findUnresolvedCatalogSpecs(manifests, catalogs) {
  const problems = [];
  for (const { path, json } of manifests) {
    if (!json || json.private) continue;
    for (const field of DEP_FIELDS) {
      for (const [dep, spec] of Object.entries(json[field] ?? {})) {
        if (typeof spec !== 'string' || !spec.startsWith('catalog:')) continue;
        const name = spec.slice('catalog:'.length).trim() || 'default';
        const catalog = catalogs.get(name);
        const where = `${path} ${field}.${dep} = "${spec}"`;
        if (!catalog) {
          problems.push(
            `${where}: pnpm-workspace.yaml defines no ${name === 'default' ? 'default catalog (`catalog:`)' : `catalog \`${name}\` (under \`catalogs:\`)`}, ` +
              'so pnpm cannot pack this package and its publish fails. Pin a concrete range, or add the catalog entry.',
          );
        } else if (!catalog.has(dep)) {
          problems.push(
            `${where}: the ${name === 'default' ? 'default catalog' : `catalog \`${name}\``} in pnpm-workspace.yaml has no entry for ${dep}, ` +
              'so pnpm cannot pack this package and its publish fails. Pin a concrete range, or add the catalog entry.',
          );
        }
      }
    }
  }
  return problems;
}

export const NPM_REGISTRY_URL = 'https://registry.npmjs.org';
export const TRUST_PUBLISHER_WORKFLOW = 'release.yml';
export const TRUST_PUBLISHER_REPO = 'LTplus-AG/ifc-lite';
export const TRUST_PUBLISHER_ENV = 'release-publish';

/** Exact `npm` argv array that configures `pkg`'s GitHub OIDC trusted publisher. */
export const trustArgs = (pkg) => [
  'trust',
  'github',
  pkg,
  '--file',
  TRUST_PUBLISHER_WORKFLOW,
  '--repo',
  TRUST_PUBLISHER_REPO,
  '--env',
  TRUST_PUBLISHER_ENV,
  '--allow-publish',
];

/** The `npm trust` command that configures `pkg`'s trusted publisher. */
export const trustCommand = (pkg) => `npm ${trustArgs(pkg).join(' ')}`;

/** Maintainer command that bootstraps a missing npm package and its trusted publisher. */
export const bootstrapCommand = (pkg) => `node scripts/bootstrap-npm-package.mjs ${pkg} --execute`;

/** Encode a scoped or unscoped package name for a registry.npmjs.org path segment. */
export const encodeNpmPackageName = (pkg) => encodeURIComponent(pkg);

/**
 * Guard (b). Returns `{ problems, stale }`: a problem per public package with
 * no listed trusted publisher; `stale` lists entries naming no public package
 * any more (a note, not a failure, so retiring a package needs no edit here).
 */
export function findMissingTrustedPublishers(manifests, listed, listFile = 'scripts/npm-trusted-publishers.json') {
  const have = new Set(listed);
  const publicNames = new Set();
  const problems = [];
  for (const { path, json } of manifests) {
    if (!json || json.private || !json.name) continue;
    publicNames.add(json.name);
    if (have.has(json.name)) continue;
    problems.push(
      `${path}: ${json.name} is a public package with no npm trusted publisher listed in ${listFile}. ` +
        'Releases publish over OIDC, and without a trusted publisher npm rejects the PUT with E404 and the release fails. ' +
        `A maintainer with npm 2FA must run \`${trustCommand(json.name)}\`, then add "${json.name}" to ${listFile}.`,
    );
  }
  const stale = listed.filter((n) => !publicNames.has(n));
  return { problems, stale };
}

const REPOSITORY = 'https://github.com/LTplus-AG/ifc-lite';

/** Guard (d). A problem per public package whose `publishConfig` or `repository` would stop the stable release. */
export function findBadPublishConfigs(manifests) {
  const problems = [];
  for (const { path, json } of manifests) {
    if (!json || json.private || !json.name) continue;
    if (!isDeepStrictEqual(json.publishConfig, { access: 'public' })) {
      problems.push(
        `${path}: ${json.name} needs "publishConfig": { "access": "public" } and nothing else in it, ` +
          `but has ${JSON.stringify(json.publishConfig) ?? 'none'}. The stable release refuses the packed archive otherwise.`,
      );
    }
    const { url, directory } = json.repository ?? {};
    const ownDirectory = path.replaceAll('\\', '/').replace(/\/package\.json$/, '');
    if (url?.replace(/\.git$/, '') !== REPOSITORY || (directory !== undefined && directory !== ownDirectory)) {
      problems.push(
        `${path}: ${json.name} needs "repository": { "type": "git", "url": "${REPOSITORY}.git", "directory": "${ownDirectory}" }, ` +
          `but has ${JSON.stringify(json.repository) ?? 'none'}. npm refuses a publish with provenance otherwise.`,
      );
    }
  }
  return problems;
}

/**
 * Compute public workspace packages (`!private`) or `npm-trusted-publishers.json`
 * entries that were newly added or un-privatized relative to a base ref.
 * Already-grandfathered packages that were public (and already listed) on base
 * are excluded so diff-scoped PR checks do not block unrelated PRs.
 */
export function computeNewlyIntroducedPublicPackages(currentManifests, baseManifests, currentListed = [], baseListed = []) {
  const basePublic = new Set();
  for (const { json } of baseManifests) {
    if (json && !json.private && json.name) basePublic.add(json.name);
  }
  const baseListedSet = new Set(baseListed);
  const introduced = new Set();
  for (const { json } of currentManifests) {
    if (!json || json.private || !json.name) continue;
    if (!basePublic.has(json.name)) introduced.add(json.name);
  }
  for (const pkg of currentListed) {
    if (pkg && !baseListedSet.has(pkg)) introduced.add(pkg);
  }
  return [...introduced].sort();
}

/**
 * Collect every public workspace package and every entry listed in
 * `scripts/npm-trusted-publishers.json` for a full-workspace registry audit.
 */
export function collectAllRegistryPackages(manifests, listed = []) {
  const all = new Set();
  for (const { json } of manifests) {
    if (json && !json.private && json.name) all.add(json.name);
  }
  for (const pkg of listed) {
    if (pkg) all.add(pkg);
  }
  return [...all].sort();
}

/** HTTP status codes worth retrying against the npm registry. */
export const isTransientHttpStatus = (status) => status === 408 || status === 429 || (status >= 500 && status <= 599);

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function releaseResponseBody(response, signal) {
  const body = response?.body;
  if (!body || typeof body.cancel !== 'function' || body.locked) return;
  const noop = () => {};
  if (signal?.aborted) {
    await Promise.race([Promise.resolve(body.cancel()).then(noop, noop), Promise.resolve()]);
    return;
  }
  await new Promise((resolve) => {
    const cleanup = () => {
      signal?.removeEventListener('abort', finish);
    };
    const finish = () => {
      cleanup();
      resolve();
    };
    signal?.addEventListener('abort', finish, { once: true });
    Promise.resolve(body.cancel()).then(finish, finish);
  });
}

/**
 * Query the npm registry for whether `pkg` exists.
 *
 * - 2xx -> `{ pkg, status: 'exists', httpStatus }`
 * - 404 -> `{ pkg, status: 'missing', httpStatus: 404 }` (confirmed; no retry)
 * - 408 / 429 / 5xx / timeout / network error -> retried up to `retries` times
 *   with exponential backoff, then `{ pkg, status: 'error', httpStatus?, error }`.
 * - Unexpected non-404 4xx -> `{ pkg, status: 'error', httpStatus, error }`
 *   without failing as confirmed 404.
 */
export async function checkNpmPackageExists(
  pkg,
  {
    fetchFn = globalThis.fetch,
    registryUrl = NPM_REGISTRY_URL,
    retries = 2,
    baseDelayMs = 500,
    timeoutMs = 10000,
    sleepFn = defaultSleep,
  } = {},
) {
  if (typeof fetchFn !== 'function') {
    return { pkg, status: 'error', error: 'fetch is unavailable in this runtime' };
  }
  const url = `${registryUrl.replace(/\/+$/, '')}/${encodeNpmPackageName(pkg)}`;
  let lastResult = { pkg, status: 'error', error: 'unknown registry error' };
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs) : null;
    try {
      const response = await fetchFn(url, {
        method: 'GET',
        headers: { accept: 'application/vnd.npm.install-v1+json' },
        signal: controller.signal,
      });
      await releaseResponseBody(response, controller.signal);
      if (response.ok) return { pkg, status: 'exists', httpStatus: response.status };
      if (response.status === 404) return { pkg, status: 'missing', httpStatus: 404 };
      lastResult = {
        pkg,
        status: 'error',
        httpStatus: response.status,
        error: `HTTP ${response.status} from ${url}`,
      };
      if (!isTransientHttpStatus(response.status)) return lastResult;
    } catch (error) {
      const message = error?.name === 'AbortError' || controller.signal.aborted
        ? `request timed out after ${timeoutMs}ms for ${url}`
        : (error?.message ?? String(error));
      lastResult = { pkg, status: 'error', error: message };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    if (attempt < retries && baseDelayMs > 0) {
      await sleepFn(baseDelayMs * (2 ** attempt));
    }
  }
  return lastResult;
}

/**
 * Guard (c). Check a list of package names against npm with bounded
 * concurrency. Confirmed HTTP 404s populate `missing` (hard failure);
 * transient/network errors populate `warnings` (warn-only so npm outages do
 * not break unrelated PRs).
 */
export async function checkRegistryPackages(packages, options = {}) {
  const { concurrency = 8, ...checkOptions } = options;
  const unique = [...new Set(packages)].sort();
  if (unique.length === 0) return { checked: 0, results: [], missing: [], warnings: [] };
  const results = new Array(unique.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, unique.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < unique.length) {
        const index = cursor++;
        results[index] = await checkNpmPackageExists(unique[index], checkOptions);
      }
    }),
  );
  const missing = [];
  const warnings = [];
  for (const result of results) {
    if (result.status === 'missing') {
      missing.push(
        `${result.pkg} does not exist on npm (HTTP 404). ` +
          'npm OIDC Trusted Publishing rejects the first publish of an unbootstrapped package. ' +
          `A maintainer with npm 2FA must run \`${bootstrapCommand(result.pkg)}\` before merging.`,
      );
    } else if (result.status === 'error') {
      warnings.push(
        `Could not verify ${result.pkg} on npm (${result.error}); ` +
          'continuing with warning so transient registry outages do not block unrelated PRs.',
      );
    }
  }
  return { checked: unique.length, results, missing, warnings };
}
