/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { matchesAny } from '../core/glob.js';
import { WORKFLOW_PATHS } from '../core/readiness.js';
import type { PrState, QueuePolicy } from '../core/world.js';
import type { GitHubClient } from './client.js';

export interface WorkflowApprovalAnchor {
  commentId: number;
  atHeadSha: string;
  comparison?: { headSha: string; unchanged: boolean };
}

type CompareWorkflows = (approved: string, head: string) => Promise<boolean | undefined>;

const MAX_WORKFLOW_COMPARES_PER_TICK = 8;
/** Requests left untouched by optional reads (workflow compares, REST label provenance) and run reads for the tick's queue actions. */
export const QUEUE_ACTION_REQUEST_RESERVE = 10;

/** Called after required reads so optional comparisons leave room for queue actions. */
export function workflowComparisonBudget(client: GitHubClient, api: string): CompareWorkflows {
  let remaining = MAX_WORKFLOW_COMPARES_PER_TICK;
  return async (approved, head) => {
    if (remaining === 0 || client.remainingBudget <= QUEUE_ACTION_REQUEST_RESERVE) return undefined;
    remaining--;
    return workflowsUnchanged(client, api, approved, head);
  };
}

type Anchors = Record<string, { workflowApproval?: WorkflowApprovalAnchor }>;

/**
 * Stores each PR's approval anchor in `heads`. A PR with a comment read as null keeps its prior
 * anchor without binding it: its approval is unknown this tick, not gone (#13700).
 */
export async function carryWorkflowApprovals(
  compare: CompareWorkflows,
  prs: readonly PrState[],
  policy: QueuePolicy,
  o: { prior: Anchors | undefined; heads: Anchors; unreadComments: ReadonlySet<number> },
): Promise<void> {
  for (const pr of prs) {
    const key = String(pr.number);
    const prior = o.prior?.[key]?.workflowApproval;
    const anchor = o.unreadComments.has(pr.number) ? prior : await carryWorkflowApproval(compare, pr, policy, prior);
    if (anchor) o.heads[key].workflowApproval = anchor;
  }
}

/** Keep the original approved SHA while the same maintainer comment is visible. */
export async function carryWorkflowApproval(
  compare: CompareWorkflows,
  pr: PrState,
  policy: QueuePolicy,
  prior: WorkflowApprovalAnchor | undefined,
): Promise<WorkflowApprovalAnchor | undefined> {
  const approval = pr.workflowApproval;
  if (!approval || approval.commentId == null || approval.grokRun !== null ||
      !policy.maintainers.some((login) => login.toLowerCase() === approval.by.toLowerCase())) return undefined;
  if (approval.atHeadSha === pr.headSha) {
    return { commentId: approval.commentId, atHeadSha: pr.headSha };
  }
  if (prior?.commentId !== approval.commentId) return undefined;
  if (policy.readiness.workflowChanges === 'allow' || !pr.changesFiles.some(isWorkflowPath)) return prior;

  if (prior.atHeadSha === pr.headSha) {
    pr.workflowApproval = { ...approval, atHeadSha: prior.atHeadSha };
    return prior;
  }
  const unchanged = prior.comparison?.headSha === pr.headSha
    ? prior.comparison.unchanged
    : await compare(prior.atHeadSha, pr.headSha);
  if (unchanged === undefined) return prior;
  if (unchanged) {
    pr.workflowApproval = { ...approval, atHeadSha: prior.atHeadSha, verifiedHeadSha: pr.headSha };
  }
  return { ...prior, comparison: { headSha: pr.headSha, unchanged } };
}

function isWorkflowPath(path: string): boolean {
  return matchesAny(path, WORKFLOW_PATHS);
}

interface ComparedFile {
  filename?: unknown;
  previous_filename?: unknown;
  status?: unknown;
}

async function workflowsUnchanged(client: GitHubClient, api: string, approved: string, head: string): Promise<boolean> {
  try {
    // GitHub compares against the merge base. Only a descendant gives an
    // approved-to-current diff. At the 300-file cap the list may be incomplete.
    const { data } = await client.get<{ merge_base_commit?: { sha?: string }; files?: ComparedFile[] }>(
      `${api}/compare/${approved}...${head}`, { retry: false },
    );
    return data.merge_base_commit?.sha === approved && Array.isArray(data.files) && data.files.length < 300 &&
      data.files.every((file) =>
        typeof file.status === 'string' && typeof file.filename === 'string' && file.filename.length > 0 && !isWorkflowPath(file.filename) &&
        (file.previous_filename === undefined ? file.status !== 'renamed' :
          typeof file.previous_filename === 'string' && file.previous_filename.length > 0 && !isWorkflowPath(file.previous_filename)),
      );
  } catch (error) {
    console.warn(`queue-bot: could not compare workflow approval at ${approved} to ${head}: ${String(error)}`);
    return false;
  }
}
