/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Is this file a presentation channel, and does it still route?" -- the
 * classifier half of `scripts/check-isolate-expansion-routing.mjs` (#3338).
 *
 * Pure: a repo-relative path and the file's source in, a verdict out. The gate
 * keeps what needs the repo: walking the tree, holding the candidate count to
 * CANDIDATE_FLOOR, printing failures, choosing an exit code. The gate's file
 * header carries the LIMITATIONS this classifier inherits.
 */

import {
  ROUTING_MARKERS,
  actionCallPattern,
  unroutedCallSites,
} from './presentation-channel-call-sites.mjs';
import {
  POLICED_ACTIONS,
  REQUIRES_ROUTING_MARKER,
  NO_MARKER_REQUIRED,
  EXEMPT_ACTIONS,
} from './presentation-channel-allowlist.mjs';

/** A call to the visibility slice's `isolateEntities` action: `isolateEntities(`,
 *  `state.isolateEntities(`, or the optional-call form `...isolateEntities?.(`. */
export const CALL_PATTERN = /\bisolateEntities\s*\?{0,1}\.{0,1}\s*\(/;

/**
 * A call to `setIsolatedEntities(`, the visibility slice's OTHER raw-id
 * isolation actuator. `isolateEntities` TOGGLES a same-set channel;
 * `setIsolatedEntities` ASSIGNS it -- used by every channel that must not
 * self-cancel on a re-run (an embed URL param applied once, a preview that
 * re-syncs on every change, a BCF viewpoint, a clash/IDS focus). Both take a
 * bare id collection with no expansion, and both blank the viewport the same
 * way on a geometry-less assembly id (#2531/#2532's failure mode) -- a
 * gate that only watched `isolateEntities` let a channel dodge it for free
 * simply by picking this sibling action, which is exactly how
 * `apps/viewer-embed/src/components/useEmbedUrlParams.ts` (#3338) went
 * unnoticed: `grep -c "isolateEntities("` on that file is 0.
 */
export const SET_ISOLATED_CALL_PATTERN = /\bsetIsolatedEntities\s*\?{0,1}\.{0,1}\s*\(/;

/** The store actions this gate treats as "raw isolation" -- see
 *  `CALL_PATTERN` and `SET_ISOLATED_CALL_PATTERN`. Exported so a future
 *  third sibling action can be found by grepping for this list's use. */
export const RAW_ISOLATION_ACTIONS = ['isolateEntities', 'setIsolatedEntities'];

/**
 * A binding of either raw-isolation action (`RAW_ISOLATION_ACTIONS`) to a
 * LOCAL NAME via object destructuring -- `const { isolateEntities } =
 * useViewerStore()` or, critically, the aliased form `const {
 * isolateEntities: applyIsolation } = useViewerStore()`. The aliased form
 * defeats `CALL_PATTERN`/`SET_ISOLATED_CALL_PATTERN`: every call site
 * afterwards reads `applyIsolation(ids)`, never the literal action name, so
 * a file that only destructures-and-renames was previously invisible to
 * this gate -- not even counted toward `candidateCount`. Any destructuring
 * of either key, aliased or not, is treated as a candidate signal on its own
 * (deliberately not narrowed to "and the alias is later called": tracking a
 * dynamic alias through the rest of the file is a data-flow problem this
 * regex-based gate cannot do reliably, and a live binding to either action
 * is itself the thing worth a reviewer's eyes -- false positives here are
 * safe, false negatives are the whole failure mode this exists to close).
 *
 * Originally anchored to `const { ... } =` only. Widened (adversarial
 * self-review of this gate, issue #3338) after noticing the anchor missed
 * two shapes that rename or rebind an action just as effectively:
 *   - `let`/`var`, or no declaration keyword at all -- a destructuring
 *     REASSIGNMENT (`({ isolateEntities } = something)`) uses no keyword,
 *     and nothing about the bypass requires `const`.
 *   - destructuring in FUNCTION PARAMETER position -- `function
 *     onIsolate({ isolateEntities: apply }: VisibilitySlice) { apply(ids) }`
 *     binds a local alias the same way a `const` destructure does, but the
 *     brace is followed by `)` or a type annotation, never `=`.
 * The pattern below drops the keyword requirement and accepts the brace
 * being followed by `=`, `)`, or `:` (a nested destructure target, or a
 * parameter's type annotation), while still requiring `[^{}]` instead of
 * `[^}]` so it cannot cross into an unrelated outer scope (e.g. an
 * `interface { isolateEntities: (ids: number[]) => void; ...many fields... }`
 * declaration, which has no closing `}` anywhere near this one field).
 */
export const ALIAS_DESTRUCTURE_PATTERN =
  /\{[^{}]*\b(?:isolateEntities|setIsolatedEntities)\b[^{}]*\}\s*[=):]/;

/**
 * A PLAIN (non-destructured) rebinding of either raw-isolation action to a
 * local name via member access -- `const apply = state.isolateEntities;`
 * or `const apply = store.getState().setIsolatedEntities;` -- followed
 * later by `apply(ids)`. This defeats both `CALL_PATTERN`/
 * `SET_ISOLATED_CALL_PATTERN` (no literal `isolateEntities(` remains) AND
 * `ALIAS_DESTRUCTURE_PATTERN` (no `{ }` destructuring syntax at all), so a
 * new channel written this way was invisible to every earlier version of
 * this gate. Matches the property-access form immediately after `=`,
 * regardless of what precedes the property name; a false positive (e.g.
 * assigning the function without ever calling it) is safe for the same
 * reason `ALIAS_DESTRUCTURE_PATTERN`'s false positives are.
 */
export const PROPERTY_ALIAS_PATTERN =
  /=\s*[\w$]+(?:\([^()]*\))?(?:\??\.[\w$]+(?:\([^()]*\))?)*\.(?:isolateEntities|setIsolatedEntities)\b/;

/**
 * A `NO_MARKER_REQUIRED` reason below this length is treated as a stub, not
 * a justification -- e.g. `['some/File.tsx', 'x']`. This used to be checked
 * ONLY by this gate's own test file (`reason.length > 20`, an assertion
 * about the two entries that happened to exist when the test was written),
 * which is not a rule: nothing stopped a THIRD entry with a one-character
 * reason from passing CI, because `classifyFile` itself never looked at the
 * string. Enforcing it here, in the classifier, means a junk entry fails the
 * gate on its own rather than depending on a reviewer -- or a future test
 * author -- to notice.
 */
export const MIN_ALLOWLIST_REASON_LENGTH = 20;

/** @param {unknown} reason */
export function isSufficientAllowlistReason(reason) {
  return typeof reason === 'string' && reason.trim().length > MIN_ALLOWLIST_REASON_LENGTH;
}

/**
 * Strip line comments (`//` to end of line), block comments (`/*` to `*​/`),
 * and single/double/backtick string-literal bodies out of `content`, so the
 * patterns above run against something closer to executable code than raw
 * text. Every removed character is replaced with a space (a removed newline
 * stays a newline) so positions and line numbers are unaffected -- nothing
 * here currently reports a line number, but nothing should have to change if
 * something later does.
 *
 * This closes a demonstrated false GREEN: `ROUTING_MARKERS` and `CALL_PATTERN`
 * are plain regexes over raw source (see LIMITATIONS in the gate's header), so
 * a call-shaped fragment inside a comment
 * (`// cameraCallbacks.resolveHighlightIds(ids)`) or a string literal
 * (`"resolveHighlightIds(ids)"`) previously satisfied them exactly as well as
 * a real call -- meaning a routing call commented out mid-refactor, or quoted
 * in a log message, read as "still routed". This
 * gate's whole premise is that a false negative here is the failure mode it
 * exists to close (see the gate's header), so this is intentionally NOT a
 * full lexer/parser -- it is a single left-to-right scan with three states
 * (line comment, block comment, string), and it is honest about what that
 * naive scan does not handle:
 *   - A regex literal containing a quote or `//`/`/*` sequence (e.g.
 *     `/["/]/`) is not distinguished from a string or comment start -- its
 *     quote or slash characters can desync the scan for the rest of the
 *     file. Not observed in the scanned tree.
 *   - Escaped-quote handling is a single backslash lookback (`\"` inside a
 *     string skips the quote), not a parity count -- a string ending in an
 *     even run of backslashes before its closing quote (`"a\\\\"`, a literal
 *     backslash followed by a real close) is handled correctly, but this was
 *     verified by construction, not by tracking backslash-run parity, so an
 *     unusual escape sequence could still mislead it.
 *   - A `${...}` interpolation inside a template literal is stripped along
 *     with the rest of the backtick span -- a call that legitimately lives
 *     inside an interpolation (`` `${resolveHighlightIds(ids)}` ``) is
 *     treated the same as a call inside dead text and will not be seen as a
 *     routing call. Not observed in the scanned tree; a channel routing
 *     ONLY this way would need a comment-visible, non-interpolated call
 *     elsewhere, or a NO_MARKER_REQUIRED entry.
 *
 * @param {string} content
 * @returns {string}
 */
export function stripCommentsAndStrings(content) {
  let out = '';
  const n = content.length;
  let i = 0;
  while (i < n) {
    const ch = content[i];
    const next = content[i + 1];
    if (ch === '/' && next === '/') {
      let j = i;
      while (j < n && content[j] !== '\n') j++;
      out += ' '.repeat(j - i);
      i = j;
      continue;
    }
    if (ch === '/' && next === '*') {
      let j = i + 2;
      while (j < n && !(content[j] === '*' && content[j + 1] === '/')) j++;
      j = Math.min(j + 2, n);
      for (let k = i; k < j; k++) out += content[k] === '\n' ? '\n' : ' ';
      i = j;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      let j = i + 1;
      while (j < n && content[j] !== quote) {
        j += content[j] === '\\' && j + 1 < n ? 2 : 1;
      }
      j = Math.min(j + 1, n);
      for (let k = i; k < j; k++) out += content[k] === '\n' ? '\n' : ' ';
      i = j;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Classify one file's content against the two allowlists. Pure -- no fs, no
 * process -- so the test file can exercise it against synthetic fixtures.
 *
 * @param {string} relPath repo-relative, forward-slashed path
 * @param {string} content file source text
 * @returns {{ isCandidate: boolean, ok: boolean, reason?: string }}
 */
export function classifyFile(relPath, content) {
  const code = stripCommentsAndStrings(content);
  const unrouted = unroutedCallSites(code);
  const callsPolicedAction = POLICED_ACTIONS.some(({ name }) => actionCallPattern(name).test(code));
  if (
    !callsPolicedAction &&
    !ALIAS_DESTRUCTURE_PATTERN.test(code) &&
    !PROPERTY_ALIAS_PATTERN.test(code)
  ) {
    return { isCandidate: false, ok: true };
  }
  if (NO_MARKER_REQUIRED.has(relPath)) {
    const reason = NO_MARKER_REQUIRED.get(relPath);
    if (!isSufficientAllowlistReason(reason)) {
      return {
        isCandidate: true,
        ok: false,
        reason:
          `NO_MARKER_REQUIRED entry for ${relPath} in ` +
          'scripts/lib/presentation-channel-allowlist.mjs carries no reviewable reason ' +
          `(got ${JSON.stringify(reason)}) -- exempting a channel from routing without a real ` +
          'justification is exactly what this allowlist exists to prevent. Write a reason ' +
          `longer than ${MIN_ALLOWLIST_REASON_LENGTH} characters explaining why this file does ` +
          'not need cameraCallbacks.resolveHighlightIds / expandToGeometryBearingIds / ' +
          'expandFilterRowsThroughAggregation.',
      };
    }
    return { isCandidate: true, ok: true, reason };
  }
  if (REQUIRES_ROUTING_MARKER.has(relPath)) {
    const exempt = EXEMPT_ACTIONS.get(relPath);
    const offenders = [];
    for (const site of unrouted) {
      const reason = exempt?.get(site.action);
      if (reason !== undefined) {
        if (!isSufficientAllowlistReason(reason)) {
          return {
            isCandidate: true,
            ok: false,
            reason:
              `EXEMPT_ACTIONS entry ${relPath} -> ${site.action} carries no reviewable reason ` +
              `(got ${JSON.stringify(reason)}).`,
          };
        }
        continue;
      }
      offenders.push(site);
    }
    // An ALIASED binding (`const { isolateEntities: apply } = ...; apply(ids)`)
    // has no literal call site for `unroutedCallSites` to find, so per-call-site
    // analysis is blind to it. Keep the old file-level question for exactly
    // that case rather than letting the tighter check open a hole: a known
    // channel that binds an action under another name must still show SOME
    // routing call in the file.
    const aliasBound = ALIAS_DESTRUCTURE_PATTERN.test(code) || PROPERTY_ALIAS_PATTERN.test(code);
    if (offenders.length === 0 && aliasBound && !ROUTING_MARKERS.test(code)) {
      return {
        isCandidate: true,
        ok: false,
        reason:
          'binds a policed action to a local alias (destructured or by member access) and ' +
          'contains no routing call anywhere in the file. An aliased call has no literal call ' +
          'site to check per-site, so this known channel falls back to the file-level question ' +
          'and fails it -- it appears to have lost its assembly-expansion routing.',
      };
    }
    if (offenders.length === 0) return { isCandidate: true, ok: true };
    return {
      isCandidate: true,
      ok: false,
      reason:
        `${offenders.length} call site(s) actuate a policed channel without routing through a ` +
        'resolver: ' +
        offenders.map((o) => `${o.action}(${o.arg})`).join(', ') +
        '. Routing is checked PER CALL SITE, not per file, so another routed call elsewhere in ' +
        'this file does not cover these. Wrap the argument in resolvePresentationIds / ' +
        'resolvePresentationColorMap (or assign it from one), or add the action to ' +
        'EXEMPT_ACTIONS for this path with a reason a reviewer can check.',
    };
  }
  return {
    isCandidate: true,
    ok: false,
    reason:
      `calls a policed presentation action (${POLICED_ACTIONS.map((a) => a.name).join(' / ')}) -- ` +
      'or binds one via destructuring -- and is not in either allowlist ' +
      '(REQUIRES_ROUTING_MARKER / NO_MARKER_REQUIRED) in ' +
      'scripts/lib/presentation-channel-allowlist.mjs -- this looks like a NEW ' +
      'selection/isolation/hide/colour channel (issue #3338: "expansion is one call site every ' +
      'channel must remember to use"). Either route it through resolvePresentationIds the way ' +
      'LensPanel/PropertiesPanel/SearchModal.filter/the embed bridge do, and add it to ' +
      'REQUIRES_ROUTING_MARKER, or -- if it genuinely does not need expansion -- add it to ' +
      'NO_MARKER_REQUIRED with a reason a reviewer can check.',
  };
}
