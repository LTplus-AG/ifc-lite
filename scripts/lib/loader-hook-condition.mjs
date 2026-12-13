/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The condition analysis for `check-loader-hook-specifier-match.mjs`: which
 * `if (...)` arms of a `resolve` hook tsconfig `paths` make dead. The gate's
 * header has the incidents and the measurements this rests on, and what the
 * check cannot see.
 *
 * THE RULE, and its exact scope: for every `resolve` hook found, the gate
 * collects the `if (...)` conditions in its body (`ifConditions` in
 * `loader-hook-resolve-scan.mjs`) and, per condition, this module finds
 *
 *   - BARE targets  — a comparison against the specifier parameter whose other
 *                  side is a string with no URI scheme (`specifier === '@/x'`,
 *                  or `specifier === TARGET` where `TARGET` is a top-level
 *                  string const), collected with its SENSE: `===` and `!==` are
 *                  both bare targets and mean opposite things. A scheme-carrying
 *                  literal (`'node:fs'`, `'file://…'`) is not a bare target:
 *                  Node does not rewrite those.
 *   - URL-CAPABLE signals — the condition tests something that survives
 *                  normalisation: a `.url` property, a regex `.test(`,
 *                  `.endsWith(`, `.includes(`, `.match(`, a `file://` literal,
 *                  or `pathToFileURL` / `fileURLToPath`.
 *
 * The one measured fact is asymmetric: an equality against an alias-covered
 * specifier can never be TRUE. Everything else is boolean algebra over it. So
 * each condition is evaluated in BOTH directions — can it still be true, can it
 * still be false — and the flag depends on which side of the branch the hook's
 * real work sits on:
 *
 *   - CANNOT BE TRUE  ⇒ the consequent never runs. Flagged.
 *   - CANNOT BE FALSE ⇒ everything BELOW the `if` never runs, which matters only
 *                       when the branch is a bare pass-through (`return
 *                       nextResolve(specifier, context);`). Flagged then, and
 *                       only then.
 *
 * That second case is the `!==` spelling, and it is the commoner hook shape of
 * the two — "not my specifier, hand it on":
 *
 *   `if (specifier !== ALIASED) return nextResolve(…)`  everything below is dead
 *   `if (specifier !== ALIASED) { …wrap here… }`        nothing is dead
 *
 * Same operator, same specifier, opposite verdicts. The OPERATOR does not decide
 * and the CONSEQUENT does, which is why only the canonical pass-through shape is
 * flagged: an always-taken branch that does the wrapping itself is a working
 * hook, and a gate that reds working hooks gets disabled.
 *
 * Both directions are computed over the condition's `||`/`&&`/`!` STRUCTURE, not
 * by scanning it flat, because the connectives do opposite things to a dead
 * equality:
 *
 *   `specifier === ALIASED || resolved.url.includes(X)`   matches via the right
 *   `specifier === ALIASED && resolved.url.includes(X)`   can NEVER match
 *
 * A flat scan clears both. An OR can be true when EITHER side can and false only
 * when BOTH can; an AND is the mirror; `!` swaps the two. A leaf can never be
 * true exactly when it is an equality against an alias-covered specifier with
 * nothing URL-capable in it, and never false exactly when it is the matching
 * inequality. That keeps the `&&` self-wrap guard the fixed hooks use
 * (`(specifier === TARGET || <url test>) && !context.parentURL?.startsWith(MARKER)`)
 * green while flagging the `&&` form that cannot fire — and it retires a false
 * positive an earlier revision had on `!(specifier === ALIASED)`, which reads as
 * a dead equality flat but is the negation of one, so it always holds.
 *
 * The URL-capable escape is what keeps the remedy green. That remedy is the one
 * both fixed hooks use: call `nextResolve` first and match the resolved URL,
 * keeping the specifier arm as an `||` IN THE SAME CONDITION for the older
 * async-only loader path. Alias coverage and the URL escape are both
 * load-bearing and both pinned by tests: alias coverage is what separates the
 * two incidents from `cesium`, in the `!==` direction as well as the `===` one.
 *
 * Note the rule is PER ARM, not per hook. A dead alias arm is not excused by a
 * URL-capable arm sitting beside it, because the hook still hangs on that one
 * specifier whatever its other arms match. That is affordable only because the
 * alias predicate is narrow: `vite-module-hooks-impl.mjs`'s bare `cesium` arm
 * and its `~icons/` prefix arm — both verified working, per the CI run in the
 * gate's header — are cleared on their own merits rather than by a per-hook
 * escape hatch.
 */

