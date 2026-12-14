#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GATE for issue #3338: "expansion is one call site every channel must
 * remember to use."
 *
 * `expandToGeometryBearingIds` (`apps/viewer/src/utils/aggregation.ts`)
 * replaces a geometry-less `IfcElementAssembly` id with its `IfcRelAggregates`
 * parts. It is reached through exactly one production entry point,
 * `cameraCallbacks.resolveHighlightIds` (wired by `Viewport.tsx`'s
 * `resolveHighlightIds` callback) -- so any code path that calls the store's
 * `isolateEntities` with ids the USER selected (a ref, a search hit, a filter
 * row, an assembly by GUID) is only correct if it routes the ids through that
 * resolver first. Nothing in the type system enforces this: `isolateEntities`
 * takes a bare `number[]`, so a channel that skips the resolver still
 * typechecks and still isolates -- it just isolates a mesh-less id, and the
 * viewport goes blank.
 *
 * This happened twice nine hours apart (#2531, #2532) with no CI run
 * containing both sides, and a fifth channel (the SDK/MCP `isolate()` call,
 * `apps/viewer/src/sdk/adapters/visibility-adapter.ts`) carried the same gap
 * until #3382. A sixth channel this gate's own audit found:
 * `apps/viewer-embed/src/bridge/handler.ts`'s `ISOLATE` postMessage command
 * (fixed alongside this gate, same PR).
 *
 * A SEVENTH channel surfaced after this gate shipped, from an adversarial
 * review of the gate itself: `apps/viewer-embed/src/components/
 * useEmbedUrlParams.ts`'s `?isolate=` handler calls `setIsolatedEntities(`,
 * never `isolateEntities(` -- the visibility slice's other raw-id isolation
 * actuator (ASSIGNS instead of TOGGLING; see `SET_ISOLATED_CALL_PATTERN`).
 * A gate that only watched one of the two sibling actions let a channel
 * dodge it for free by picking the other one, so the gate now watches both
 * (`RAW_ISOLATION_ACTIONS`), and every OTHER direct `setIsolatedEntities`
 * caller was audited at the same time -- see `REQUIRES_ROUTING_MARKER` and
 * `NO_MARKER_REQUIRED` for what each one turned out to need.
 *
 * Run: `node scripts/check-isolate-expansion-routing.mjs` (also
 * `pnpm check:isolate-expansion-routing`).
 *
 * Where the names in this header live: `CALL_PATTERN`,
 * `SET_ISOLATED_CALL_PATTERN`, `RAW_ISOLATION_ACTIONS`,
 * `ALIAS_DESTRUCTURE_PATTERN`, `PROPERTY_ALIAS_PATTERN`, `classifyFile` and
 * `stripCommentsAndStrings` in lib/presentation-channel-classify.mjs;
 * `ROUTING_MARKERS`, `ASSIGNMENT_WALK_DEPTH` and `unroutedCallSites` in
 * lib/presentation-channel-call-sites.mjs; `POLICED_ACTIONS` and the
 * allowlists in lib/presentation-channel-allowlist.mjs.
 *
 * ## What counts as a channel
 *
 * Any non-test `.ts`/`.tsx` file under `apps/viewer/src` or
 * `apps/viewer-embed/src` that calls one of `POLICED_ACTIONS` --
 * `isolateEntities`, `setIsolatedEntities`, `hideEntities`, `showEntities`,
 * `updateMeshColors` (directly, via `state.`, the optional-call form
 * `?.(`, a destructured/aliased local binding of either (`const {
 * isolateEntities: apply } = ...`, including `let`/reassignment and
 * function-parameter destructuring -- see `ALIAS_DESTRUCTURE_PATTERN`), or a
 * plain member-access rebinding (`const apply = state.isolateEntities;` --
 * see `PROPERTY_ALIAS_PATTERN`) on the viewer store's `visibilitySlice`.
 * Test files (`*.test.ts(x)`) are excluded -- the fixtures IN this gate's
 * own test file, and the wiring tests that already pin each of these seven
 * channels, would otherwise all read as new channels.
 *
 * ## Two ways to fail
 *
 * 1. UNKNOWN CHANNEL: a file calls one of `POLICED_ACTIONS` and is not in
 *    either allowlist. This is the "a channel nobody enumerated" failure
 *    mode -- new code that isolates ids has to be triaged into one of the
 *    two lists (with a reason), not silently pass.
 * 2. LOST ROUTING: a file in `REQUIRES_ROUTING_MARKER` has a policed CALL
 *    SITE whose own argument does not reach one of the resolvers in
 *    `ROUTING_MARKERS`. This catches a channel that HAD the fix regressing --
 *    e.g. a refactor that inlines the handler and drops the
 *    `cameraCallbacks.resolveHighlightIds` call along the way. Asked per call
 *    site rather than per file (#3338 review): a file that routes four
 *    channels answered the file-level question with any one of them, so
 *    stripping the routing from one call site went unnoticed. A single action
 *    in such a file can opt out through `EXEMPT_ACTIONS`, with a reason.
 *
 * `NO_MARKER_REQUIRED` covers the other two shapes a compliant channel can
 * take: a DIFFERENT, already-verified expansion mechanism (HierarchyPanel's
 * class/type/group tabs isolate ids that `treeDataBuilder.ts` already
 * resolved to geometry-bearing members at tree-build time, via
 * `hasAggregatedGeometry`/`collectAggregatedDescendants` -- a different,
 * non-renderer-dependent path to the same correctness property), and a
 * TRACKED, IN-FLIGHT fix (an entry citing an open PR). Both need a `reason`;
 * neither is silent.
 *
 * ## LIMITATIONS -- read before assuming coverage
 *
 *  - Data flow is followed, but only through LOCAL ASSIGNMENTS, and only a
 *    bounded number of hops (`ASSIGNMENT_WALK_DEPTH`). "Lost routing" used to
 *    ask whether a ROUTING_MARKERS token appeared ANYWHERE in the file, which
 *    made the question vacuous for the two files that route four channels
 *    each: deleting `visibility-adapter.ts`'s isolate() routing left the file
 *    green because its hide() still routed. `unroutedCallSites` now checks
 *    each call site's own argument, following `const x = resolver(...)` into
 *    the call that uses `x`. A value that reaches the action through a helper
 *    function, a ref, or a component prop still reads as UNROUTED -- a false
 *    failure a reviewer clears with an allowlist entry, which is the safe
 *    direction.
 *  - An ALIASED call (`const { isolateEntities: apply } = ...; apply(ids)`)
 *    has no literal call site to check, so for those files the gate falls
 *    back to the old file-level question rather than passing them silently.
 *  - `setPendingColorUpdates`, the OTHER colour actuator, is not policed --
 *    31 call sites across 14 files, unaudited. See `POLICED_ACTIONS`.
 *  - Textual match, not parsed: `ROUTING_MARKERS` and `CALL_PATTERN` are
 *    regexes over raw source. `ALIAS_DESTRUCTURE_PATTERN` closes the specific
 *    gap an adversarial review found in `isolateEntities` itself -- a
 *    destructured, renamed store binding (`const { isolateEntities:
 *    applyIsolation } = useViewerStore()`) is now flagged as a candidate even
 *    though the literal token `isolateEntities(` never appears again. The
 *    SAME gap still exists on the `ROUTING_MARKERS` side: a call spelled
 *    through a renamed local alias (`const rhi = cameraCallbacks
 *    .resolveHighlightIds; rhi(ids)`) or reached via dynamic dispatch is not
 *    detected there, and a flagged file that routes ONLY that way would read
 *    as unrouted. Not observed in the scanned tree.
 *  - "Textual match, not parsed" cuts both ways: a demonstrated instance was
 *    that a call-SHAPED fragment inside a line comment, a block comment, or a
 *    string literal (`// cameraCallbacks.resolveHighlightIds(ids)`, or the same
 *    text quoted as `"resolveHighlightIds(ids)"`) satisfied `ROUTING_MARKERS`
 *    even though no such call executes -- exactly the false GREEN this gate
 *    exists to prevent (a routing call commented out during a refactor would
 *    read as "still routed"). `classifyFile` now runs every candidate and
 *    routing pattern against `stripCommentsAndStrings(content)` rather than
 *    raw `content` to close that. That stripper is itself a naive,
 *    non-parsing pass -- see its doc comment for exactly what it does and
 *    does not handle (regex literals, escaped-quote parity, template-literal
 *    interpolations). It does not change the two gaps above: a real call
 *    reached only through a renamed alias, or a real call in an unrelated
 *    part of the file, is still invisible/insufficiently-precise the same
 *    way.
 *  - Scope is `apps/viewer/src` and `apps/viewer-embed/src` only.
 *    `packages/viewer` (the separate server-side streaming HTML viewer,
 *    `viewer-html.ts`/`streaming-viewer.ts`/`server.ts`) also has an
 *    `isolateEntities` action name, but it is a completely different
 *    protocol against a plain `entityMap`/`colorOverrides` -- it has never
 *    imported `apps/viewer/src/utils/aggregation.ts` and does not share the
 *    store or `cameraCallbacks` this gate's mechanism depends on. Extending
 *    assembly expansion there is a separate feature, not a regression of
 *    this one, so it is out of this gate's scope rather than silently
 *    passed.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';
import {
  REQUIRES_ROUTING_MARKER,
  NO_MARKER_REQUIRED,
  CANDIDATE_FLOOR,
} from './lib/presentation-channel-allowlist.mjs';
import { classifyFile } from './lib/presentation-channel-classify.mjs';

const ROOT_ARG_INDEX = process.argv.indexOf('--root');
const ROOT =
  ROOT_ARG_INDEX !== -1 && process.argv[ROOT_ARG_INDEX + 1]
    ? process.argv[ROOT_ARG_INDEX + 1]
    : join(dirname(fileURLToPath(import.meta.url)), '..');

export const SEARCH_ROOTS = ['apps/viewer/src', 'apps/viewer-embed/src'];
const SOURCE_EXT = new Set(['.ts', '.tsx']);
const SKIP_DIR = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', 'out', '.turbo']);
const TEST_FILE = /\.test\.[jt]sx?$/;

function toPosix(p) {
  return p.split('\\').join('/');
}

/**
 * @param {string} dir
 * @param {string[]} out
 * @param {string[]} errors unreadable subtrees are pushed here, not
 *   swallowed -- a directory this gate could not scan must fail the run
 *   loudly, not read as "clean" the same way an empty, readable directory
 *   would.
 */
export function walk(dir, out, errors) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    errors.push(`could not read directory \`${dir}\`: ${err && err.message ? err.message : err}`);
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIR.has(entry.name)) continue;
      walk(join(dir, entry.name), out, errors);
    } else if (entry.isFile() && SOURCE_EXT.has(extname(entry.name)) && !TEST_FILE.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
}

function main() {
  const failures = [];
  const files = [];
  let scannedRoots = 0;

  for (const root of SEARCH_ROOTS) {
    const abs = join(ROOT, root);
    let st;
    try {
      st = statSync(abs);
    } catch {
      failures.push(`search root \`${root}\` does not exist under ${ROOT}.`);
      continue;
    }
    if (!st.isDirectory()) {
      failures.push(`search root \`${root}\` is not a directory.`);
      continue;
    }
    scannedRoots += 1;
    walk(abs, files, failures);
  }

  if (scannedRoots === 0) {
    console.error('\ncheck-isolate-expansion-routing: no search roots resolved -- nothing was scanned.\n');
    process.exit(1);
  }
  if (files.length === 0) {
    console.error(
      `\ncheck-isolate-expansion-routing: 0 source files found under ${SEARCH_ROOTS.join(', ')}. ` +
      'The scan roots exist but are empty -- treated as a hard failure rather than a silent pass.\n',
    );
    process.exit(1);
  }

  let candidateCount = 0;
  const seenAllowlisted = new Set();

  for (const abs of files) {
    const rel = toPosix(relative(ROOT, abs));
    const content = readFileSync(abs, 'utf8');
    const verdict = classifyFile(rel, content);
    if (!verdict.isCandidate) continue;
    candidateCount += 1;
    if (REQUIRES_ROUTING_MARKER.has(rel) || NO_MARKER_REQUIRED.has(rel)) {
      seenAllowlisted.add(rel);
    }
    if (!verdict.ok) {
      failures.push(`${rel}: ${verdict.reason}`);
    }
  }

  if (candidateCount < CANDIDATE_FLOOR) {
    failures.push(
      `only ${candidateCount} channel file(s) calling isolateEntities( found across ${SEARCH_ROOTS.join(', ')}, ` +
      `below the floor of ${CANDIDATE_FLOOR}. That means the detection regex stopped matching ` +
      '(action renamed, files moved) rather than that channels were removed -- a gate that silently ' +
      'stops finding its own candidates would report a clean tree forever. Update CANDIDATE_FLOOR only ' +
      'after confirming channels were deliberately removed, not just that the count dropped.',
    );
  }

  if (failures.length > 0) {
    console.error('\ncheck-isolate-expansion-routing: FAILED\n');
    for (const line of failures) console.error(`  - ${line}`);
    console.error('');
    process.exit(1);
  }

  const seenRoutedCount = [...seenAllowlisted].filter((path) => REQUIRES_ROUTING_MARKER.has(path)).length;
  const seenExemptCount = [...seenAllowlisted].filter((path) => NO_MARKER_REQUIRED.has(path)).length;

  console.log(
    `check-isolate-expansion-routing: OK (${files.length} file(s) scanned, ${candidateCount} candidate ` +
    `channel file(s) calling a policed presentation action -- ${seenAllowlisted.size} allowlisted: ` +
    `${seenRoutedCount} routed, ${seenExemptCount} exempt-with-reason)`,
  );
}

if (isMainEntry(import.meta.url)) {
  main();
}
