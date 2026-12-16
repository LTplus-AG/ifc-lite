/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { findRecursionCycles } from './refwalk-cycles.mjs';
import {
  chaseLoops,
  DECODE_CALL_RE,
  escapeRe,
  findChaseLoopFunctions,
} from './refwalk-chase-loop.mjs';
import { extractFunctions, extractLoopBodies } from './refwalk-rust-extract.mjs';
export { findRecursionCycles } from './refwalk-cycles.mjs';
export { extractFunctions, extractLoopBodies } from './refwalk-rust-extract.mjs';
export { findChaseLoopFunctions } from './refwalk-chase-loop.mjs';

/**
 * Pure classification step for the refwalk gate (issue #2944). The gate that
 * consumes it is `scripts/check-refwalk-guards.mjs`, whose header carries the
 * measured coverage and the LIMITATIONS block; nothing here decides pass or
 * fail. Given the text of ONE Rust source file, decides which of its
 * functions are "reference-following recursive walks" that call
 * `decode_by_id` / `resolve_ref` / `resolve_ref_list`, as opposed to
 * ordinary bounded iteration over a fixed list that happens to call the
 * same decode functions.
 *
 * The distinguishing signal used here is NOT "is there a loop" (the naive
 * shape from issue #2944's Option 1, which flags every `for` loop around a
 * decode call — including bounded ones) but "is the enclosing function part
 * of a local call cycle" — i.e. self-recursion or mutual recursion among
 * functions defined in the same file. A `for edge in edges { decode_by_id
 * (edge) }` loop over a list bound before the loop never calls itself, so it
 * is not part of any cycle in the local call graph and is not flagged. A
 * walk that re-enters itself (directly, or via a sibling `_inner`/`_guarded`
 * helper) to chase an attribute reference IS part of a cycle, and is
 * flagged regardless of whether it happens to also contain a `for`.
 *
 * This is a purely lexical, single-file, name-based approximation — it does
 * not resolve types, does not follow calls across files, and can be fooled
 * by shadowing or by a same-named function in an unrelated impl block. Read
 * `scripts/check-refwalk-guards.mjs`'s LIMITATIONS block before assuming any
 * coverage from it -- in particular it cannot see a recursion cycle that
 * spans two files, which is why #2870's Boolean <-> CSG cycle is missed.
 *
 * The gate calls `extractFunctions` and `findWalkCandidates` only.
 * `classifyFile`, `findRecursiveFunctions` and `findChaseLoopFunctions` are
 * the measurement API the feasibility study was built on, kept because their
 * tests are what pin the shared internals (`callSitePresent`'s cross-struct
 * name-collision rule, and `chaseLoopBodyMatches`' fixed point in
 * refwalk-chase-loop.mjs) that `findWalkCandidates` sits on top of. Editing
 * one of them does not change what CI enforces.
 */

/**
 * Build a local call graph (function name -> set of local function names it
 * calls) restricted to the function names actually defined in this file, and
 * find which of those functions sit on a cycle (self-loop or a longer
 * mutual-recursion cycle) via DFS.
 *
 * @param {Array<{ name: string, body: string }>} fns
 * @returns {Set<string>} names of functions that are part of a local
 *   recursion cycle
 */
export function findRecursiveFunctions(fns) {
  const names = new Set(fns.map((f) => f.name));
  /** @type {Map<string, Set<string>>} */
  const graph = new Map();
  for (const fn of fns) {
    const callees = new Set();
    for (const other of names) {
      if (callSitePresent(fn.body, other)) callees.add(other);
    }
    graph.set(fn.name, callees);
  }

  const recursive = new Set();
  // Self-loops are immediate.
  for (const [name, callees] of graph) {
    if (callees.has(name)) recursive.add(name);
  }
  // Longer cycles: for each node, DFS from each of its callees looking for a
  // path back to the node itself.
  for (const start of graph.keys()) {
    if (recursive.has(start)) continue;
    const seen = new Set();
    const stack = [...(graph.get(start) ?? [])];
    while (stack.length) {
      const cur = stack.pop();
      if (cur === start) {
        recursive.add(start);
        break;
      }
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const next of graph.get(cur) ?? []) stack.push(next);
    }
  }
  return recursive;
}

/**
 * Build name -> set-of-local-callees for every function in `fns`, restricted
 * to names actually defined in this file (same restriction
 * findRecursiveFunctions uses, kept separate so callers needing only the
 * graph don't pay for cycle detection).
 *
 * @param {Array<{ name: string, body: string }>} fns
 * @returns {Map<string, Set<string>>}
 */