import { aliasCovers } from './loader-hook-tree.mjs';

/** A literal carrying a URI scheme (`node:fs`, `file://…`) is not rewritten by Node. */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

const URL_CAPABLE_SIGNALS = [
  { re: /\.url\b/, why: 'tests a resolved `.url`' },
  { re: /\.test\s*\(/, why: 'tests a regex' },
  { re: /\.endsWith\s*\(/, why: 'tests a suffix' },
  { re: /\.includes\s*\(/, why: 'tests a substring' },
  { re: /\.match\s*\(/, why: 'tests a regex' },
  { re: /file:\/\//, why: 'names a `file://` URL' },
  { re: /\b(?:pathToFileURL|fileURLToPath)\s*\(/, why: 'converts between path and URL' },
];

/**
 * Classify one `if (...)` condition: the bare-only match targets it contains,
 * split by the SENSE of the comparison, and the URL-capable signals it carries.
 *
 * `bare` holds equality targets (`specifier === ALIASED`), `bareNegated` holds
 * inequality targets (`specifier !== ALIASED`). The two are collected apart
 * because the mechanism makes an aliased equality permanently FALSE, which makes
 * the matching inequality permanently TRUE — dead in opposite directions, and
 * `analyze` needs to know which.
 *
 * The two operator patterns are disjoint by construction: `===?` cannot match at
 * the `!` of `!==`, and `!==?` requires it.
 */
export function classifyCondition(condition, specifierParam, consts) {
  const bare = [];
  const bareNegated = [];
  const ident = specifierParam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const operand = String.raw`(['"]((?:\\.|[^'"])*)['"]|[A-Za-z_$][\w$]*)`;
  const forms = [
    { into: bare, re: new RegExp(String.raw`\b${ident}\b\s*===?\s*${operand}`, 'g') },
    { into: bare, re: new RegExp(String.raw`${operand}\s*===?\s*\b${ident}\b`, 'g') },
    { into: bareNegated, re: new RegExp(String.raw`\b${ident}\b\s*!==?\s*${operand}`, 'g') },
    { into: bareNegated, re: new RegExp(String.raw`${operand}\s*!==?\s*\b${ident}\b`, 'g') },
  ];
  for (const { into, re } of forms) {
    for (const m of condition.matchAll(re)) {
      const raw = m[1];
      const text = raw.startsWith("'") || raw.startsWith('"') ? m[2] : consts.get(raw);
      // An identifier that is not a known top-level string const is a dynamic
      // target: neither flagged nor vouched for (limitation 3 in the gate's header).
      if (text === undefined) continue;
      if (HAS_SCHEME.test(text)) continue;
      into.push(text);
    }
  }
  const urlSignals = URL_CAPABLE_SIGNALS.filter((s) => s.re.test(condition)).map((s) => s.why);
  return { bare, bareNegated, urlSignals };
}

/**
 * Split `text` at its DEPTH-ZERO occurrences of `op` (`||` or `&&`), ignoring
 * anything inside parentheses, brackets, braces or a string/template literal.
 * Returns a single-element array when the operator does not appear at the top
 * level, so callers can treat "no split" and "leaf" identically.
 */
function splitTopLevel(text, op) {
  const parts = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth += 1; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth -= 1; continue; }
    if (depth === 0 && text.startsWith(op, i)) {
      parts.push(text.slice(start, i));
      i += op.length - 1;
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** `(...)` wrapping the WHOLE expression, so it can be recursed into. */
function unwrapParens(text) {
  let t = text.trim();
  while (t.startsWith('(') && t.endsWith(')') && splitTopLevel(t, '||').length === 1 && splitTopLevel(t, '&&').length === 1) {
    const inner = t.slice(1, -1).trim();
    // Only strip when the parens really are the outermost pair, i.e. the inner
    // text is itself balanced — `(a) && (b)` must not become `a) && (b`.
    let depth = 0;
    let balanced = true;
    for (const ch of inner) {
      if (ch === '(') depth += 1;
      else if (ch === ')') { depth -= 1; if (depth < 0) { balanced = false; break; } }
    }
    if (!balanced || depth !== 0) break;
    t = inner;
  }
  return t;
}

/** Does a top-level comparison operator appear in `text`? */
function hasTopLevelComparison(text) {
  return splitTopLevel(text, '==').length > 1 || splitTopLevel(text, '!=').length > 1;
}

/**
 * Can this condition still be TRUE, can it still be FALSE, and which
 * alias-covered targets are responsible?
 *
 * BOTH directions are needed, because a hook can park its real work on either
 * side of the branch and the mechanism kills only one of them:
 *
 *   `if (specifier === ALIASED) …`                the consequent never runs
 *   `if (specifier !== ALIASED) return next…`     everything BELOW never runs
 *
 * The equality against an alias-covered specifier is the single asymmetric fact
 * — measured, per the gate's header: it can never hold. Everything else follows from
 * ordinary boolean algebra, evaluated over the condition's STRUCTURE rather than
 * as one flat string, because `||` and `&&` do opposite things to a dead arm:
 *
 *   `specifier === ALIASED || resolved.url.includes(X)`  matches via the right
 *   `specifier === ALIASED && resolved.url.includes(X)`  can NEVER match
 *
 * A flat "does this condition mention anything URL-capable" test clears both,
 * which lets an `&&` chain hide exactly the dead arm this guard exists to find.
 * An OR can be true when EITHER side can and false only when BOTH can; an AND is
 * the mirror; `!` swaps the two. The `||` remedy both fixed hooks use therefore
 * stays green — its left half can never be true, its right half can — and
 * `specifier === 'cesium' && …` stays green too, because `cesium` is not
 * alias-covered and so is not dead in either direction.
 *
 * Deciding the FALSE direction is also what retires an old false positive:
 * `!(specifier === ALIASED)` reads as a dead equality to a flat scan, but the
 * negation of something that can never be true can always be true, so it is
 * live — which it is.
 */
export function analyze(condition, specifierParam, consts, aliasKeys) {
  const text = unwrapParens(condition);
  const UNKNOWN = { canBeTrue: true, canBeFalse: true, targets: [] };

  const ors = splitTopLevel(text, '||');
  if (ors.length > 1) {
    const parts = ors.map((p) => analyze(p, specifierParam, consts, aliasKeys));
    return {
      canBeTrue: parts.some((p) => p.canBeTrue),
      canBeFalse: parts.every((p) => p.canBeFalse),
      targets: parts.flatMap((p) => p.targets),
    };
  }

  const ands = splitTopLevel(text, '&&');
  if (ands.length > 1) {
    const parts = ands.map((p) => analyze(p, specifierParam, consts, aliasKeys));
    return {
      canBeTrue: parts.every((p) => p.canBeTrue),
      canBeFalse: parts.some((p) => p.canBeFalse),
      targets: parts.flatMap((p) => p.targets),
    };
  }

  // A leading `!` negates the WHOLE operand only when no comparison follows it
  // at the top level — `!x === y` parses as `(!x) === y`, so that shape is left
  // to the leaf classifier rather than mis-negated.
  if (text.startsWith('!') && !hasTopLevelComparison(text.slice(1))) {
    const inner = analyze(text.slice(1), specifierParam, consts, aliasKeys);
    return { canBeTrue: inner.canBeFalse, canBeFalse: inner.canBeTrue, targets: inner.targets };
  }

  const { bare, bareNegated, urlSignals } = classifyCondition(text, specifierParam, consts);
  // A leaf can carry both an equality and something URL-capable — through a
  // ternary or a nested call, the only shapes the `||`/`&&` split leaves whole.
  // `context.parentURL ? real.url.endsWith(X) : specifier === ALIASED` is live
  // via its consequent, so the URL signal clears the leaf.
  if (urlSignals.length > 0) return UNKNOWN;
  const covered = (targets) =>
    targets.map((target) => ({ target, key: aliasCovers(aliasKeys, target) })).filter((t) => t.key !== null);
  const deadEqualities = covered(bare);
  const deadInequalities = covered(bareNegated);
  // Both senses in one leaf means the leaf is some expression this does not
  // model. Claim nothing rather than pick one.
  if (deadEqualities.length > 0 && deadInequalities.length > 0) return UNKNOWN;
  if (deadEqualities.length > 0) return { canBeTrue: false, canBeFalse: true, targets: deadEqualities };
  if (deadInequalities.length > 0) return { canBeTrue: true, canBeFalse: false, targets: deadInequalities };
  return UNKNOWN;
}
