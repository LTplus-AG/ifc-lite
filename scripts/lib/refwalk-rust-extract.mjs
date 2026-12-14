/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lexical extraction for the refwalk classifier (`refwalk-classify.mjs`):
 * splits one Rust source file into its function definitions and one function
 * body into its loop bodies, by brace matching. No type resolution and no
 * knowledge of decode calls; the classifier decides what the pieces mean.
 */

// Matches `fn name` at any indentation, capturing the name. Does not require
// `pub`/`pub(crate)` etc. prefixes to be absent.
//
// The generic parameter list is NOT matched here. It used to be, as
// `(?:<[^>]*>)?`, and that spelling stops at the FIRST `>`, so a nested bound
// -- `fn extrude_rings_into<S: GeomScalar, M: MeshSink<S>>(` -- failed to match
// at all and the function vanished from the file's parse. Such functions exist
// in the scan roots (e.g. rust/geometry/src/extrusion_generic.rs,
// rust/geometry/src/math/frame.rs). The vacuity check in
// check-refwalk-guards.mjs only fires when a file parses to ZERO functions, so
// losing SOME of a file's functions was silent -- the same shape as the
// `-> Option<[f32; 4]>` defect the classifier already had to fix once.
// `skipGenericParams` below does it with bracket balancing instead.
const FN_HEADER_RE = /\bfn\s+([A-Za-z_][A-Za-z0-9_]*)\s*/g;

/**
 * If `text[i]` opens a generic parameter list, return the index just past its
 * closing `>`; otherwise return `i` unchanged. Returns -1 if the list never
 * closes.
 *
 * `->` is stepped over as a unit: a bound may contain a function type
 * (`fn f<F: Fn(u32) -> u32>(`), and counting that `>` as a closer would end
 * the list one bracket early.
 */
function skipGenericParams(text, i) {
  if (text[i] !== '<') return i;
  let depth = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '-' && text[i + 1] === '>') {
      i += 2;
      continue;
    }
    if (c === '<') depth++;
    else if (c === '>') {
      depth--;
      if (depth === 0) return i + 1;
    } else if (c === '{' || c === ';') return -1; // ran past the header
    i++;
  }
  return -1;
}

/**
 * Split `text` into top-level function definitions by brace-matching from
 * each `fn name(` header to the closing `}` of its body. Skips function
 * signatures with no body (trait declarations ending in `;`). Nested
 * functions are included in the outer function's body text (and are also
 * separately extracted as their own top-level entries when scanning
 * continues past them), which is conservative for the classifier: a
 * decode call physically inside an outer function's braces is attributed to
 * that outer function even if it lexically belongs to a nested closure.
 *
 * @param {string} text
 * @returns {Array<{ name: string, body: string, sig: string, start: number }>}
 */
export function extractFunctions(text) {
  const fns = [];
  FN_HEADER_RE.lastIndex = 0;
  let m;
  while ((m = FN_HEADER_RE.exec(text))) {
    const name = m[1];
    // Step over the generic parameter list, if any, then require the value
    // parameter list. Anything else after `fn name` is not a definition we can
    // parse, so skip it rather than mis-attributing a body to it.
    let i = skipGenericParams(text, FN_HEADER_RE.lastIndex);
    if (i === -1 || text[i] !== '(') continue;
    FN_HEADER_RE.lastIndex = i + 1;
    // Find the matching closing paren of the parameter list first, so a
    // `-> Result<T>` return type's angle brackets don't confuse brace
    // matching before the body even starts.
    let depth = 1;
    i++;
    while (i < text.length && depth > 0) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')') depth--;
      i++;
    }
    // Skip forward to the first `{` or `;` (return type / where-clause may
    // sit between the params and the body), ignoring anything inside `[...]`.
    // The bracket tracking is load-bearing, not defensive: an array return
    // type `-> Option<[f32; 4]>` contains a `;`, and stopping on it read all
    // three functions of `rust/processing/src/style/surface.rs` as bodyless
    // trait declarations, so the file classified as having zero functions.
    // Found by the classifier's own gate (scripts/check-refwalk-guards.mjs),
    // which fails when a file containing `fn` parses to none, rather than
    // reporting the file clean.
    let bracket = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === '[') bracket++;
      else if (c === ']') bracket--;
      else if (bracket === 0 && (c === '{' || c === ';')) break;
      i++;
    }
    if (text[i] !== '{') continue; // declaration only, no body
    const bodyStart = i;
    depth = 1;
    i++;
    while (i < text.length && depth > 0) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') depth--;
      i++;
    }
    const body = text.slice(bodyStart, i);
    // `sig` is the header text from the `fn` keyword up to the body's `{`,
    // kept because the guard scan must see `visited: &mut OperandPath` /
    // `depth: u32` PARAMETERS, not just statements in the body.
    const sig = text.slice(m.index, bodyStart);
    fns.push({ name, body, sig, start: m.index });
  }
  return fns;
}

/**
 * Extract the bodies of top-level `for`/`while`/`loop` constructs in `text`
 * (typically one function's body), by brace-matching from each loop
 * keyword's opening `{` to its closing `}`. A loop nested inside another
 * loop is extracted both as part of the outer loop's body text AND as its
 * own separate entry -- harmless for the classifier, whose chase-loop check
 * only cares whether the SHAPE occurs somewhere in the text, not which entry
 * it was found via.
 *
 * The opening `{` is located by scanning forward from the keyword, tracking
 * `()`/`[]` nesting depth so a `for x in v.iter().filter(|y| ...)` condition
 * doesn't stop early on a bracket, but NOT tracking `{}` depth in the
 * condition -- a `while let Some(Foo { field }) = ...` destructuring
 * pattern would defeat that. Not observed in rust/geometry/src's chase-loop
 * or bounded-loop call sites; worth naming as a residual gap.
 *
 * @param {string} text
 * @returns {string[]} loop body texts (braces excluded)
 */
export function extractLoopBodies(text) {
  const bodies = [];
  const re = /\b(for|while|loop)\b/g;
  while (re.exec(text)) {
    let i = re.lastIndex;
    let depth = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === '{' && depth <= 0) break;
      i++;
    }
    if (text[i] !== '{') continue;
    const bodyStart = i + 1;
    let braceDepth = 1;
    i++;
    while (i < text.length && braceDepth > 0) {
      if (text[i] === '{') braceDepth++;
      else if (text[i] === '}') braceDepth--;
      i++;
    }
    bodies.push(text.slice(bodyStart, i - 1));
  }
  return bodies;
}
