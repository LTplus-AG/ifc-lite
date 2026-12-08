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
  verifiedHeadSha?: string;
}

/** Keep the original approved SHA while the same maintainer comment is visible. */
export async function carryWorkflowApproval(
  client: GitHubClient,
  api: string,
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

  if (prior.atHeadSha === pr.headSha || prior.verifiedHeadSha === pr.headSha ||
      await workflowsUnchanged(client, api, prior.atHeadSha, pr.headSha)) {
    pr.workflowApproval = { ...approval, atHeadSha: prior.atHeadSha, verifiedHeadSha: pr.headSha };
    return { ...prior, verifiedHeadSha: pr.headSha };
  }
  return prior;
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
