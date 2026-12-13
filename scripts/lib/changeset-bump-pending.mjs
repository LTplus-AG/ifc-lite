/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The bump levels `scripts/check-changeset-bump.mjs` compares: what each
 * pending changeset declares per package, each package's released version,
 * and the level AGENTS.md:68 requires for a shrink. `pendingBumps` takes the
 * changeset directory and the gate's `refuse`, so an unreadable directory
 * still stops the gate with its named refusal.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import parseChangeset from '@changesets/parse';
import { existsOrThrow } from './exists-or-throw.mjs';
import { listWorkspacePackages } from './list-workspace-packages.mjs';

/** AGENTS.md:68 admits exactly these three; `none` is a Changesets level too. */
export const RANK = { none: 0, patch: 1, minor: 2, major: 3 };

/**
 * Versions, via the shared workspace walk the other fail-closed gates use
 * (`scripts/lib/list-workspace-packages.mjs`). The gate passes `packages`
 * only: that is the whole population `scripts/api-surface.json` covers, so
 * scanning `apps` would build a map with nothing to look up in it.
 */
export function packageVersions(root, parents) {
  const { packages } = listWorkspacePackages(root, (m) => {
    throw new Error(m);
  }, parents);
  const versions = new Map();
  for (const { pkgJson } of packages) {
    if (pkgJson?.name) versions.set(pkgJson.name, pkgJson.version);
  }
  return versions;
}

/**
 * AGENTS.md:68, and only that. `>=1.0` reads the MAJOR of the version currently
 * in package.json — the last RELEASED version, since Changesets bumps at
 * release time — which is the version a consumer's range is pinned against and
 * therefore the one the rule is about.
 */
export function requiredBump(version) {
  const major = Number.parseInt(String(version).split('.')[0], 10);
  if (!Number.isFinite(major)) return null;
  return major >= 1 ? 'major' : 'minor';
}

/** name -> { max, declarations: [{ file, type }] } over every pending changeset. */
export function pendingBumps(changesetDir, refuse) {
  // TWO guards, because they catch different things and the first one alone is
  // INERT against the case that matters. existsOrThrow separates "absent" from
  // "unreadable" at STAT level, which catches ENOTDIR (a file where the
  // directory belongs) and EIO. It does NOT catch a locked directory: statSync
  // SUCCEEDS on a chmod-000 directory -- stat needs execute on the parent, not
  // read on the directory -- so EACCES arrives at readdirSync instead, and an
  // unguarded readdirSync there crashes with a stack trace rather than a named
  // reason. Verified by chmod 000 on `.changeset/`: with only the stat guard the
  // gate died in node:fs, never reaching its own refusal.
  //
  // SCOPE, narrowed to what this actually guarantees: these guards cover an
  // UNREADABLE .changeset/, not an ABSENT one. A directory that is simply not
  // there still returns an empty list and check-changeset-bump.mjs can still
  // exit 0 -- but only when nothing shrank, because the surface half runs
  // regardless of how many changesets are pending, and a shrink with zero
  // changesets is a FAILURE there (pinned by test). So the silent case is
  // "no directory AND no surface change", which is benign. Absence of the
  // directory itself is check-changesets.mjs's question, not
  // check-changeset-bump.mjs's.
  const dirRemedy =
    'Fix the permissions or the path and re-run. Do NOT work around this by ' +
    'deleting the directory: an ABSENT .changeset/ is a different state from an ' +
    'unreadable one, and this gate treats them differently on purpose.';
  if (
    !existsOrThrow(changesetDir, 'the changeset directory', (m) =>
      refuse('CHANGESET_DIR_UNREADABLE', m, dirRemedy),
    )
  ) {
    return { files: [], byPackage: new Map(), unreadable: [] };
  }
  let entries;
  try {
    entries = readdirSync(changesetDir);
  } catch (err) {
    refuse(
      'CHANGESET_DIR_UNREADABLE',
      `cannot list the changeset directory ${changesetDir}: ${err.code || err.message}. ` +
        'Refusing to report "no pending changesets" for a directory this gate could not read.',
      dirRemedy,
    );
    // Unreachable through the gate, whose refuse exits. A callback that
    // returns must not turn an unreadable directory into "no changesets".
    throw err;
  }
  const files = entries
    // The README exclusion is a REGEX rather than a string, and that is
    // load-bearing rather than style. check-ci-path-coverage.mjs derives a
    // gate's inputs LEXICALLY from path-shaped string literals anywhere in the
    // source, comments included. A quoted lowercase spelling of the README file
    // name was therefore derived as an input the gate supposedly reads. It does
    // not read that file, it EXCLUDES it, so the entry needed an exemption -- and
    // the exemption then behaved differently per platform. On a case-insensitive
    // macOS filesystem the lowercase spelling resolves to the real file and the
    // exemption is used; on Linux it resolves to nothing, the derived input
    // disappears, and the row becomes a STALE exemption, which that allowlist
    // treats as a failure. Local runs passed and CI failed on exactly that.
    // A regex is not a path literal, so nothing is derived and no row is needed.
    .filter((f) => f.endsWith('.md') && !/^readme\.md$/i.test(f))
    .sort();
  const byPackage = new Map();
  const unreadable = [];
  for (const file of files) {
    let releases;
    try {
      // Parsed with the library Changesets itself uses, for the reason
      // check-changesets.mjs records: a regex over the frontmatter silently
      // returns nothing for the unquoted `pkg: patch` spelling that Changesets
      // accepts, so the guard would pass the exact input it exists to catch.
      releases = parseChangeset(readFileSync(join(changesetDir, file), 'utf8')).releases;
    } catch (err) {
      unreadable.push({ file, error: err.message });
      continue;
    }
    for (const { name, type } of releases) {
      if (!byPackage.has(name)) byPackage.set(name, { max: 'none', declarations: [] });
      const slot = byPackage.get(name);
      slot.declarations.push({ file, type });
      if ((RANK[type] ?? 0) > (RANK[slot.max] ?? 0)) slot.max = type;
    }
  }
  return { files, byPackage, unreadable };
}
