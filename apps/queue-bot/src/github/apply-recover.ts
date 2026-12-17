/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What to do with an action that was in flight when the Worker stopped (a
 * redeploy, an eviction, a crash): the journal says `started`, nothing says
 * how it ended. The rule per kind:
 *
 * - `mergeEntry`: never resent blindly. Read the PR. Merged with the tested
 *   tree on the expected parent: record the merge. Still open at the tested
 *   head with `main` unmoved: the merge never landed, so it is resent once
 *   through the normal path (which re-checks `main` and the head first).
 *   Anything else: pause and page.
 * - `buildBatch`: delete whatever the half-finished build left under the
 *   staging and test prefixes, then build again from scratch.
 * - `rerunFailed` / reply `comment` (`inReplyTo !== null`): not repeated; recorded as done.
 * - `label` removals (`remove.length > 0`): not repeated (a second DELETE could remove a hold re-applied after restart),
 *   and reported as `failed` (outcome unverified) so a confirming reply never falsely claims the PR was released.
 * - Everything else is idempotent or harmless to repeat (deleting a ref,
 *   cancelling a discarded batch's runs, posting a `Queue` check, recording
 *   an event), so it runs again. An eject
 *   or alert comment can at worst appear twice.
 */

import { executeAction, type ExecuteContext } from './apply.js';
import type { ApplyOutcome, PreparedAction } from './apply-types.js';
import { deleteBranchRef, DEFAULT_STAGING_REF_PREFIX } from './tree-builder.js';

interface PullState {
  state: 'open' | 'closed';
  merged: boolean;
  merge_commit_sha: string | null;
  head: { sha: string };
}

export async function recoverAction(p: PreparedAction, ctx: ExecuteContext): Promise<ApplyOutcome> {
  const a = p.action;
  if (a.kind === 'rerunFailed') return { status: 'done', detail: `rerun of run ${a.runId} was in flight at restart; not repeated` };
  if (a.kind === 'comment' && a.inReplyTo !== null) return { status: 'done', detail: `reply to ${a.inReplyTo} was in flight at restart; not repeated` };
  if (a.kind === 'label' && a.remove.length > 0) return { status: 'failed', detail: `label removal on #${a.pr} was in flight at restart; outcome unverified` };
  if (a.kind === 'buildBatch') {
    const staging = `${ctx.stagingPrefix ?? DEFAULT_STAGING_REF_PREFIX}${a.batchId}`;
    for (const ref of [staging, a.ref]) await deleteBranchRef(ctx.client, ctx.repo, ref).catch(() => 'absent');
    return executeAction(p, ctx);
  }
  if (a.kind !== 'mergeEntry' || !('expectedBaseSha' in p)) return executeAction(p, ctx);

  const api = `/repos/${ctx.repo.owner}/${ctx.repo.repo}`;
  const pause = (reason: string): ApplyOutcome => ({
    status: 'failed',
    detail: reason,
    haltMerges: true,
    effects: [{ kind: 'pause', cause: 'merge-unknown', reason }],
    facts: [{ kind: 'merge', pr: a.pr, headSha: a.headSha, batchId: a.batchId, mergeSha: null, outcome: 'unknown', detail: reason }],
  });
  let pull: PullState;
  let mainSha: string;
  try {
    pull = (await ctx.client.get<PullState>(`${api}/pulls/${a.pr}`, { cache: false })).data;
    mainSha = (await ctx.client.get<{ object: { sha: string } }>(`${api}/git/ref/heads/main`, { cache: false })).data.object.sha;
  } catch (error) {
    return pause(`merge of #${a.pr} was in flight at restart and its state cannot be read: ${(error as Error).message}`);
  }

  if (pull.merged && pull.merge_commit_sha) {
    const sha = pull.merge_commit_sha;
    try {
      const commit = (await ctx.client.get<{ tree: { sha: string }; parents: Array<{ sha: string }> }>(`${api}/git/commits/${sha}`)).data;
      const parents = commit.parents.map((x) => x.sha);
      if (commit.tree.sha === a.expectTree && parents.length === 1 && parents[0] === p.expectedBaseSha && mainSha === sha) {
        return {
          status: 'done',
          detail: `merge of #${a.pr} had landed before the restart (${sha.slice(0, 7)}); recorded`,
          effects: [{ kind: 'merge', batchId: a.batchId, pr: a.pr, mergeSha: sha }],
          facts: [{ kind: 'merge', pr: a.pr, headSha: a.headSha, batchId: a.batchId, mergeSha: sha, outcome: 'merged', detail: 'recovered after restart' }],
        };
      }
    } catch (error) {
      return pause(`merge of #${a.pr} landed before the restart but cannot be verified: ${(error as Error).message}`);
    }
    return pause(`merge of #${a.pr} landed before the restart but main is not the tested tree on the expected parent`);
  }
  if (pull.state === 'open' && pull.head.sha === a.headSha && mainSha === p.expectedBaseSha) {
    // Not merged and nothing moved: the request never took effect. The normal path re-checks both before sending.
    return executeAction(p, ctx);
  }
  return pause(`merge of #${a.pr} was in flight at restart and the PR or main changed (state ${pull.state}, main ${mainSha.slice(0, 7)})`);
}
