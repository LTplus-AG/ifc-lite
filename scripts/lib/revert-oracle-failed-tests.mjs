/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The changed tests that fail on the branch as it stands, before any revert.
 *
 * Such a file blocks the verdict even when another changed file is a valid
 * witness. The witness proves that ITS file observes the change; it says
 * nothing about a test that is red with the change in place. PR #15985 was
 * reported OBSERVED with 2 of 16 tests red in one of its two changed files.
 *
 * Only an assertion failure counts. An all-skipped file (#4109) or a missing
 * runner executed nothing, so it neither certifies nor contradicts a witness.
 *
 * OWNERSHIP. Only a failure in the changed file itself blocks; one in a file
 * the branch did not change must not. `attributed` cannot decide this: it is
 * false for the whole run as soon as a second file ran, also when the changed
 * file is the red one. So ownership is read per failure:
 *   - vitest treats the path as a substring filter, so `src/a.test.ts` also
 *     runs `legacy/src/a.test.ts`. Each FAIL line names its file; that file
 *     must be the changed one. Without any FAIL line, the changed file must be
 *     the only file listed.
 *   - Playwright treats it as a pattern. The report names each test's file and
 *     the parser keeps the changed spec's failures only.
 *   - cargo runs one integration target or one module's tests; pytest and
 *     node --test run one exact path; a typecheck result is `assertion-failure`
 *     only for diagnostics in the changed file. Their failures are its own.
 * A failure that cannot be tied to the changed file does not block.
 */

import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

/** Names listed per run before the rest is only counted. */
const MAX_NAMES = 20;

/** Names of the tests a runner reported as failed, as that runner prints them. */
export function failedTestNames(family, text) {
  const all = (pattern) => [...text.matchAll(pattern)].map((match) => match[1].trim());
  if (family === 'cargo') return unique(all(/^test (.+?) \.\.\. FAILED\r?$/gm));
  if (family === 'vitest') return unique(all(/^[ \t]*FAIL[ \t]+(.+?)\r?$/gm));
  if (family === 'python') return unique(all(/^FAILED (.+?::.+?)\r?$/gm).map(pytestNodeId));
  if (family === 'node-test') return unique(nodeTestNames(text));
  return [];
}

/** The node id of `<id> - <detail>`. A parameter id may itself contain ` - `, inside its brackets. */
function pytestNodeId(line) {
  let depth = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '[') depth += 1;
    else if (line[i] === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && line.startsWith(' - ', i)) return line.slice(0, i);
  }
  // An id with an unmatched `[`: its own closing bracket ends it.
  const end = depth > 0 ? line.indexOf('] - ') : -1;
  return end === -1 ? line : line.slice(0, end + 1);
}

/** Failing TAP points, without a suite that is red only because a child is. */
function nodeTestNames(text) {
  const names = [];
  const point = /^([ \t]*)not ok \d+ - (.*?)\r?\n(?:\1 {2}---\r?\n([\s\S]*?)^\1 {2}\.\.\.[ \t]*\r?$)?/gm;
  for (const [, , title, details] of text.matchAll(point)) {
    // An expected failure is reported `not ok` but does not fail the run.
    if (/(?<!\\)# (?:TODO|SKIP)\b/i.test(title)) continue;
    if (/^\s*failureType: 'subtestsFailed'/m.test(details ?? '')) continue;
    names.push(title.replace(/\\([\\#])/g, '$1').trim());
  }
  return names;
}

const unique = (names) => [...new Set(names)];

const canonical = (path) => (existsSync(path) ? realpathSync.native(path) : path);

/**
 * The failures of `run` that belong to the plan's changed file (see OWNERSHIP),
 * or null when it has none. An empty list is a red file with no readable names.
 */
export function ownFailures(plan, run) {
  if (run?.kind !== 'assertion-failure') return null;
  const names = run.failedTests ?? [];
  if (plan.typecheck) return names;
  if (plan.browser) return names.length > 0 ? names : null;
  if (plan.runner?.family === 'cargo') return plan.integrationTarget || plan.moduleFilter ? names : null;
  if (plan.runner?.family !== 'vitest') return names;
  const changed = canonical(resolve(plan.dir, plan.relFiles?.[0] ?? plan.file));
  const isChanged = (file) => canonical(resolve(plan.dir, file)) === changed;
  if (names.length === 0) return run.executionFiles?.length === 1 && isChanged(run.executionFiles[0]) ? names : null;
  // `|project| path > suite > test`; the label is there only with `projects`.
  const own = names.filter((name) => isChanged(name.replace(/^\|[^|]+\|[ \t]+/, '').split(' > ')[0]));
  return own.length > 0 ? own : null;
}

function describeRun({ file, features, baseline }) {
  const where = features?.length ? `${file} [features: ${features.join(', ')}]` : file;
  const names = baseline.failedTests?.length ? baseline.failedTests : baseline.evidence ?? [];
  const more = names.length > MAX_NAMES ? `, and ${names.length - MAX_NAMES} more` : '';
  // The counts cover every file that ran, so an unattributed run shows only its own failures.
  const counts = baseline.attributed ? `${baseline.passed ?? '?'} passed, ${baseline.failed ?? '?'} failed` : `${baseline.failedTests.length || 'some'} failed`;
  return `${where} (${counts})`
    + (names.length ? `: ${names.slice(0, MAX_NAMES).join(', ')}${more}` : '');
}

/** The blocking reason for the red files among `runs`, or null when none is red. */
export function failingBaseline(runs) {
  const red = runs.filter((entry) => entry.baseline?.failsOwnFile);
  if (red.length === 0) return null;
  return {
    reason: `changed test file(s) fail on this branch before any revert: ${red.map(describeRun).join('; ')}.`,
    advice: 'Make these tests pass first. A witness in another changed file does not make up for a test that is red on the branch.',
    failingTests: red.map(({ file, runKey, baseline }) => ({ file, runKey, tests: baseline.failedTests })),
  };
}
