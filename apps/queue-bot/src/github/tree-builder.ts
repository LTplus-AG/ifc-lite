/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Builds a queue test ref (build plan D-3, implementation plan §3.3).
 *
 * The ref starts at the base sha. Each entry is applied with
 * `POST /repos/{o}/{r}/merges` (base = the build ref, head = the PR head sha),
 * which leaves a two-parent merge commit on the ref. That commit's tree is
 * then re-committed as a squash with the previous tip as its single parent,
 * and the ref is force-moved onto it. So the final ref is linear, one squash
 * commit per PR, and every intermediate tree is recorded: the merge step later
 * requires each new `main` tree to equal the tree recorded here.
 *
 * A 409 from the merges API means the PR conflicts with the PRs ahead of it;
 * that entry is returned as `conflict` and the build continues without it.
 */

import { buildSquashMessage, type RepoRef } from './commit-message.js';
import type { GitHubClient } from './client.js';
import { GitHubApiError } from './errors.js';

export const DEFAULT_QUEUE_REF_PREFIX = 'queue/main/';

export interface BatchEntryInput {
  pr: number;
  headSha: string;
  title: string;
  body?: string | null;
  coAuthors?: readonly string[];
}

export interface BuildBatchInput {
  repo: RepoRef;
  batchId: string;
  baseSha: string;
  entries: readonly BatchEntryInput[];
  /** Prefix of the final test ref (default `queue/main/`). */
  refPrefix?: string;
  /**
   * Optional prefix for a staging ref the commits are built on. When set, the
   * final ref is created once, at the finished tip, so CI sees one push
   * instead of two per entry. The staging ref must be as write-protected as
   * the final one (its merge commits feed the recorded trees).
   */
  stagingPrefix?: string;
}

export type EntryResult =
  | { pr: number; headSha: string; status: 'applied'; mergeSha: string; squashSha: string; parentSha: string; tree: string }
  | { pr: number; headSha: string; status: 'conflict'; message: string }
  /** The head was already contained in the ref (204): nothing to apply. */
  | { pr: number; headSha: string; status: 'empty'; parentSha: string; tree: string };

export interface BatchRecord {
  batchId: string;
  /** Branch name of the test ref, without `refs/heads/`. */
  ref: string;
  baseSha: string;
  baseTree: string;
  tipSha: string;
  tipTree: string;
  entries: EntryResult[];
}

/** A failure part-way through; `partial` says what was built so the caller can delete it. */
export class TreeBuildError extends Error {
  readonly partial: BatchRecord;
  readonly refsCreated: readonly string[];

  constructor(message: string, partial: BatchRecord, refsCreated: readonly string[], cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`${message}: ${reason}`);
    this.name = 'TreeBuildError';
    this.partial = partial;
    this.refsCreated = refsCreated;
  }
}

const SAFE_REF_COMPONENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function assertRefPrefix(prefix: string): void {
  if (!prefix.endsWith('/') || prefix.split('/').slice(0, -1).some((part) => !SAFE_REF_COMPONENT.test(part))) {
    throw new Error(`invalid ref prefix "${prefix}"`);
  }
}

interface GitCommit {
  sha: string;
  tree: { sha: string };
}

interface MergeResponse {
  sha: string;
  commit: { tree: { sha: string } };
}

function repoPath(repo: RepoRef): string {
  return `/repos/${repo.owner}/${repo.repo}`;
}

