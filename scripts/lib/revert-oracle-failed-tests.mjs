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
 */

/** Names listed per run before the rest is only counted. */
const MAX_NAMES = 20;

/** Names of the tests a runner reported as failed, as that runner prints them. */
export function failedTestNames(family, text) {
  const all = (pattern) => [...text.matchAll(pattern)].map((match) => match[1].trim());
  if (family === 'cargo') return unique(all(/^test (.+?) \.\.\. FAILED\r?$/gm));
  if (family === 'vitest') return unique(all(/^[ \t]*FAIL[ \t]+(.+?)\r?$/gm));
  if (family === 'python') return unique(all(/^FAILED (\S+?::.+?)(?: - .*)?\r?$/gm));
  if (family === 'node-test') return unique(nodeTestNames(text));
  return [];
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

/** Is this measurement a changed test that ran and failed an assertion? */
export const failedAssertion = (run) => run?.kind === 'assertion-failure';

function describeRun({ file, features, baseline }) {
  const where = features?.length ? `${file} [features: ${features.join(', ')}]` : file;
  const names = baseline.failedTests?.length ? baseline.failedTests : baseline.evidence ?? [];
  const more = names.length > MAX_NAMES ? `, and ${names.length - MAX_NAMES} more` : '';
  return `${where} (${baseline.passed ?? '?'} passed, ${baseline.failed ?? '?'} failed)`
    + (names.length ? `: ${names.slice(0, MAX_NAMES).join(', ')}${more}` : '');
}

/** The blocking reason for the red files among `runs`, or null when none is red. */
export function failingBaseline(runs) {
  const red = runs.filter((entry) => failedAssertion(entry.baseline));
  if (red.length === 0) return null;
  return {
    reason: `changed test file(s) fail on this branch before any revert: ${red.map(describeRun).join('; ')}.`,
    advice: 'Make these tests pass first. A witness in another changed file does not make up for a test that is red on the branch.',
    failingTests: red.map(({ file, runKey, baseline }) => ({ file, runKey, tests: baseline.failedTests ?? [] })),
  };
}
