/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Builds a queue test ref (build plan D-3, implementation plan §3.3).
 *
 * The batch is built on a staging ref, `<stagingPrefix><batchId>` (default
 * `queue-build/main/`), starting at the base sha. Each entry is applied with
 * `POST /repos/{o}/{r}/merges` (base = the staging ref, head = the PR head
 * sha), which leaves a two-parent merge commit on the ref. That commit's tree
 * is then re-committed as a squash with the previous tip as its single
 * parent, and the staging ref is force-moved onto it. So the result is
 * linear, one squash commit per PR, and every intermediate tree is recorded:
 * the merge step later requires each new `main` tree to equal the tree
 * recorded here.
 *
 * A 409 from the merges API means the PR conflicts with the PRs ahead of it;
 * that entry is returned as `conflict` and the build continues without it.
 *
 * Publishing: only when the batch is finished, and only if at least one entry
 * was applied, is the test ref `<refPrefix><batchId>` (default `queue/main/`)
 * created, once, at the final tip; then the staging ref is deleted. CI runs on
 * `queue/**` only, so a batch of N PRs gives one push instead of 2N, and no
 * intermediate commit is ever written under the test prefix. Both namespaces
 * are ruleset-protected (only the queue bot may write them): the staging
 * merge commits feed the recorded trees.
 */

import { buildSquashMessage, type RepoRef } from './commit-message.js';
import type { GitHubClient } from './client.js';
import { GitHubApiError } from './errors.js';

export const DEFAULT_QUEUE_REF_PREFIX = 'queue/main/';
export const DEFAULT_STAGING_REF_PREFIX = 'queue-build/main/';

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
  /** Prefix of the published test ref CI runs on (default `queue/main/`). */
  refPrefix?: string;
  /**
   * Prefix of the staging ref the commits are built on (default
   * `queue-build/main/`). Must not overlap `refPrefix`, and must be as
   * write-protected as it.
   */
  stagingPrefix?: string;
  /**
   * Real `main` sha to anchor `stagingRef` on when `baseSha` is a stacked tip
   * whose bottom batch survived via `baseEquivalent`: creates one anchor commit
   * (`tree` of `baseSha`, `parent` `anchorBaseSha`) so 3-way merges see `main`.
   */
  anchorBaseSha?: string;
  /** Abort on the first conflict and delete the staging ref without publishing `record.ref`. */
  stopOnConflict?: boolean;
}

export type EntryResult =
  | { pr: number; headSha: string; status: 'applied'; mergeSha: string; squashSha: string; parentSha: string; tree: string }
  | { pr: number; headSha: string; status: 'conflict'; message: string }
  /** The head was already contained in the ref (204): nothing to apply. */
  | { pr: number; headSha: string; status: 'empty'; parentSha: string; tree: string };

export interface BatchRecord {
  batchId: string;
  /** Branch name of the published test ref, without `refs/heads/`. */
  ref: string;
  /** Branch name of the staging ref the batch was built on. */
  stagingRef: string;
  baseSha: string;
  baseTree: string;
  tipSha: string;
  tipTree: string;
  entries: EntryResult[];
}

/**
 * Outcome of a completed build (a failure part-way throws `TreeBuildError`):
 *
 * - `published`: `record.ref` exists at `record.tipSha`. `stagingLeft` names
 *   the staging ref if deleting it failed (harmless; sweep it later).
 * - `nothingApplied`: every entry conflicted or was already contained. No test
 *   ref was created and the staging ref was deleted (`stagingLeft` if not).
 * - `publishFailed`: creating the test ref failed. Nothing was deleted: the
 *   staging ref still holds the finished tip, so the caller retries with
 *   `publishBatch(client, repo, record)` (no rebuild needed).
 */
export type BuildBatchResult =
  | { kind: 'published'; record: BatchRecord; stagingLeft?: string }
  | { kind: 'nothingApplied'; record: BatchRecord; stagingLeft?: string }
  | { kind: 'publishFailed'; record: BatchRecord; message: string };

