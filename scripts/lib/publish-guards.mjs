/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pre-merge publish guards: two ways a release fails AFTER merge that a PR
 * can be refused for up front. Pure functions; scripts/check-publish-guards.mjs
 * is the CLI that feeds them the real tree.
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
 */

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

/** The `npm trust` command that configures `pkg`'s trusted publisher. */
export const trustCommand = (pkg) =>
  `npm trust github ${pkg} --file release.yml --repo LTplus-AG/ifc-lite --env release-publish --allow-publish`;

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
