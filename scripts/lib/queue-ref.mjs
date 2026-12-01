/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one list of branch-ref prefixes that mark a merge-queue batch.
 *
 * Mergify opens its batch drafts under `mergify/merge-queue/`; a self-built
 * queue bot pushes `queue/**` refs. CI treats both the same way (full lanes,
 * no review bots, no stale-base measurement). GitHub Actions expressions have
 * no regex, so the workflows under `.github/workflows` spell the same two
 * prefixes out as `startsWith(<ref>, '…') || startsWith(<ref>, '…')`;
 * `scripts/check-native-adapter-triggers.mjs` pins the test.yml shape and
 * `scripts/lib/queue-ref.test.mjs` pins that the workflows and this list agree.
 */
export const QUEUE_REF_PREFIXES = ['mergify/merge-queue/', 'queue/'];

/**
 * True for a head ref (or `refs/heads/…`-less branch name) that is a queue batch.
 * Case-insensitive on purpose: GitHub Actions' `startsWith` ignores case, so the
 * workflows already treat `Queue/x` as a batch, and the JS decision must agree.
 */
export const isQueueRef = (ref) => {
  const s = String(ref ?? '').toLowerCase();
  return QUEUE_REF_PREFIXES.some((p) => s.startsWith(p));
};

/**
 * Exactly Mergify's batch-draft prefix, for TRUST decisions (a run accepted as
 * evidence). The self-built queue bot pushes `queue/**` refs and opens no PRs,
 * so a `pull_request` run from a `queue/` branch is a human PR, never a batch.
 * Lane choices may use the wider `isQueueRef` (wider only runs more CI).
 */
export const isMergifyBatchRef = (ref) => String(ref ?? '').startsWith(QUEUE_REF_PREFIXES[0]);

/** The GitHub expression for "`refExpr` is a queue ref", e.g. `github.head_ref`. */
export const queueRefExpression = (refExpr) =>
  '(' + QUEUE_REF_PREFIXES.map((p) => `startsWith(${refExpr}, '${p}')`).join(' || ') + ')';