function buildCallGraph(fns) {
  const names = new Set(fns.map((f) => f.name));
  const graph = new Map();
  for (const fn of fns) {
    const callees = new Set();
    for (const other of names) {
      if (callSitePresent(fn.body, other)) callees.add(other);
    }
    graph.set(fn.name, callees);
  }
  return graph;
}

/**
 * True when `body` contains a call to local function `name` reachable
 * WITHOUT going through an unrelated field/receiver -- i.e. a bare call
 * `name(...)`, `self.name(...)`, or `Self::name(...)`, but NOT
 * `self.some_other_field.name(...)`.
 *
 * This is the fix for the false-positive class found while measuring this
 * classifier against rust/geometry/src: `fn process(&self, ...)` methods on
 * several distinct processor structs (`ExtrusionProcessor`,
 * `SectionedProcessor`, `RevolvedProcessor`, ...) each dispatch to an
 * UNRELATED `ProfileProcessor` via `self.profile_processor.process(...)`.
 * A same-file, name-only match reads that as `process` calling itself,
 * because both methods share the name `process`. Requiring the call to be
 * bare or hang directly off `self`/`Self` (no intervening field) rejects
 * that shape while still matching genuine self-recursion
 * (`self.process_with_depth(...)`) and genuine associated-function
 * recursion (`Self::curve_points_guarded(...)`).
 *
 * Still lexical, not type-aware: `self.name(...)` where `name` merely SHARES
 * a name with a trait method some OTHER local function also happens to
 * define would still be misread as self-recursion. Not observed in
 * practice over rust/geometry/src -- see the feasibility report -- but
 * worth naming as a residual gap.
 *
 * @param {string} body
 * @param {string} name
 * @returns {boolean}
 */
function callSitePattern(name) {
  const n = escapeRe(name);
  // Recognize generic recursion such as `walk::<T>(child)`; the bounded body
  // keeps a stray `<` from swallowing the rest of the file.
  const tf = '(?:::\\s*<[^;{}\\n]*?>)?\\s*';
  return `(?:(?<![.\\w])${n}|(?<!\\w)self\\.${n}|(?<!\\w)Self::${n})${tf}\\(`;
}
function callSitePresent(body, name) {
  return new RegExp(callSitePattern(name)).test(body);
}

/**
 * Classify one file's text against the shape the maintainer proposed for
 * issue #2944 Option 1 -- "a loop or recursion reaching decode_by_id /
 * resolve_ref / resolve_ref_list" -- refined to require CYCLE membership
 * rather than "any loop": a function is "flagged" when it sits on a local
 * self- or mutual-recursion cycle AND that cycle (or something it calls
 * downstream of the cycle) reaches a decode/resolve call -- even if the
 * decode call itself lives in a different function of the cycle, as in
 * `process_with_depth` <-> `process_operand_with_depth` where only the
 * second directly calls `decode_by_id`.
 *
 * "bounded" is every OTHER function that directly contains a decode/resolve
 * call -- ordinary iteration over a decode-derived id with no cycle behind
 * it, the edge_loop.rs shape.
 *
 * Also runs the SEPARATE chase-loop signal (`findChaseLoopFunctions`) over
 * the same functions and reports it as `chaseFlagged`/`chaseGuarded` --
 * independent of `flagged`/`bounded` so the two signals can be measured
 * against each other. A function can appear in both `flagged` (it sits on a
 * local recursion cycle) and `chaseFlagged` (it also contains a chase loop);
 * that overlap is real, not a bug -- e.g. `processors/boolean/mod.rs`'s
 * `process_with_depth` both mutually recurses with `process_operand` AND
 * contains an inline chase loop over `IfcBooleanResult.FirstOperand`.
 *
 * @param {string} text
 * @returns {{ flagged: string[], bounded: string[], chaseFlagged: string[], chaseGuarded: string[] }}
 */
