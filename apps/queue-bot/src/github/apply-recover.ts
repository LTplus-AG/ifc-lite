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
 *   head with `main` unmoved: the merge never landed, so ordinary single PRs can be resent once
 *   through the normal path (which re-checks `main` and the head first).
 *   Anything else: pause and page.
 * - `buildBatch`: delete whatever the half-finished build left under the
 *   staging and test prefixes, then build again from scratch.
 * - `rerunFailed`: not repeated; recorded as done.
 * - reply `comment` (`inReplyTo !== null`): read the target's comments first; if the reply already landed, record done without repeating; if confirmed absent, send it; if unreadable, fail retryably so recovery re-checks next tick without duplicating or dropping `pendingReplies`.
 * - `label` removals (`remove.length > 0`): not repeated (a second DELETE could remove a hold re-applied after restart),
 *   and reported as `failed` (outcome unverified) so a confirming reply never falsely claims the PR was released.
 * - Everything else is idempotent or harmless to repeat (deleting a ref,
 *   cancelling a discarded batch's runs, posting a `Queue` check, recording
 *   an event), so it runs again. An eject
 *   or alert comment can at worst appear twice.
 */

import type { Millis } from '../core/world.js';
import { TRAIN_HEAD_PREFIX } from '../core/order.js';
import { BOT_COMMENT_MARKER, executeAction, type ExecuteContext } from './apply.js';
import type { ApplyOutcome, PreparedAction } from './apply-types.js';
import { GitHubApiError, isTokenAcquisitionError } from './errors.js';
import { linkRel } from './http-util.js';
import { deleteBranchRef, DEFAULT_STAGING_REF_PREFIX } from './tree-builder.js';

const MAX_RECOVERY_COMMENT_PAGES = 10;
const REPLY_RECOVERY_FLOOR_MS = 15 * 60_000;

interface RestRecoveryComment {
  id?: number;
  body?: string | null;
  created_at?: string;
  user?: { login?: string; type?: string } | null;
}

const normalizeBot = (login: string): string => login.trim().toLowerCase().replace(/\[bot\]$/, '');

function isBotReplyAuthor(user: RestRecoveryComment['user'], botLogin: string | undefined): boolean {
  if (!user || typeof user.login !== 'string' || user.type !== 'Bot') return false;
  if (typeof botLogin === 'string' && botLogin.trim().length > 0) return normalizeBot(user.login) === normalizeBot(botLogin);
  return true;
}

function commentMatchesReply(
  c: RestRecoveryComment,
  expectedBody: string,
  hasUniqueTag: boolean,
  inReplyTo: number,
  startedAt: Millis | undefined,
  botLogin: string | undefined,
): boolean {
  if (c.body !== expectedBody || !isBotReplyAuthor(c.user, botLogin)) return false;
  if (hasUniqueTag) return true;
  if (startedAt === undefined || typeof c.id !== 'number' || c.id <= inReplyTo) return false;
  const at = typeof c.created_at === 'string' ? Date.parse(c.created_at) : Number.NaN;
  return Number.isFinite(at) && at >= Math.floor(startedAt / 1_000) * 1_000;
}

type ReplyCheckResult =
  | { kind: 'found' }
  | { kind: 'absent' }
  | { kind: 'missing-issue' }
  | { kind: 'unread'; resumeUrl?: string; matchedIds?: number[] };

