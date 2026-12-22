#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `CRATES` list in `lib/crates-io.mjs` must be a valid publish order.
 *
 * Why this test exists rather than a comment: the Release workflow **only runs
 * on main**, and only on an actual publish. So a dependency edge added in any
 * PR sat latent until the next release, where it failed after npm had already
 * published — leaving crates.io behind npm with no failing signal anywhere
 * beforehand. That is the whole point: nothing on a PR read this ordering.
 *
 * The live instance: #2574 added `ifc-lite-clash.workspace = true` to
 * `rust/geometry`'s dev-dependencies. A workspace dep resolves to
 * `{ version = "x.y.z", path = ... }`, so it carries a VERSION, and
 * `cargo publish` resolves versioned dev-dependencies against crates.io even
 * though they add nothing to a shipping build. `geometry` was published before
 * `clash`, so it failed with:
 *
 *   error: failed to prepare local package for uploading
 *     failed to select a version for the requirement `ifc-lite-clash = "^4.7.0"`
 *
 * The distinction that matters, and the reason a blanket "no dev-deps" rule
 * would be wrong: `rust/core` has `ifc-lite-geometry = { path = "../geometry" }`
 * — path-only, no version. Cargo STRIPS that at publish time, so it imposes no
 * ordering constraint at all and core publishes cleanly despite the same shape
 * of cycle. Only a VERSIONED dependency (normal or dev) constrains the order.
 *
 * Run: node --test scripts/release-crates-order.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CRATE_FLOOR as semverFloor } from './check-rust-semver.mjs';
import { CRATE_FLOOR as apiSurfaceFloor } from './check-rust-api-surface.mjs';
import { CRATES } from './lib/crates-io.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Every `ifc-lite-*` dependency of `crateDir` that carries a VERSION, from
 * `[dependencies]`, `[dev-dependencies]` and `[build-dependencies]` alike.
 *
 * Cargo.toml is read as text. check-source-text-assertions counts a .toml
 * predicate only in a file that also names a source file (its SOURCE_LITERAL
 * has no .toml), so this stopped counting once CRATES was imported; see the
 * note in scripts/source-text-assertion-allowlist.txt.
 *
 * `foo.workspace = true` counts: it inherits the root's
 * `{ version = "...", path = "..." }`, version included. A bare
 * `{ path = "..." }` does not count — cargo strips it when packaging.
 */
function versionedIfcDeps(crateDir) {
  const manifest = join(ROOT, 'rust', crateDir, 'Cargo.toml');
  if (!existsSync(manifest)) return [];
  const out = new Set();
  let inDeps = false;
  for (const raw of readFileSync(manifest, 'utf8').split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inDeps = /^\[(dev-|build-)?dependencies\]$/.test(line);
      continue;
    }
    if (!inDeps || line.startsWith('#') || !line.startsWith('ifc-lite-')) continue;
    const name = line.match(/^(ifc-lite-[a-z0-9-]+)/)?.[1];
    if (!name) continue;
    // Inherits the workspace entry, which carries a version. BOTH spellings
    // must be recognised, and the repo uses both: `rust/geometry` writes the
    // dotted `ifc-lite-clash.workspace = true`, while `rust/export` writes the
    // inline-table `ifc-lite-core = { workspace = true }`. Matching only the
    // dotted form left every one of export's three versioned dependencies
    // invisible here, so this gate would have passed an order that publishes
    // export before core, geometry and processing -- exactly the failure it
    // exists to prevent.
    if (/(^|[.{,\s])workspace\s*=\s*true/.test(line)) out.add(name);
    // Or states one inline.
    else if (/version\s*=/.test(line)) out.add(name);
    // Otherwise path-only: stripped at publish time, no ordering constraint.
  }
  return [...out];
}

/** crate name (`ifc-lite-core`) -> directory under rust/ (`core`). */
function crateDirs() {
  const map = new Map();
  for (const dir of readdirSync(join(ROOT, 'rust'))) {
    const manifest = join(ROOT, 'rust', dir, 'Cargo.toml');
    if (!existsSync(manifest)) continue;
    const name = readFileSync(manifest, 'utf8').match(/^name\s*=\s*"([^"]+)"/m)?.[1];
    if (name) map.set(name, dir);
  }
  return map;
}

