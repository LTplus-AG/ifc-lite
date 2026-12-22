/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The quick repo-wide checks scripts/ci-viewer-select.mjs runs before it spends
 * its budget on the reached files. Those are taken nearest first, so the budget
 * nearly always dropped these checks (#14586: three failures in one week that
 * only a full run caught).
 *
 * A test belongs here when both hold:
 *   - REPO-WIDE: it checks all of the viewer's source, strings or store against
 *     one rule or list, so a PR can break it from anywhere in the viewer;
 *   - FAST: at most 10 s in apps/viewer/test-durations.json, which
 *     scripts/ci-viewer-select.test.mjs checks.
 * A test of one feature does not belong here, however fast.
 */
export const ALWAYS_RUN = [
  'apps/viewer/src/i18n/catalogue-problems.test.ts',
  'apps/viewer/src/i18n/german-glossary.test.ts',
  'apps/viewer/src/i18n/product-name.test.ts',
  'apps/viewer/src/lib/tours/anchors.contract.test.ts',
  'apps/viewer/src/store/teardown-registry.test.ts',
];

/** Areas none of the checks above reads. A path not listed here counts as unknown. */
const CANNOT_REACH =
  /^(?:\.changeset|\.github|docs|licenses|rust|scripts|tests)\/|^apps\/(?!viewer\/)|^Cargo\.(?:toml|lock)$|^[^/]+\.md$/;

/**
 * Whether a PR runs the checks. It does when it reaches a viewer test, touches
 * the viewer, or changes a file whose reach is unknown (the lockfile, a config,
 * a new directory). Only a PR known not to affect them skips them: it would pay
 * the whole install for nothing.
 *
 * @param {{ path: string, class: string }[]} rows  `classifyChanges` rows
 * @param {number} reached  viewer test files the PR reaches
 */
export function runsAlwaysList(rows, reached) {
  return reached > 0 || rows.some((r) => r.path.startsWith('apps/viewer/') || (r.class === 'unmapped' && !CANNOT_REACH.test(r.path)));
}