async function checkReplyPosted(
  ctx: ExecuteContext,
  api: string,
  issue: number,
  expectedBody: string,
  inReplyTo: number,
): Promise<ReplyCheckResult> {
  const hasUniqueTag = expectedBody.includes(`<!-- queue-bot:reply-to=${inReplyTo} -->`);
  const floor = ctx.journalStartedAt !== undefined
    ? hasUniqueTag ? ctx.journalStartedAt - REPLY_RECOVERY_FLOOR_MS : Math.floor(ctx.journalStartedAt / 1_000) * 1_000
    : null;
  const needed = hasUniqueTag ? 1 : (ctx.priorSameReplyCount ?? 0) + 1;
  const matchedIds = new Set<number>(hasUniqueTag ? [] : (ctx.recoveryMatchedIds ?? []));
  const unreadProgress = (nextUrl?: string): ReplyCheckResult => ({
    kind: 'unread',
    ...(nextUrl ? { resumeUrl: nextUrl } : {}),
    ...(!hasUniqueTag && matchedIds.size > 0 ? { matchedIds: [...matchedIds] } : {}),
  });
  const scanPage = (data: unknown): 'found' | 'older' | 'continue' | 'unread' => {
    if (!Array.isArray(data)) return 'unread';
    for (let i = data.length - 1; i >= 0; i--) {
      const item = data[i] as RestRecoveryComment | null;
      if (item === null || typeof item !== 'object') return 'unread';
      if (commentMatchesReply(item, expectedBody, hasUniqueTag, inReplyTo, ctx.journalStartedAt, ctx.botLogin)) {
        if (hasUniqueTag) return 'found';
        matchedIds.add(item.id!);
        if (matchedIds.size >= needed) return 'found';
      }
    }
    if (floor !== null && data.length > 0) {
      const oldest = (data[0] as RestRecoveryComment).created_at;
      const at = typeof oldest === 'string' ? Date.parse(oldest) : Number.NaN;
      if (Number.isFinite(at) && at < floor) return 'older';
    }
    return 'continue';
  };
  let resumeUrl = ctx.recoveryResumeUrl;
  try {
    let url = resumeUrl;
    if (!url) {
      const first = await ctx.client.get<RestRecoveryComment[]>(`${api}/issues/${issue}/comments`, { query: { per_page: 100 }, cache: false, retry: false });
      const firstLink = first.headers.get('link');
      const last = linkRel(firstLink, 'last', ctx.client.baseUrl);
      if (!last && linkRel(firstLink, 'next', ctx.client.baseUrl)) return unreadProgress();
      if (!last) {
        const hit = scanPage(first.data);
        return hit === 'unread' ? unreadProgress() : hit === 'found' ? { kind: 'found' } : { kind: 'absent' };
      }
      url = last;
    }
    const resumed = ctx.recoveryResumeUrl !== undefined;
    for (let read = 1; url && read <= MAX_RECOVERY_COMMENT_PAGES; read++) {
      const page = await ctx.client.get<RestRecoveryComment[]>(url, { cache: false, retry: false });
      const link = page.headers.get('link');
      if (!resumed && read === 1 && linkRel(link, 'next', ctx.client.baseUrl)) return unreadProgress();
      const hit = scanPage(page.data);
      if (hit === 'found') return { kind: 'found' };
      if (hit === 'unread') return unreadProgress(resumeUrl);
      if (hit === 'older') return { kind: 'absent' };
      url = linkRel(link, 'prev', ctx.client.baseUrl);
      resumeUrl = url;
    }
    return url ? unreadProgress(url) : { kind: 'absent' };
  } catch (error) {
    if (error instanceof GitHubApiError && (error.status === 404 || error.status === 410) && !isTokenAcquisitionError(error)) return { kind: 'missing-issue' };
    /* swallow-ok: unread comments leave recovery retryable so an in-flight reply is neither duplicated nor dropped */
    return unreadProgress(resumeUrl);
  }
}

interface PullState {
  state: 'open' | 'closed';
  merged: boolean;
  merge_commit_sha: string | null;
  head: { sha: string; ref?: string };
  draft?: boolean;
  labels?: Array<{ name?: string } | null>;
}

export async function recoverAction(p: PreparedAction, ctx: ExecuteContext): Promise<ApplyOutcome> {
  const a = p.action;
  if (a.kind === 'rerunFailed') return { status: 'done', detail: `rerun of run ${a.runId} was in flight at restart; not repeated` };
  if (a.kind === 'comment' && a.inReplyTo !== null) {
    const issue = a.target === 'control' ? ctx.controlIssue : a.target;
    if (issue <= 0) return { status: 'skipped', detail: 'reply to the control issue skipped: none configured' };
    const api = `/repos/${ctx.repo.owner}/${ctx.repo.repo}`;
    const state = await checkReplyPosted(ctx, api, issue, `${BOT_COMMENT_MARKER}\n${a.body}`, a.inReplyTo);
    if (state.kind === 'found') return { status: 'done', detail: `reply to ${a.inReplyTo} already posted before restart; not repeated` };
    if (state.kind === 'absent') {
      await ctx.beforeReplyPost?.();
      return executeAction(p, ctx);
    }
    if (state.kind === 'missing-issue') return { status: 'failed', detail: `reply to ${a.inReplyTo} could not be verified: #${issue} not found` };
    return {
      status: 'failed',
      retryable: true,
      ...(state.resumeUrl ? { recoveryResumeUrl: state.resumeUrl } : {}),
      ...(state.matchedIds ? { recoveryMatchedIds: state.matchedIds } : {}),
      detail: `reply to ${a.inReplyTo} was in flight at restart and its delivery could not be verified`,
    };
  }
  if (a.kind === 'label' && a.remove.length > 0) return { status: 'failed', outcomeUnknown: true, detail: `label removal on #${a.pr} was in flight at restart; outcome unverified` };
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
    const heldOrDraft =
      ctx.holdLabel === undefined ||
      pull.draft === true ||
      pull.labels?.some((l) => l?.name === ctx.holdLabel) === true ||
      (pull.labels !== undefined && pull.labels.length >= 100);
    // Legacy journals have no freshness evidence. Only fresh planning can
    // bind a release status to this head and base, even on a worker restart.
    const needsPlanning = !pull.head.ref || pull.head.ref.startsWith(TRAIN_HEAD_PREFIX);
    if (needsPlanning || heldOrDraft || ctx.deferMultiPrMerge) {
      return { status: 'skipped', retryable: true, detail: `merge of #${a.pr} did not land before restart; deferred to fresh planning` };
    }
    // Not merged and nothing moved: the request never took effect. `mergeEntry` re-checks draft/hold/truncation on its final PR read (#13786).
    return executeAction(p, ctx);
  }
  return pause(`merge of #${a.pr} was in flight at restart and the PR or main changed (state ${pull.state}, main ${mainSha.slice(0, 7)})`);
}
