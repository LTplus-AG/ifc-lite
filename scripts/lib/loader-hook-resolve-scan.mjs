/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How `check-loader-hook-specifier-match.mjs` finds a loader hook and takes it
 * apart: the marker that makes a file a hook, the `resolve` declaration, the
 * brace-balanced body, the top-level string consts, each `if (...)` with the
 * statement it guards, and the pass-through shape. All of it is lexical and
 * runs over the blanked views from `loader-hook-blank.mjs`.
 */

/**
 * The marker that says "this file implements loader hooks": the third parameter
 * Node passes to a `resolve` hook. Naming that parameter is how a hook is a
 * hook, so this is structural rather than a remembered filename pattern — a hook
 * added under a new name, in a new package, is covered on the day it is written.
 */
export const HOOK_MARKER = 'nextResolve';

/**
 * The marker must appear as real CODE — as a parameter or a call — not merely as
 * text. Built with `new RegExp` rather than written as a literal so this file's
 * own source does not contain the pattern it searches for; the same reason the
 * scan runs over a string-blanked view. Without both, this guard reports itself
 * and every test that embeds a hook's source as a fixture.
 */
export const HOOK_USE = new RegExp(String.raw`\b${HOOK_MARKER}\b\s*[(,)]`);

/** Delimit the brace-balanced body that starts at the `{` at or after `from`. */
export function bodyAt(clean, from) {
  const open = clean.indexOf('{', from);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < clean.length; i += 1) {
    if (clean[i] === '{') depth += 1;
    else if (clean[i] === '}') {
      depth -= 1;
      if (depth === 0) return { start: open, end: i + 1, text: clean.slice(open, i + 1) };
    }
  }
  return null;
}

/** `function resolve(a, b, c) {` and `const resolve = async (a, b, c) => {`, exported or not. */
export const RESOLVE_DECL =
  /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+resolve\s*\(([^)]*)\)\s*\{|(?:^|\n)\s*(?:export\s+)?(?:const|let|var)\s+resolve\s*=\s*(?:async\s+)?\(([^)]*)\)\s*=>\s*\{/g;

/** Top-level `const NAME = 'literal';` — how `specifier === TARGET` is resolved to text. */
export function stringConsts(clean) {
  const map = new Map();
  const re = /(?:^|\n)\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(['"])((?:\\.|(?!\2).)*)\2\s*;/g;
  for (const m of clean.matchAll(re)) map.set(m[1], m[3]);
  return map;
}

/**
 * The statement the `if` guards, starting at `from`: a brace-balanced block, or
 * everything up to the first depth-zero `;`. Read from the string-INTACT view,
 * so a `;` inside a string literal can truncate it — which only ever makes the
 * text fail `isPassThrough` below, i.e. errs toward not flagging.
 */
function consequentAt(text, from) {
  let i = from;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (text[i] === '{') {
    let depth = 0;
    for (let j = i; j < text.length; j += 1) {
      if (text[j] === '{') depth += 1;
      else if (text[j] === '}') {
        depth -= 1;
        if (depth === 0) return text.slice(i, j + 1);
      }
    }
    return text.slice(i);
  }
  let depth = 0;
  for (let j = i; j < text.length; j += 1) {
    const ch = text[j];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ';' && depth === 0) return text.slice(i, j + 1);
  }
  return text.slice(i);
}

/**
 * Every `if (...)` inside a body: its condition, and the statement it guards.
 *
 * The consequent is needed because a NEGATED equality's sense depends on what
 * the branch does, not on the operator — see `isPassThrough`.
 */
export function ifConditions(bodyText) {
  const conditions = [];
  for (const m of bodyText.matchAll(/\bif\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    for (let i = open; i < bodyText.length; i += 1) {
      if (bodyText[i] === '(') depth += 1;
      else if (bodyText[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          conditions.push({
            condition: bodyText.slice(open + 1, i),
            consequent: consequentAt(bodyText, i + 1),
          });
          break;
        }
      }
    }
  }
  return conditions;
}

/**
 * Is this consequent a bare PASS-THROUGH — `return nextResolve(specifier,
 * context);`, block-wrapped or not, and nothing else?
 *
 * This is what makes an early return an early return. `if (specifier !==
 * ALIASED) return nextResolve(...)` hands every OTHER specifier straight on, so
 * the hook's real work sits BELOW the guard and runs only when the specifier IS
 * the aliased one — which never happens. `if (specifier !== ALIASED) { …wrap
 * here… }` puts the work on the branch that always runs and is not dead at all.
 * One operator, opposite verdicts; the consequent is what separates them.
 *
 * Built from `HOOK_MARKER` rather than written out, for the same reason
 * `HOOK_USE` is: this file must not contain the pattern it searches for.
 */
const PASS_THROUGH = new RegExp(
  String.raw`^\{?\s*return\s+(?:await\s+)?${HOOK_MARKER}\s*\([^()]*\)\s*;?\s*\}?$`,
);
export function isPassThrough(consequent) {
  return PASS_THROUGH.test(consequent.replace(/\s+/g, ' ').trim());
}