export async function buildBatch(client: GitHubClient, input: BuildBatchInput): Promise<BatchRecord> {
  const refPrefix = input.refPrefix ?? DEFAULT_QUEUE_REF_PREFIX;
  assertRefPrefix(refPrefix);
  if (input.stagingPrefix !== undefined) assertRefPrefix(input.stagingPrefix);
  if (!SAFE_REF_COMPONENT.test(input.batchId)) throw new Error(`invalid batch id "${input.batchId}"`);
  if (input.entries.length === 0) throw new Error('a batch needs at least one entry');

  const base = repoPath(input.repo);
  const ref = `${refPrefix}${input.batchId}`;
  const buildRef = input.stagingPrefix !== undefined ? `${input.stagingPrefix}${input.batchId}` : ref;

  const baseCommit = await client.get<GitCommit>(`${base}/git/commits/${input.baseSha}`);
  const record: BatchRecord = {
    batchId: input.batchId,
    ref,
    baseSha: input.baseSha,
    baseTree: baseCommit.data.tree.sha,
    tipSha: input.baseSha,
    tipTree: baseCommit.data.tree.sha,
    entries: [],
  };
  const refsCreated: string[] = [];

  try {
    await client.post(`${base}/git/refs`, { ref: `refs/heads/${buildRef}`, sha: input.baseSha });
    refsCreated.push(buildRef);
  } catch (error) {
    throw new TreeBuildError(`could not create ${buildRef}`, record, refsCreated, error);
  }

  for (const entry of input.entries) {
    try {
      record.entries.push(await applyEntry(client, base, buildRef, record, entry));
    } catch (error) {
      throw new TreeBuildError(`could not apply #${entry.pr} to ${buildRef}`, record, refsCreated, error);
    }
  }

  if (buildRef !== ref) {
    try {
      await client.post(`${base}/git/refs`, { ref: `refs/heads/${ref}`, sha: record.tipSha });
      refsCreated.push(ref);
      await client.delete(`${base}/git/refs/heads/${buildRef}`);
      refsCreated.splice(refsCreated.indexOf(buildRef), 1);
    } catch (error) {
      throw new TreeBuildError(`could not publish ${ref}`, record, refsCreated, error);
    }
  }
  return record;
}

async function applyEntry(
  client: GitHubClient,
  base: string,
  buildRef: string,
  record: BatchRecord,
  entry: BatchEntryInput,
): Promise<EntryResult> {
  const parentSha = record.tipSha;
  let merge: { status: number; data: MergeResponse | undefined };
  try {
    merge = await client.post<MergeResponse | undefined>(`${base}/merges`, {
      base: buildRef,
      head: entry.headSha,
      commit_message: `queue-bot: trial merge of #${entry.pr} at ${entry.headSha}`,
    });
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 409) {
      return { pr: entry.pr, headSha: entry.headSha, status: 'conflict', message: error.githubMessage ?? 'merge conflict' };
    }
    throw error;
  }

  if (merge.status === 204 || merge.data === undefined) {
    return { pr: entry.pr, headSha: entry.headSha, status: 'empty', parentSha, tree: record.tipTree };
  }

  const tree = merge.data.commit.tree.sha;
  const message = buildSquashMessage({ number: entry.pr, title: entry.title, body: entry.body, coAuthors: entry.coAuthors });
  const squash = await client.post<GitCommit>(`${base}/git/commits`, {
    message: message.body.length > 0 ? `${message.title}\n\n${message.body}` : message.title,
    tree,
    parents: [parentSha],
  });
  await client.patch(`${base}/git/refs/heads/${buildRef}`, { sha: squash.data.sha, force: true });

  record.tipSha = squash.data.sha;
  record.tipTree = tree;
  return { pr: entry.pr, headSha: entry.headSha, status: 'applied', mergeSha: merge.data.sha, squashSha: squash.data.sha, parentSha, tree };
}

/** Deletes a branch ref (queue cleanup). A ref that is already gone is not an error. */
export async function deleteBranchRef(client: GitHubClient, repo: RepoRef, name: string): Promise<'deleted' | 'absent'> {
  try {
    await client.delete(`${repoPath(repo)}/git/refs/heads/${name}`);
    return 'deleted';
  } catch (error) {
    if (error instanceof GitHubApiError && (error.status === 404 || error.status === 422)) return 'absent';
    throw error;
  }
}