export function classifyFile(text) {
  const fns = extractFunctions(text);
  const recursive = findRecursiveFunctions(fns);
  const graph = buildCallGraph(fns);
  const directDecode = new Set(fns.filter((f) => DECODE_CALL_RE.test(f.body)).map((f) => f.name));

  function reachesDecode(name, seen = new Set()) {
    if (directDecode.has(name)) return true;
    if (seen.has(name)) return false;
    seen.add(name);
    for (const callee of graph.get(name) ?? []) {
      if (reachesDecode(callee, seen)) return true;
    }
    return false;
  }

  const flagged = [];
  const bounded = [];
  for (const fn of fns) {
    const reaches = reachesDecode(fn.name);
    if (!reaches) continue;
    if (recursive.has(fn.name)) flagged.push(fn.name);
    else if (directDecode.has(fn.name)) bounded.push(fn.name);
  }

  const chase = findChaseLoopFunctions(fns);
  const chaseFlagged = [...chase.keys()];
  const chaseGuarded = chaseFlagged.filter((name) => chase.get(name).guarded);

  return { flagged, bounded, chaseFlagged, chaseGuarded };
}

/* ------------------------------------------------------------------ */
/* Guard detection (added when this feasibility study became the gate  */
/* for issue #2944 -- scripts/check-refwalk-guards.mjs).               */
/* ------------------------------------------------------------------ */

/**
 * A visited-set guard: some binding whose name marks it as walk state --
 * `visited`, `seen`, `stack`, `path`, `walk`, `chain` -- is queried or
 * populated with `.insert(` / `.contains(` / `.push(`.
 *
 * Every widening here is a measured false positive of a narrower rule, not
 * anticipation:
 *
 *  - `processors/boolean/mod.rs` threads an `OperandPath` and writes
 *    `visited.insert(...)`; matching only the bare word `visited` sufficed.
 *  - `processors/surface/profile_curve.rs` threads a `CurveWalk` and writes
 *    `walk.seen.insert(curve_id)`, so the receiver is a FIELD path, not a
 *    plain identifier.
 *  - `rust/processing/src/processor/color_layer.rs`'s
 *    `resolve_presentation_layer_name` (the #2874 fix) uses a `Vec<u32>`
 *    named `traversal_stack` with `.contains(&id)` / `.push(id)` / `.pop()`
 *    -- a correct path-scoped guard that uses neither the word `visited` nor
 *    the method `insert`. An insert-only rule reported that fix as unguarded.
 *
 * The looseness is deliberate and its direction is the safe one for a gate
 * whose failure mode is a false ALARM on a guarded walk: `.contains(` on a
 * variable merely named `path` would read as guarded. That is why the
 * LIMITATIONS block in scripts/check-refwalk-guards.mjs says this asserts the
 * PRESENCE of a guard shape, not its correctness.
 */
