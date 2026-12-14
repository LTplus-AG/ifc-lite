/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The CI shortcut for a production diff no test could observe. Every
 * production file must fit the SAME one of two shapes:
 *
 * - VERSION-ONLY: the changesets release PR's manifest version bumps (see
 *   revert-oracle-version-bump.mjs for what counts and the false negative).
 * - COMMENT-ONLY: JS/TS or Rust comment edits, #4165 (see
 *   revert-oracle-comment-only.mjs for the line rules).
 */

import { isVersionOnlyManifestDiff, RUST_MAJOR_OFFSET_PATH } from './revert-oracle-version-bump.mjs';
import { isCommentOnlyDiff } from './revert-oracle-comment-only.mjs';

/**
 * @param {{ path: string }[]} production the classified production entries
 * @param {(path: string) => string} diffOf `git diff -U0 <merge-base> <head> -- <path>`
 * @param {(path: string) => { beforeText: string, afterText: string }} contentsOf
 *   complete merge-base and head text; read only for RUST_MAJOR_OFFSET_PATH
 * @returns {string | null} the NOT APPLICABLE message, or `null` when a test
 *   is owed. An empty production list is `null`: there is nothing to certify.
 */
export function unobservableDiffReason(production, diffOf, contentsOf) {
  if (production.length === 0) return null;
  if (production.every((e) => isVersionOnlyManifestDiff(e.path, diffOf(e.path), e.path === RUST_MAJOR_OFFSET_PATH ? contentsOf(e.path) : undefined))) {
    return 'every production file is a package.json/Cargo.toml/rust-major-offset.json version-only bump ' +
      '(release PR shape); nothing a test could observe.';
  }
  if (production.every((e) => isCommentOnlyDiff(e.path, diffOf(e.path)))) {
    return 'every production file\'s diff is comment-only (no code changed); ' +
      'nothing a test could observe.';
  }
  return null;
}