/** A failure part-way; `partial` says what was built so the caller can delete it. */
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function buildBatch(client: GitHubClient, input: BuildBatchInput): Promise<BuildBatchResult> {
  const refPrefix = input.refPrefix ?? DEFAULT_QUEUE_REF_PREFIX;
  const stagingPrefix = input.stagingPrefix ?? DEFAULT_STAGING_REF_PREFIX;
  assertRefPrefix(refPrefix);
  assertRefPrefix(stagingPrefix);
  // Overlapping prefixes would put staging commits where CI runs (or the reverse).
  if (refPrefix.startsWith(stagingPrefix) || stagingPrefix.startsWith(refPrefix)) {
    throw new Error(`staging prefix "${stagingPrefix}" overlaps ref prefix "${refPrefix}"`);
  }
  if (!SAFE_REF_COMPONENT.test(input.batchId)) throw new Error(`invalid batch id "${input.batchId}"`);
  if (input.entries.length === 0) throw new Error('a batch needs at least one entry');

  const base = repoPath(input.repo);
  const stagingRef = `${stagingPrefix}${input.batchId}`;

  const baseCommit = await client.get<GitCommit>(`${base}/git/commits/${input.baseSha}`);
  const record: BatchRecord = {
    batchId: input.batchId,
    ref: `${refPrefix}${input.batchId}`,
    stagingRef,
    baseSha: input.baseSha,
    baseTree: baseCommit.data.tree.sha,
    tipSha: input.baseSha,
    tipTree: baseCommit.data.tree.sha,
    entries: [],
  };
  const refsCreated: string[] = [];

  if (input.anchorBaseSha && input.anchorBaseSha !== input.baseSha) {
    try {
      const anchor = await client.post<GitCommit>(`${base}/git/commits`, {
        message: `queue-bot: anchor ${input.batchId} on ${input.anchorBaseSha.slice(0, 7)} (tree of ${input.baseSha.slice(0, 7)})`,
        tree: baseCommit.data.tree.sha,
        parents: [input.anchorBaseSha],
      });
      record.tipSha = anchor.data.sha;
    } catch (error) {
      throw new TreeBuildError(`could not anchor ${stagingRef} on ${input.anchorBaseSha.slice(0, 7)}`, record, refsCreated, error);
    }
  }

  try {
    await client.post(`${base}/git/refs`, { ref: `refs/heads/${stagingRef}`, sha: record.tipSha });
    refsCreated.push(stagingRef);
  } catch (error) {
    throw new TreeBuildError(`could not create ${stagingRef}`, record, refsCreated, error);
  }

  for (const entry of input.entries) {
    try {
      const applied = await applyEntry(client, base, stagingRef, record, entry);
      record.entries.push(applied);
      if (input.stopOnConflict && applied.status === 'conflict') break;
    } catch (error) {
      throw new TreeBuildError(`could not apply #${entry.pr} to ${stagingRef}`, record, refsCreated, error);
    }
  }

  if ((input.stopOnConflict && record.entries.some((e) => e.status === 'conflict')) || !record.entries.some((e) => e.status === 'applied')) {
    const stagingLeft = (await tryDelete(client, input.repo, stagingRef)) ? undefined : stagingRef;
    return stagingLeft === undefined ? { kind: 'nothingApplied', record } : { kind: 'nothingApplied', record, stagingLeft };
  }
  return publishBatch(client, input.repo, record);
}

/**
 * Publishes a finished batch: creates `record.ref` at `record.tipSha` (the
 * one write under the test prefix), then deletes `record.stagingRef`. If the
 * creation fails nothing is deleted and `publishFailed` is returned; calling
 * this again with the same record is the retry. A test ref that already
 * points at the tip (an earlier attempt landed but its answer was lost)
 * counts as published.
 */
export async function publishBatch(client: GitHubClient, repo: RepoRef, record: BatchRecord): Promise<BuildBatchResult> {
  const base = repoPath(repo);
  try {
    await client.post(`${base}/git/refs`, { ref: `refs/heads/${record.ref}`, sha: record.tipSha });
  } catch (error) {
    if (!(await refIsAt(client, base, record.ref, record.tipSha))) {
      return { kind: 'publishFailed', record, message: `could not publish ${record.ref}: ${errorMessage(error)}` };
    }
  }
  const stagingLeft = (await tryDelete(client, repo, record.stagingRef)) ? undefined : record.stagingRef;
  return stagingLeft === undefined ? { kind: 'published', record } : { kind: 'published', record, stagingLeft };
}

async function refIsAt(client: GitHubClient, base: string, name: string, sha: string): Promise<boolean> {
  try {
    const ref = await client.get<{ object: { sha: string } }>(`${base}/git/ref/heads/${name}`, { cache: false });
    return ref.data.object.sha === sha;
  } catch {
    return false;
  }
}

async function tryDelete(client: GitHubClient, repo: RepoRef, name: string): Promise<boolean> {
  try {
    await deleteBranchRef(client, repo, name);
    return true;
  } catch {
    return false;
  }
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
