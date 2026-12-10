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
 * prefixes out as `startsWith(<ref>, '…') || startsWith(<ref>, '…')`, and
 * test.yml also runs on a `push` to `queue/**` (QUEUE_PUSH_EXPRESSION);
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

/**
 * The queue bot's own namespace (`QUEUE_REF_PREFIXES[1]`), exactly, for TRUST
 * decisions about a `push` run: its `head_branch` is the pushed branch. Never
 * enough alone: the run's actor must also be the queue-bot App (`QUEUE_BOT_LOGIN`).
 * `queue-build/**` (the bot's staging namespace) is not a queue ref.
 */
export const isQueueBotRef = (ref) => String(ref ?? '').startsWith(QUEUE_REF_PREFIXES[1]);

/** The full ref a `push` to a queue-bot branch carries (`github.ref`, `GITHUB_REF`). */
export const QUEUE_PUSH_REF_PREFIX = `refs/heads/${QUEUE_REF_PREFIXES[1]}`;

/**
 * A `push` run on a `queue/**` ref (test.yml runs those only with
 * QUEUE_REF_CI=on). Case-insensitive like Actions' `startsWith`, so the lane
 * script and QUEUE_PUSH_EXPRESSION agree. A lane choice only, never trust.
 */
export const isQueuePush = (event, ref) => event === 'push' && String(ref ?? '').toLowerCase().startsWith(QUEUE_PUSH_REF_PREFIX);

/** The GitHub expression for isQueuePush. */
export const QUEUE_PUSH_EXPRESSION = `(github.event_name == 'push' && startsWith(github.ref, '${QUEUE_PUSH_REF_PREFIX}'))`;

/** The GitHub expression for "`refExpr` is a queue ref", e.g. `github.head_ref`. */
export const queueRefExpression = (refExpr) =>
  '(' + QUEUE_REF_PREFIXES.map((p) => `startsWith(${refExpr}, '${p}')`).join(' || ') + ')';

/** test.yml's fallback for "this run is a batch": a queue head ref on a PR, or a queue push. */
export const BATCH_REF_EXPRESSION = `(${queueRefExpression('github.head_ref')} || ${QUEUE_PUSH_EXPRESSION})`;

/** The repository variable holding the queue-bot App's login; unset trusts no queue push. */
export const QUEUE_BOT_LOGIN_VAR = 'QUEUE_BOT_LOGIN';

/**
 * `raw` as a login to trust, or null. Only an App login (`name[bot]`): a person's
 * login cannot end in `[bot]`, so a mistyped variable can never trust a human.
 */
export const queueBotLogin = (raw) => (typeof raw === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]*\[bot\]$/.test(raw) ? raw : null);

/**
 * A run the queue bot itself pushed: a `push` on `queue/**` that the queue-bot
 * login both started and triggered. The ref name alone proves nothing (anyone
 * with write access could push one before the `queue/**` ruleset is applied).
 */
export const isQueueBotPushRun = (run, rawLogin) => {
  const login = queueBotLogin(rawLogin);
  return login !== null && run?.event === 'push' && isQueueBotRef(run.head_branch) && run.actor?.login === login && run.triggering_actor?.login === login;
};