const VISITED_GUARD_RE =
  /\b[A-Za-z0-9_.]*(?:visited|seen|stack|path|walk|chain)[A-Za-z0-9_.]*\s*\.\s*(?:insert|contains|push)\s*\(/i;

/**
 * A depth-cap guard: a `depth`-ish binding compared against something, or any
 * comparison against a SCREAMING_SNAKE constant whose name carries DEPTH /
 * MAX / LIMIT / BUDGET, or iteration over a bounded `0..CONST` range.
 *
 * The constant half is required and not redundant: `router/transforms/mod.rs`
 * caps with `if depth >= MAX_PLACEMENT_DEPTH`, which the `depth` half catches,
 * but `router/voids/probe.rs` caps by iterating `0..MAX_EXTRUSION_EXTRACT_DEPTH`
 * with no comparison operator anywhere in the loop.
 *
 * The bounded-range form requires the constant to NAME a bound
 * (DEPTH/MAX/LIMIT/BUDGET/ITER). Accepting any `0..=CONST` was measured wrong
 * against real history: at #2869's parent (27c6d9962),
 * `rust/processing/src/symbolic/items.rs` had NO guard at all, and the only
 * thing matching was `0..=SEGMENTS` -- an unrelated arc-tessellation loop --
 * so the walk #2869 exists to fix read as guarded. With the constant
 * restricted, that commit is correctly reported unguarded.
 */
const DEPTH_GUARD_RE =
  /\b_?depth\b[^;\n]{0,80}?(>=|<=|>|<)|(>=|<=|>|<)[^;\n]{0,40}?\b[A-Z][A-Z0-9_]*(?:DEPTH|MAX|LIMIT|BUDGET|ITER)[A-Z0-9_]*\b|\bMAX_[A-Z0-9_]*\b[^;\n]{0,40}?(>=|<=|>|<)|\b0\s*\.\.=?\s*(?:[A-Za-z_][A-Za-z0-9_]*::)*[A-Z][A-Z0-9_]*(?:DEPTH|MAX|LIMIT|BUDGET|ITER)[A-Z0-9_]*\b/;

// Decoders also `consume`; require repository traversal-state receiver names.
const WORK_BUDGET_RE =
  /\b(?:(?:work_?budget|visit_?budget|budget|visited|walk|path)|self\s*\.\s*(?:work_?budget|visit_?budget|budget|visited|walk|path))\s*\.\s*(?:charge|spend|consume)\s*\(|\b(?:work_?budget|visit_?budget|visits)\b[^;\n]{0,80}?(?:>=|>|checked_add|saturating_add|\+=)/i;
function cycleFansOut(cycle, byName) {
  return cycle.some((name) => {
    const body = byName.get(name)?.body ?? '';
    const calls = cycle.reduce((n, callee) => n + (body.match(new RegExp(callSitePattern(callee), 'g'))?.length ?? 0), 0);
    return calls > 1 || extractLoopBodies(body).some((loop) => cycle.some((callee) => callSitePresent(loop, callee)));
  });
}

/**
 * Does `text` carry a cycle guard? Returns the kind for reporting, or `null`.
 *
 * @param {string} text
 * @returns {'visited'|'depth'|null}
 */
export function guardKindOf(text) {
  if (VISITED_GUARD_RE.test(text)) return 'visited';
  if (DEPTH_GUARD_RE.test(text)) return 'depth';
  return null;
}

/**
 * The gate's view of one file: every candidate reference-following walk, with
 * whether a guard is in scope for it.
 *
 * `signal` is `'recursion'` for a member of a local call cycle that reaches a
 * decode/resolve call, and `'chase'` for the loop shape that reassigns a
 * cursor from a decode call. A function can appear under both; they are
 * reported as two candidates because the guard scope differs -- the recursion
 * candidate is guarded by anything in its whole cycle, the chase candidate
 * only by something inside the chasing loop itself. `router/voids/probe.rs`'s
 * `extract_extrusion_direction_recursive` is a loop, not a recursion, and only
 * the chase candidate exists for it.
 *
 * @param {string} text
 * @returns {Array<{ name: string, signal: 'recursion'|'chase', guard: 'visited'|'depth'|null, cycle: string[], fansOut: boolean, hasWorkBudget: boolean }>}
 */
export function findWalkCandidates(text) {
  const fns = extractFunctions(text);
  if (fns.length === 0) return [];
  const graph = buildCallGraph(fns);
  const cycles = findRecursionCycles(graph);
  const byName = new Map(fns.map((f) => [f.name, f]));
  const directDecode = new Set(fns.filter((f) => DECODE_CALL_RE.test(f.body)).map((f) => f.name));

  function reachesDecode(name, seen = new Set()) {
    if (directDecode.has(name)) return true;
    if (seen.has(name)) return false;
    seen.add(name);
    for (const callee of graph.get(name) ?? []) {
      if (reachesDecode(callee, seen)) return true;
    }
    return false;
  }

  const out = [];
  for (const fn of fns) {
    const cycle = cycles.get(fn.name);
    if (cycle && reachesDecode(fn.name)) {
      // Guard scope = the whole cycle, plus each member's SIGNATURE, so a
      // `visited: &mut OperandPath` / `depth: u32` parameter counts even when
      // the member that owns the comparison is elsewhere in the cycle.
      const scope = cycle.map((n) => scopeOf(byName.get(n))).join('\n');
      out.push({
        name: fn.name,
        signal: 'recursion',
        guard: guardKindOf(scope),
        cycle: [...cycle].sort(),
        fansOut: cycleFansOut(cycle, byName),
        hasWorkBudget: WORK_BUDGET_RE.test(scope),
      });
    }
    for (const loopBody of chaseLoops(fn.body)) {
      const existing = out.find((c) => c.name === fn.name && c.signal === 'chase');
      const guard = guardKindOf(loopBody);
      if (existing) existing.guard = existing.guard ?? guard;
      else out.push({
        name: fn.name,
        signal: 'chase',
        guard,
        cycle: [],
        fansOut: false,
        hasWorkBudget: WORK_BUDGET_RE.test(loopBody),
      });
    }
  }
  return out;
}

/**
 * A function's guard scope: its signature plus its body.
 *
 * @param {{ sig: string, body: string } | undefined} fn
 * @returns {string}
 */
function scopeOf(fn) {
  return fn ? `${fn.sig}
${fn.body}` : '';
}