test('every published crate comes after the crates it pins by version, and those are published too', () => {
  const dirs = crateDirs();
  const position = new Map(CRATES.map((name, i) => [name, i]));

  const violations = [];
  for (const [i, crate] of CRATES.entries()) {
    const dir = dirs.get(crate);
    assert.ok(dir, `${crate} is in CRATES but has no rust/*/Cargo.toml`);
    for (const dep of versionedIfcDeps(dir)) {
      if (!position.has(dep)) {
        // ifc-lite-landxml went unpublished this way and failed the release after #5078.
        violations.push(`  ${crate} (position ${i}) pins ${dep} by version, but ${dep} is not in CRATES`);
        continue;
      }
      if (position.get(dep) > i) {
        violations.push(
          `  ${crate} (position ${i}) pins ${dep} by version, but ${dep} is published later (position ${position.get(dep)})`
        );
      }
    }
  }

  assert.equal(
    violations.length,
    0,
    `\nrelease-crates.mjs would publish a crate before something it pins by version.\n` +
      `cargo publish resolves versioned dependencies — INCLUDING dev-dependencies —\n` +
      `against crates.io, so this fails the real publish on main, after npm has already\n` +
      `gone out. Add or reorder CRATES. For a dev-dependency only, dropping the version\n` +
      `also works (a bare { path = "..." } dev-dep is stripped at publish time, as\n` +
      `rust/core does); a normal or build dependency without a version cannot publish.\n\n` +
      violations.join('\n')
  );
});

test('ifc-lite-geometry-runtime is enrolled, after geometry, and published LAST', () => {
  const runtime = CRATES.indexOf('ifc-lite-geometry-runtime');
  assert.notEqual(runtime, -1, 'ifc-lite-geometry-runtime must be in CRATES (enrolled for OIDC releases, #7955)');
  assert.ok(
    runtime > CRATES.indexOf('ifc-lite-geometry'),
    'the runtime pins geometry by version, so it must be published after it'
  );
  // LAST on purpose: the release stops at the first failed `cargo publish`, and
  // the runtime's Trusted Publisher is maintainer-attested and unexercised. A
  // first-release OIDC refusal must strand only the runtime, not every crate
  // after it. Relax this to "after geometry" once one release has proven it.
  assert.equal(
    runtime,
    CRATES.length - 1,
    `ifc-lite-geometry-runtime must be the last entry of CRATES, found at ${runtime} of ${CRATES.length}`
  );
});

test('both crate-count floors match the enrolled list (eleven, including the IFCX adapter and city-model)', () => {
  assert.equal(CRATES.length, 11, `CRATES has ${CRATES.length} entries: ${CRATES.join(', ')}`);
  assert.equal(semverFloor, CRATES.length, 'check-rust-semver CRATE_FLOOR must equal the published crate count');
  assert.equal(apiSurfaceFloor, CRATES.length, 'check-rust-api-surface CRATE_FLOOR must equal the published crate count');
});

test('the ordering check can actually see a violation', () => {
  // Guards the guard: if `versionedIfcDeps` silently stopped parsing, the test
  // above would pass on any order at all and report nothing. This pins that the
  // real manifest of the real regression is still readable and still counted.
  const deps = versionedIfcDeps('geometry');
  assert.ok(
    deps.includes('ifc-lite-clash'),
    `rust/geometry should still show a versioned ifc-lite-clash dependency (the #2574 dev-dep). ` +
      `Got: ${JSON.stringify(deps)}. If that dep was intentionally removed or made path-only, ` +
      `this assertion should move to whichever crate now exercises the constraint — ` +
      `deleting it leaves the ordering test unable to fail.`
  );
});

test('every published crate shows the SPDX licence and packs a byte-identical LICENSE (no license-file)', () => {
  // `license` and `license-file` together make `cargo publish` warn. crates.io shows
  // the SPDX expression, and the MPL text travels as a LICENSE file in the crate dir.
  const dirs = crateDirs();
  const rootLicense = readFileSync(join(ROOT, 'LICENSE'));
  const workspace = readFileSync(join(ROOT, 'Cargo.toml'), 'utf8');
  assert.match(workspace, /^license = "MPL-2\.0"$/m, 'workspace must declare the SPDX licence');
  assert.doesNotMatch(workspace, /^license-file\b/m, 'workspace must not set license-file next to license');

  const problems = [];
  for (const crate of CRATES) {
    const dir = join(ROOT, 'rust', dirs.get(crate));
    const manifest = readFileSync(join(dir, 'Cargo.toml'), 'utf8');
    if (!/^license\.workspace = true$/m.test(manifest)) problems.push(`${crate}: must inherit license.workspace`);
    if (/^license-file\b/m.test(manifest)) problems.push(`${crate}: sets license-file (cargo publish warns)`);
    const copy = join(dir, 'LICENSE');
    if (!existsSync(copy)) problems.push(`${crate}: missing LICENSE copy`);
    else if (!readFileSync(copy).equals(rootLicense)) problems.push(`${crate}: LICENSE differs from the repository LICENSE`);
  }
  assert.deepEqual(problems, []);
});
