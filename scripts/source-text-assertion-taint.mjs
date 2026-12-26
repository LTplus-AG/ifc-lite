/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The taint half of scripts/source-text-assertion-detect.mjs: which names can
 * hold bytes read off the disk. The detector decides which predicates on those
 * names are findings; its docblock explains why the analysis is one flat,
 * deliberately over-eager name set.
 */
import ts from 'typescript';
import { callsImportedModule } from './source-text-assertion-import-receiver.mjs';
import {
  boundNames, callbackCandidates, calleeName, functionName,
  parameterNames, returnedExpressions, valueIdentifiers, walk,
} from './source-text-assertion-ast.mjs';

/**
 * The taint source: a disk read, however the call is qualified. This used to be
 * a regex matched against a blanked view of the text, which is why it had to
 * also decide `fs.readFileSync` and `await fsp.readFile` for itself. The tree
 * answers that, so the two NAMES are the whole rule.
 */
export const READ_NAMES = new Set(['readFileSync', 'readFile']);

/** TRUE when the subtree PERFORMS a read, however the call is qualified. */
export function performsRead(node) {
  let found = false;
  walk(node, (n) => {
    if (found || !ts.isCallExpression(n)) return;
    const name = calleeName(n.expression);
    if (name && READ_NAMES.has(name)) found = true;
  });
  return found;
}

/**
 * Every name that can hold, or return, bytes that came off the disk.
 *
 * One flat set, no scoping, deliberately over-eager — unchanged in shape from
 * the scanning version, because none of its rules were about syntax the regexes
 * got wrong. What changed is where each rule reads its input: a parameter list
 * comes from `fn.parameters` rather than from `[^()]*`, an argument list from
 * `call.arguments` rather than from a comma splitter, a receiver from
 * `callee.expression` rather than from a backwards walk over balanced brackets.
 */
