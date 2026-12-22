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
