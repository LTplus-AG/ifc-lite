/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// A workflow's `on.pull_request` path trigger, split out of ci-path-coverage.mjs
// (module-size budget). Used by check-ci-path-coverage and check-sdk-canary-coverage.

/**
 * `on.pull_request.paths` for a workflow, or `null` when it has none (= all
 * paths). `pathsIgnore` is `on.pull_request.paths-ignore` the same way. It
 * excludes, so `paths: null` beside it still means "everything else".
 *
 * FAILS CLOSED ON SHAPES IT DOES NOT PARSE. `null` here means "this workflow
 * triggers on everything", which is the widest possible coverage claim -- so a
 * `paths:` block quietly parsed as absent is not a degraded answer, it is the
 * opposite answer, and it hides exactly the uncovered gate input this module
 * exists to find. Two shapes therefore throw rather than return:
 *
 *   - an INLINE list (`paths: ['rust/**']`). The block-scalar matcher requires
 *     an empty tail after the colon, so an inline list fell through to the
 *     "some other key" branch and left `paths` at `null`.
 *   - an UNQUOTED or otherwise unrecognised entry inside a block list. That one
 *     errs the safe way -- a short list under-claims coverage and over-reports
 *     violations -- but a finding derived from a silently truncated trigger
 *     list is noise a reader cannot distinguish from a real hole.
 */
export function parseWorkflowPrPaths(text) {
  const lines = text.split('\n');
  const onAt = lines.findIndex((l) => /^on:\s*$/.test(l));
  if (onAt === -1) return { triggersOnPr: false, paths: null, pathsIgnore: null };
  let inPr = false;
  let list = null;
  let paths = null;
  let pathsIgnore = null;
  for (let i = onAt + 1; i < lines.length; i += 1) {
    const raw = lines[i];
    if (/^\S/.test(raw)) break;
    if (/^\s*#/.test(raw)) continue;
    if (/^ {2}pull_request:\s*$/.test(raw)) {
      inPr = true;
      continue;
    }
    if (/^ {2}\S/.test(raw)) {
      inPr = false;
      list = null;
      continue;
    }
    if (!inPr) continue;
    const pathsKey = raw.match(/^ {4}(paths(?:-ignore)?):(.*)$/);
    if (pathsKey) {
      const tail = pathsKey[2].trim();
      if (tail !== '' && !tail.startsWith('#')) {
        throw new Error(
          `parseWorkflowPrPaths: on.pull_request.${pathsKey[1]} is written inline ` +
            `(${JSON.stringify(raw.trim())}). Only the block-list form is parsed, and reading ` +
            'this as "no path filter" would claim the workflow triggers on everything. ' +
            'Rewrite it as a block list, or teach this parser the inline form.',
        );
      }
      list = [];
      if (pathsKey[1] === 'paths-ignore') pathsIgnore = list;
      else paths = list;
      continue;
    }
    if (/^ {4}\S/.test(raw)) {
      list = null;
      continue;
    }
    if (list) {
      const trimmed = raw.trim();
      if (trimmed === '') continue;
      const entry = trimmed.match(/^-\s*'([^']+)'$/) || trimmed.match(/^-\s*"([^"]+)"$/);
      if (!entry) {
        throw new Error(
          `parseWorkflowPrPaths: unparseable entry in on.pull_request.paths: ` +
            `${JSON.stringify(trimmed)}. Dropping it silently would shorten the trigger list ` +
            'and turn a covered gate input into a reported violation.',
        );
      }
      // GitHub applies `paths:` in order and a `!` entry re-excludes; callers
      // test any-match, which would read the negation as coverage.
      if (list === paths && entry[1].startsWith('!')) {
        throw new Error(
          `parseWorkflowPrPaths: on.pull_request.paths has a negated entry (${entry[1]}). ` +
            'Order-dependent negation is not evaluated, so refusing rather than reading it as coverage.',
        );
      }
      list.push(entry[1]);
    }
  }
  return { triggersOnPr: inPrSeen(lines, onAt), paths, pathsIgnore };
}

function inPrSeen(lines, onAt) {
  for (let i = onAt + 1; i < lines.length; i += 1) {
    if (/^\S/.test(lines[i])) break;
    if (/^ {2}pull_request:/.test(lines[i])) return true;
  }
  return false;
}
