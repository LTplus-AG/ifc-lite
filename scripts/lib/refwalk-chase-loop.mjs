/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractLoopBodies } from './refwalk-rust-extract.mjs';

/**
 * The chase-loop signal of the refwalk classifier (`refwalk-classify.mjs`): a
 * loop that reassigns a cursor from a decode/resolve call and reads an
 * attribute off that same cursor. `chaseLoops` is what the gate's
 * `findWalkCandidates` uses; `findChaseLoopFunctions` is the measurement API,
 * and its `GUARD_RE` is a looser guard heuristic than the gate's
 * `guardKindOf`. Also home to `DECODE_CALL_RE` and `escapeRe`, which the
 * classifier shares.
 */

export const DECODE_CALL_RE = /\b(decode_by_id|resolve_ref_list|resolve_ref)\s*\(/;

// A plain (non-`let`) reassignment `IDENT = <rhs up to first top-level ';'>`.
// The `(let\s+(?:mut\s+)?)?` capture lets us tell apart a fresh per-iteration
// binding (`let x = ...`, ordinary bounded iteration) from a mutation of a
// cursor variable declared BEFORE the loop (`x = ...`, the chase-loop shape)
// -- the same distinction as `for edge_ref in edges { let oriented_edge =
// decoder.decode_by_id(...); }` (bounded, edge_loop.rs) vs `current =
// decoder.resolve_ref(...);` (chase, probe.rs).
const REASSIGN_RE = /(let\s+(?:mut\s+)?)?\b([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]*?);/g;

// Heuristics for "this loop is guarded" reporting only -- NOT part of the
// flag/no-flag decision (see findChaseLoopFunctions' docstring for why guarded
// chase loops are still flagged, same policy as refwalk-classify.mjs's
// findRecursiveFunctions).
const GUARD_RE = /\bvisited\b[\s\S]{0,60}?\.insert\(|\.insert\(\s*[\w.]*\bid\b\s*\)|\bdepth\s*(>=|>|<=|<)|0\s*\.\.\s*[A-Z_][A-Z0-9_]*|\bMAX_[A-Z0-9_]*\b/;

/**
 * The "chase loop" signal (the gap named in issue #2944's follow-up): a
 * `for`/`while`/`loop` whose body reassigns an EXISTING variable (no `let`)
 * from `decode_by_id`/`resolve_ref`/`resolve_ref_list`, where that same
 * variable also appears elsewhere in the loop body as the receiver of a
 * `.get(`/`.get_ref(` attribute access -- i.e. the next id chased comes from
 * an attribute OF the thing the loop just decoded, not from a list bound
 * before the loop started.
 *
 * True positive shape (probe.rs's `extract_extrusion_direction_recursive`,
 * despite its `_recursive` name):
 *   for _depth in 0..MAX_EXTRUSION_EXTRACT_DEPTH {
 *       let source_attr = current.get(0)?;               // current.get(
 *       let source = decoder.resolve_ref(source_attr)...; // current = decoder...(
 *       ...
 *       current = decoder.resolve_ref(source_attr).ok()??;
 *   }
 *
 * Rejected shape (edge_loop.rs's bounded iteration over a pre-bound list):
 *   for edge_ref in edges {
 *       let edge_id = edge_ref.as_entity_ref().unwrap();
 *       let oriented_edge = decoder.decode_by_id(edge_id).unwrap();  // `let`, not reassignment
 *   }
 * The `let` there creates a FRESH binding each iteration; the loop variable
 * `edge_ref` itself is never reassigned. Requiring the decode-driven
 * assignment to be a plain (non-`let`) mutation of a pre-existing variable
 * is what rejects this shape.
 *
 * The decode call feeding the cursor reassignment is often not in the SAME
 * statement -- `processors/boolean/mod.rs`'s `collect_polygonal_chain` does
 * `let Ok(Some(first)) = decoder.resolve_ref(first_attr) else { break };`
 * then, as a separate statement, `current = first;`. To catch that, this
 * builds a small transitive "decoded" set: any `let PATTERN = RHS;` (or
 * `let PATTERN = RHS else { ... };`) binding whose RHS either directly
 * contains a decode call, OR references a variable already in the set, adds
 * every identifier in PATTERN to the set (fixed-point iteration, so a
 * 3-deep chain like `items` <- decode call, `first` <- `items.next()`,
 * `current` <- `first` all resolve). A bare (non-`let`) reassignment
 * `X = RHS;` is then flagged as the chase step when RHS either directly
 * contains a decode call or references a decoded-set variable, AND `X`
 * separately appears in the loop body as `X.get(...)`/`X.get_ref(...)`.
 *
 * This is deliberately lexical/co-occurrence based -- it does not verify
 * that the SPECIFIC id passed to the decode call was produced by the
 * SPECIFIC `.get(...)` access on the same variable earlier in the body,
 * only that both happen somewhere in the same loop. Not observed to
 * misfire over rust/geometry/src (see the feasibility report), but a loop
 * that reassigns a cursor from a decode call for one reason while
 * separately, coincidentally, reading a `.get(...)` attribute off the same
 * variable name for an unrelated reason would be a false positive under
 * this rule.
 *
 * Guardedness (a `visited` set, a depth counter comparison, or a bounded
 * `0..MAX_*` / `0..CONST` range) is measured and reported separately
 * (`guarded` field) but does NOT gate whether a function is flagged --
 * same policy `findRecursiveFunctions` already uses for guarded recursive
 * walks (`sample_curve_polyline_guarded` is flagged in refwalk-classify.test.mjs
 * despite carrying both a depth AND a visited guard). A "flag" here means
 * "candidate reference-following walk, worth an allowlist entry / review",
 * not "confirmed unguarded bug" -- the maintainer's literal Option 1
 * wording ("without a visited or depth binding in scope") is answered by
 * the `guarded` field, not by suppressing the flag.
 *
 * @param {Array<{ name: string, body: string }>} fns
 * @returns {Map<string, { guarded: boolean }>} map of flagged function name
 *   to whether a guard was detected somewhere in its chase loop
 */
export function findChaseLoopFunctions(fns) {
  const result = new Map();
  for (const fn of fns) {
    for (const loopBody of chaseLoops(fn.body)) {
      const existing = result.get(fn.name);
      const guarded = GUARD_RE.test(loopBody) || Boolean(existing?.guarded);
      result.set(fn.name, { guarded });
    }
  }
  return result;
}

// `let PATTERN = RHS;` and `let PATTERN = RHS else { ... };` -- the
// non-greedy RHS capture stops at the first top-level `;`, which for the
// `let-else` form lands right after the `else { ... }` block's closing
// brace as long as that block has no internal `;` (true for every chase
// call site measured: `else { break }` / `else { return false }`, no
// explicit statement semicolon before the brace closes).
const LET_BINDING_RE = /\blet\s+(?:mut\s+)?([^=;{]+?)=\s*([\s\S]*?);/g;

/**
 * @param {string} loopBody
 * @returns {boolean} true if `loopBody` matches the chase-loop shape
 */
function chaseLoopBodyMatches(loopBody) {
  const bindings = [];
  LET_BINDING_RE.lastIndex = 0;
  let m;
  while ((m = LET_BINDING_RE.exec(loopBody))) {
    const patternVars = (m[1].match(/[a-z_][A-Za-z0-9_]*/g) || []).filter((v) => v !== 'mut' && v !== 'ref');
    bindings.push({ vars: patternVars, rhs: m[2] });
  }

  // Fixed-point closure: a bound variable is "decoded" if its own RHS
  // directly calls decode_by_id/resolve_ref/resolve_ref_list, or if its RHS
  // references a variable already known to be decoded.
  const decodedVars = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const { vars, rhs } of bindings) {
      if (vars.every((v) => decodedVars.has(v))) continue;
      const decodedByCall = DECODE_CALL_RE.test(rhs);
      const decodedByReference = [...decodedVars].some((v) => new RegExp(`\\b${escapeRe(v)}\\b`).test(rhs));
      if (decodedByCall || decodedByReference) {
        for (const v of vars) decodedVars.add(v);
        changed = true;
      }
    }
  }

  REASSIGN_RE.lastIndex = 0;
  while ((m = REASSIGN_RE.exec(loopBody))) {
    const [, letPrefix, varName, rhs] = m;
    if (letPrefix) continue; // fresh per-iteration binding, not a cursor mutation
    const rhsIsDecodeDerived =
      DECODE_CALL_RE.test(rhs) || [...decodedVars].some((v) => new RegExp(`\\b${escapeRe(v)}\\b`).test(rhs));
    if (!rhsIsDecodeDerived) continue;
    const attrAccessRe = new RegExp(`\\b${escapeRe(varName)}\\.get(?:_ref)?\\s*\\(`);
    if (attrAccessRe.test(loopBody)) return true;
  }
  return false;
}

/**
 * The bodies of the loops in `fnBody` that match the chase-loop shape.
 *
 * @param {string} fnBody
 * @returns {string[]}
 */
export function chaseLoops(fnBody) {
  return extractLoopBodies(fnBody).filter(chaseLoopBodyMatches);
}

export function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
