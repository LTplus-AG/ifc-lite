#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * Guard: every `new GeometryProcessor(...)` must release its WASM handle
 * deterministically.
 *
 * `AGENTS.md` requires WASM handles to be freed in `try/finally`, but the rule
 * was self-policed, so compliance decayed one call site at a time. The audit in
 * issue #1959 found 12 sites that never disposed on any path -- including the
 * viewer's canonical model-load path, which fires on EVERY IFC load. Fixing
 * those individually does not stop the 13th from landing next week; only a gate
 * does.
 *
 * `GeometryProcessor` implements `[Symbol.dispose]()` (#1563), so the cheapest
 * correct form is `using processor = new GeometryProcessor(...)`.
 *
 * A construction is accepted when any of these holds:
 *
 *   1. `using` / `await using` binding    -- scope exit frees it.
 *   2. `try { ... } finally { p.dispose() }` in the enclosing function.
 *   3. The expression is the whole body of an arrow/function (a factory) --
 *      ownership transfers to the caller, which this gate checks separately at
 *      the call site.
 *   4. The site is in ALLOWLIST below, with a reason.
 *
 * WHAT THIS DOES NOT PROVE (reviewers on #2129 found each of these; they are
 * accepted limits, not oversights):
 *
 *   - The `finally` is not required to DOMINATE the construction. A throw
 *     before the try — engine init, an allocation — can still skip it.
 *   - Receivers are matched by identifier TEXT, with no scope resolution, so a
 *     shadowed or captured binding of the same name can satisfy a check.
 *   - `handedToDisposer` (lib/wasm-disposal-ast.mjs) accepts a matching
 *     callback anywhere in the enclosing function; it does not prove that
 *     callee actually owns the handle.
 *
 * All three are over-acceptance: the gate can miss a leak, it cannot invent
 * one. That direction is deliberate. A gate that rejects a correct fix gets
 * disabled — this one already tried to reject #2127, which was right and my
 * own fix was not. Closing these properly needs real scope resolution (a
 * `ts.TypeChecker` over a full program) rather than a single-file AST walk,
 * which is a much larger tool than the problem currently justifies.
 *
 * It still catches the shape that actually happened twelve times: a processor
 * constructed, used locally, and never freed on any path.
 *
 * Run via `pnpm check:wasm-disposal` (wired into the CI node-guards job).
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  disposedInFinally, enclosingFunction, escapesScope, handedToDisposer, isFactoryBody, isUsingBinding,
} from './lib/wasm-disposal-ast.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = ['apps', 'packages'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'pkg', 'build', 'coverage', '.turbo', 'e2e']);
const SOURCE_RE = /\.(ts|tsx|mts)$/;
const TEST_RE = /\.(test|spec)\.(ts|tsx|mts)$/;

/** Classes that own a WASM handle and must be disposed. */
const DISPOSABLE_CLASSES = new Set(['GeometryProcessor']);

/**
 * Sites that legitimately never dispose. Keyed by `path:line-independent`
 * identity (path + the variable name) so an unrelated edit that shifts line
 * numbers does not silently move an allowance onto a different construction.
 *
 * Currently EMPTY, deliberately. The obvious candidates — the
 * `create-ifc-lite` scaffolding templates — are not detected at all, because
 * their `new GeometryProcessor()` lives inside a template literal and is
 * string content to the parser, not a `NewExpression`. Allowlisting them would
 * have looked like coverage while proving nothing, so the entries were removed
 * once the AST confirmed they never reach this check. Generated starter code
 * is not linted by this gate; if that ever matters it needs a separate check
 * that parses the emitted template.
 */
const ALLOWLIST = new Map([]);

/**
 * Lower bound on how many source files the walk must reach. Measured on a
 * healthy tree: 2002 non-test `.ts`/`.tsx`/`.mts` files under
 * `apps/` + `packages/`. Set to 1200 — deep headroom, because
 * this number only has to separate "the walk works" from "the walk found
 * nothing", and every way it breaks (a wrong root, an unreadable directory, a
 * cwd change) takes it to zero, never to a plausible-looking fraction.
 */
const SOURCE_FLOOR = 1200;

/**
 * Lower bound on how many disposable-handle constructions the AST detector
 * must still find. Measured on a healthy tree: 27. Set to
 * 18 — a third of headroom, so the ordinary
 * arrival and removal of call sites does not force an edit here, while the
 * failure this guards against (a `ts` API change, a rename in
 * DISPOSABLE_CLASSES, a visitor that stops recursing) still trips: each of
 * those drops the count to zero, not to 17.
 */
const CONSTRUCTION_FLOOR = 18;

/**
 * Fails closed on a directory it cannot read. The old `catch { return out; }`
 * turned a missing scan root, a typo'd path and a permissions error alike into
 * "no source files here", which let the whole gate print its success line
 * having opened nothing at all (#3194). The two cases are distinguished
 * because they call for different fixes: a MISSING directory means SCAN_DIRS
 * or the working directory is wrong; an UNREADABLE one is an environment
 * fault. Neither is a clean scan.
 */