export function computeTainted(sourceFile) {
  const tainted = new Set(READ_NAMES);

  const bindings = [];      // { names: string[], init: Node }
  const functions = [];     // { node, name, params: string[][] }
  const calls = [];         // CallExpression
  const forOfs = [];        // ForOfStatement
  const identifierCount = new Set();

  walk(sourceFile, (n) => {
    if (ts.isIdentifier(n)) identifierCount.add(n.text);
    if (ts.isVariableDeclaration(n) && n.initializer)
      bindings.push({ names: boundNames(n.name), init: n.initializer });
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (ts.isIdentifier(n.left) || ts.isObjectLiteralExpression(n.left) || ts.isArrayLiteralExpression(n.left))
    )
      bindings.push({ names: [...valueIdentifiers(n.left)], init: n.right });
    // `isFunctionLike` also matches TYPE-level nodes — the `(text: string) =>
    // string` inside a parameter annotation. Their names bind nothing at
    // runtime, so registering them can only ADD names to the set, and this
    // analysis is deliberately over-eager: over-tainting makes the gate
    // stricter, and narrowing it is the direction that goes quiet.
    if (ts.isFunctionLike(n) && n.parameters)
      functions.push({ node: n, name: functionName(n), params: parameterNames(n) });
    if (ts.isCallExpression(n)) calls.push(n);
    if (ts.isForOfStatement(n)) forOfs.push(n);
  });

  // Keyed by name, and a LIST per name: two helpers can share one (a shadowed
  // inner `read`, a method and a free function). Keeping only the last would
  // drop the other's parameters from taint, which is the silent direction.
  const byName = new Map();
  for (const fn of functions) {
    if (!fn.name) continue;
    if (!byName.has(fn.name)) byName.set(fn.name, []);
    byName.get(fn.name).push(fn);
  }

  /**
   * TRUE when `node` yields bytes off the disk — either because it PERFORMS a
   * read, or because it refers to a name already known to hold one. The two
   * arms are why this is not called `refersToTainted`: the first answers a
   * question about the expression itself, not about the `tainted` set.
   */
  const carriesFileBytes = (node) => {
    if (!node) return false;
    if (performsRead(node)) return true;
    for (const name of valueIdentifiers(node)) if (tainted.has(name)) return true;
    return false;
  };

  const taintAll = (namesPerParam) => {
    for (const names of namesPerParam) for (const n of names) tainted.add(n);
  };

  // Every name this loop can add is an identifier that appears in the file, and
  // every productive pass adds at least one, so the count of distinct
  // identifiers bounds the passes. A fixed cap was reachable — bindings
  // declared in reverse order resolve one link per pass — and a
  // `bindings.length + functions.length` cap was worse, because neither term
  // counts for-of names or callback parameters.
  const maxPasses = identifierCount.size + 2;
  for (let pass = 0; pass < maxPasses; pass++) {
    const before = tainted.size;

    for (const b of bindings) if (carriesFileBytes(b.init)) for (const n of b.names) tainted.add(n);

    // A helper that RETURNS file bytes taints its own name, so both
    // `readSource(f).includes(x)` and `const s = readSource(f)` are seen.
    for (const fn of functions) {
      if (!fn.name || tainted.has(fn.name)) continue;
      if (returnedExpressions(fn.node).some(carriesFileBytes)) tainted.add(fn.name);
    }

    for (const call of calls) {
      const args = call.arguments;

      // FAIL CLOSED on flow this analysis cannot follow. When file bytes are
      // handed to a callee it cannot name — `mutators[key](real[key])`, or
      // anything returned by a call — the value lands in a parameter no lexical
      // rule can identify, and the honest answer is "undecidable", not "clean".
      // Undecidable resolves to tainting every parameter in the file, so
      // coverage degrades toward MORE flagging rather than less. Named callees
      // and plain dotted ones are followed or ignored precisely and never reach
      // here. An optional call is still a call: `check?.(source)` is the same
      // shape and used to slip past on two characters.
      if (calleeName(call.expression) === null && args.some(carriesFileBytes)) {
        for (const fn of functions) taintAll(fn.params);
        continue;
      }

      // A tainted argument taints the parameter it lands in.
      const named = byName.get(calleeName(call.expression));
      if (named && !callsImportedModule(call.expression))
        for (const fn of named)
          args.forEach((arg, idx) => {
            if (idx < fn.params.length && carriesFileBytes(arg))
              for (const n of fn.params[idx]) tainted.add(n);
          });

      // An ITERATION CALLBACK receives the bytes one ELEMENT at a time, so no
      // tainted NAME ever appears inside it. `source.split('\n').some((line) =>
      // line.includes(needle))` reads the file and asserts on its text, and the
      // detector saw a predicate applied to `line`, a parameter it believed was
      // clean. Taint flows from the RECEIVER to the callback's parameters — for
      // `.filter`, `.map`, `.every`, `.forEach`, `.find` and every other method,
      // since nothing here needs to know which one it is.
      //
      // The parameters come from `fn.parameters`, which is what closes gap 3 of
      // #3174: the regex captured a parameter list with `[^()]*` and could not
      // cross the nested parens of `(line = pad(1)) =>`, so that callback's
      // body read as clean in both the arrow and the `function` spelling.
      if (!ts.isPropertyAccessExpression(call.expression)) continue;
      if (!carriesFileBytes(call.expression.expression)) continue;
      for (const rawArg of args) {
        // ANYWHERE inside the argument, not just at its root. The scanning
        // version matched arrows and `function` expressions wherever they sat
        // in the argument TEXT, so testing only the root node was a REGRESSION
        // into the one direction this gate must never move -- measured against
        // main on `((line) => …)`, `… as any`, `… satisfies unknown`,
        // `(function (line) {…})`, `flag ? (line) => … : other`,
        // `cb || ((line) => …)`, `(noop(), (line) => …)`,
        // `...[(line) => …]` and `wrapCb((line) => …)`, all of which main
        // flagged and the root-only test did not. Reported by Codex on #3177.
        walk(rawArg, (n) => {
          if (ts.isFunctionLike(n) && n.parameters) taintAll(parameterNames(n));
        });
        // A HOISTED callback is passed by name, so its parameters are declared
        // somewhere else entirely: `.some(hit)` with `const hit = (line) => …`.
        // Resolved through the operators that SELECT a callback, so
        // `.some(flag ? hit : other)` reaches `hit` -- a hole main had too.
        for (const candidate of callbackCandidates(rawArg))
          if (ts.isIdentifier(candidate))
            for (const fn of byName.get(candidate.text) ?? []) taintAll(fn.params);
      }
    }

    // `for (const line of source.split('\n'))` binds the ELEMENT, and no
    // assignment appears, so a binding rule cannot see it.
    //
    // Deliberately narrow to a SPLIT of tainted text. Tainting on
    // `carriesFileBytes` alone also catches `for (const file of files)` where
    // the elements are PATHS, not contents — previously measured as 4 false hits in the retired toolbar parity test,
    // because a list of paths is tainted too. Nothing
    // in the SYNTAX separates a tainted array of lines from a tainted array of
    // filenames, which is why parsing does not close this and the rule still
    // takes only the `.split(` it can prove. `for (const line of lines)` with
    // the split bound to a name first stays uncovered, on purpose (#3174).
    for (const loop of forOfs) {
      const iterable = loop.expression;
      let splits = false;
      walk(iterable, (n) => {
        if (ts.isCallExpression(n) && calleeName(n.expression) === 'split') splits = true;
      });
      if (!splits || !carriesFileBytes(iterable)) continue;
      if (ts.isVariableDeclarationList(loop.initializer))
        for (const d of loop.initializer.declarations) for (const n of boundNames(d.name)) tainted.add(n);
    }

    if (tainted.size === before) break;
  }
  return tainted;
}
