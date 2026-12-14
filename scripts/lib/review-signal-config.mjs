/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reads and validates `scripts/pr-review-signal.config.json` for
 * `scripts/check-pr-review-signal.mjs`. No field it checks is defaulted: a
 * missing or malformed one is a named `ReviewSignalError`, because an empty
 * list or a guessed severity would let the gate pass over input it never
 * examined. `excludeJobKeys` and `forkLanesAreAdvisory` are not checked here.
 */

import { existsSync, readFileSync } from 'node:fs';

import { ReviewSignalError, STALE_REVIEW_POLICIES } from './pr-review-signal.mjs';

/** @param {string} path */
export function readConfig(path) {
  if (!existsSync(path)) {
    throw new ReviewSignalError(
      'NO_CONFIG',
      `Config \`${path}\` is missing. A missing phrase list is NOT an empty phrase list: an ` +
        'empty list would pass over every rollup, which is the shape this gate rejects.',
    );
  }
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new ReviewSignalError('BAD_CONFIG', `Config \`${path}\` is not valid JSON: ${err.message}`);
  }
  if (!Array.isArray(cfg.reviewers) || cfg.reviewers.length === 0) {
    throw new ReviewSignalError(
      'BAD_CONFIG',
      `\`reviewers\` in \`${path}\` must be a non-empty array. With no reviewers, part 2 examines ` +
        'nothing and reports success.',
    );
  }
  if (!Array.isArray(cfg.phrases) || cfg.phrases.length === 0) {
    throw new ReviewSignalError(
      'BAD_CONFIG',
      `\`phrases\` in \`${path}\` must be a non-empty array. With no phrases, part 2 examines ` +
        'nothing and reports success.',
    );
  }
  if (cfg.reviewVerdictSeverity !== 'fail' && cfg.reviewVerdictSeverity !== 'warn') {
    throw new ReviewSignalError(
      'BAD_CONFIG',
      `\`reviewVerdictSeverity\` in \`${path}\` must be "fail" or "warn"; found ` +
        `${JSON.stringify(cfg.reviewVerdictSeverity)}. It is not defaulted on purpose: a typo ` +
        'silently downgrading a gate to advisory is the failure this whole file is about.',
    );
  }
  if (!STALE_REVIEW_POLICIES.has(cfg.staleReviewPolicy)) {
    throw new ReviewSignalError(
      'BAD_CONFIG',
      `\`staleReviewPolicy\` in \`${path}\` must be one of ` +
        `${[...STALE_REVIEW_POLICIES].map((p) => `"${p}"`).join(', ')}; found ` +
        `${JSON.stringify(cfg.staleReviewPolicy)}. Like \`reviewVerdictSeverity\` it is not ` +
        'defaulted on purpose: an unrecognised value quietly selecting the narrowest rule is a ' +
        'downgrade nobody would notice, and part 3 is the half whose scoping is still a policy ' +
        'call.',
    );
  }
  if (cfg.staleReviewSeverity !== 'fail' && cfg.staleReviewSeverity !== 'warn') {
    throw new ReviewSignalError(
      'BAD_CONFIG',
      `\`staleReviewSeverity\` in \`${path}\` must be "fail" or "warn"; found ` +
        `${JSON.stringify(cfg.staleReviewSeverity)}.`,
    );
  }
  if (!Array.isArray(cfg.reviewAuthors) || cfg.reviewAuthors.length === 0) {
    throw new ReviewSignalError(
      'EMPTY_REVIEW_AUTHORS',
      `\`reviewAuthors\` in \`${path}\` must be a non-empty array. Every policy except ` +
        '"all-authors" scopes staleness to it, and an empty identity list examines nothing and ' +
        'reports success.',
    );
  }
  for (const a of cfg.reviewAuthors) {
    // BOTH halves are required, and `context` is required even under the
    // policies that do not read it: a `reviewAuthors` entry that is silently
    // inert under `claimed-verdict` is how the default rule quietly stops
    // covering a reviewer somebody thought they had configured.
    if (typeof a?.login !== 'string' || a.login.trim() === '') {
      throw new ReviewSignalError(
        'BAD_CONFIG',
        `Every \`reviewAuthors\` entry needs a non-empty \`login\`; found ${JSON.stringify(a)}.`,
      );
    }
    if (typeof a?.context !== 'string' || a.context.trim() === '') {
      throw new ReviewSignalError(
        'BAD_CONFIG',
        `\`reviewAuthors\` entry \`${a.login}\` needs a non-empty \`context\`: the review author ` +
          'login and the check context are different identity spaces (`coderabbitai[bot]` vs ' +
          '`CodeRabbit`), and the default policy needs both.',
      );
    }
  }
  for (const p of cfg.phrases) {
    if (typeof p?.startsWith !== 'string' || p.startsWith.trim() === '') {
      throw new ReviewSignalError(
        'BAD_CONFIG',
        `Every phrase needs a non-empty \`startsWith\`; found ${JSON.stringify(p)}.`,
      );
    }
    if (typeof p?.means !== 'string' || p.means.trim() === '') {
      throw new ReviewSignalError(
        'BAD_CONFIG',
        `Phrase \`${p.startsWith}\` has no \`means\`. A phrase that fails a PR has to say what it ` +
          'means, or the failure is unactionable.',
      );
    }
  }
  return cfg;
}