function findSourceFiles(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch (err) {
    const why =
      err?.code === 'ENOENT'
        ? `does not exist — SCAN_DIRS in this gate, or the tree it was pointed at, is wrong`
        : `could not be read (${err?.code ?? err?.message})`;
    console.error(
      `\n\u274c check-wasm-disposal: ${relative(ROOT, dir) || dir} ${why}.\n` +
        `Refusing a vacuous pass: a directory this gate cannot open is a broken scan, not a clean one.\n`,
    );
    process.exit(1);
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry) || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    // A dangling symlink is not a source file, but it is also not a reason to
    // die with a raw stack trace -- a stale build artifact or a bad checkout
    // leaves them around. Anything OTHER than "the target is gone" is a broken
    // scan and stays loud, matching how this walk treats an unreadable dir.
    let st;
    try {
      st = statSync(full);
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    if (st.isDirectory()) findSourceFiles(full, out);
    else if (SOURCE_RE.test(entry) && !TEST_RE.test(entry)) out.push(full);
  }
  return out;
}

const violations = [];
const accepted = { using: 0, finally: 0, factory: 0, allowlisted: 0, escapes: 0, disposer: 0 };
let scanned = 0;
let walked = 0;

for (const scanDir of SCAN_DIRS) {
  const sources = findSourceFiles(join(ROOT, scanDir));
  walked += sources.length;
  for (const file of sources) {
    const text = readFileSync(file, 'utf8');
    if (![...DISPOSABLE_CLASSES].some((c) => text.includes(`new ${c}`))) continue;
    scanned++;
    const rel = relative(ROOT, file);
    const src = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);

    const visit = (node) => {
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        DISPOSABLE_CLASSES.has(node.expression.text)
      ) {
        const line = src.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        const decl = ts.isVariableDeclaration(node.parent) ? node.parent : null;
        const name = decl && ts.isIdentifier(decl.name) ? decl.name.text : null;
        const key = name ? `${rel}:${name}` : null;

        const scope = enclosingFunction(node) ?? src;
        if (isFactoryBody(node)) accepted.factory++;
        else if (decl && isUsingBinding(decl)) accepted.using++;
        else if (key && ALLOWLIST.has(key)) accepted.allowlisted++;
        else if (name && disposedInFinally(scope, name)) accepted.finally++;
        else if (name && handedToDisposer(scope, name)) accepted.disposer++;
        else if (name && escapesScope(scope, name)) accepted.escapes++;
        else {
          violations.push({
            file: rel,
            line,
            name: name ?? '<unbound>',
            cls: node.expression.text,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(src);
  }
}

const total =
  violations.length + accepted.using + accepted.finally + accepted.factory + accepted.allowlisted + accepted.escapes + accepted.disposer;

// Anti-vacuity, checked BEFORE the violation report so a broken scan can never
// be reported as either a pass or a (differently wrong) small failure. Two
// independent floors, because this gate has two ways to go blind and each one
// leaves the other's number looking healthy: the WALK can stop finding source
// files, or the walk can succeed while the AST detector stops recognising
// constructions.
if (walked < SOURCE_FLOOR) {
  console.error(
    `\n\u274c check-wasm-disposal: only ${walked} source file(s) walked under ${SCAN_DIRS.join(', ')}, floor is ${SOURCE_FLOOR}.\n` +
      `Refusing a vacuous pass: the file walk found almost nothing, so this gate has proved nothing about\n` +
      `WASM-handle disposal. Check the scan roots and the working directory before touching SOURCE_FLOOR.\n`,
  );
  process.exit(1);
}
if (total < CONSTRUCTION_FLOOR) {
  console.error(
    `\n\u274c check-wasm-disposal: only ${total} \`new ${[...DISPOSABLE_CLASSES].join('`/`new ')}\` construction(s) found, floor is ${CONSTRUCTION_FLOOR}.\n` +
      `Refusing a vacuous pass: the walk saw ${walked} file(s), so the files are there and it is the detector\n` +
      `that stopped matching. If the constructions were genuinely removed, lower CONSTRUCTION_FLOOR in the\n` +
      `same commit — that keeps "this PR reduced the gate's reach" a reviewable line in the diff.\n`,
  );
  process.exit(1);
}

if (violations.length > 0) {
  console.error(
    `❌ ${violations.length} WASM-handle construction(s) with no deterministic release:\n`,
  );
  for (const v of violations) {
    console.error(`   ${v.file}:${v.line}  new ${v.cls}()  -> \`${v.name}\` is never freed`);
  }
  console.error(`
Every \`new GeometryProcessor(...)\` must free its WASM handle on ALL paths.
Cheapest fix (GeometryProcessor implements [Symbol.dispose], #1563):

    using processor = new GeometryProcessor(...);

or, where the lifetime is not lexical:

    const processor = new GeometryProcessor(...);
    try { ... } finally { processor.dispose(); }

If a site legitimately outlives its scope (a page-lifetime singleton), add it to
ALLOWLIST in scripts/check-wasm-disposal.mjs with the reason. See issue #1959.`);
  process.exit(1);
}

console.log(
  `✅ All ${total} WASM-handle construction(s) release deterministically ` +
    `(${accepted.using} using, ${accepted.finally} try/finally, ${accepted.factory} factory, ` +
    `${accepted.disposer} disposer-owned, ${accepted.escapes} ownership-transferred, ${accepted.allowlisted} allowlisted) ` +
    `across ${scanned} file(s) with a construction, out of ${walked} source file(s) walked.`,
);
