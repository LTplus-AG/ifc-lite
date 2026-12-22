/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Symmetric comment-window reconciliation for workflow approvals and REST fallback (#13768, #13786).
 * Preserves unresolved nulls across all duplicate windows and keeps ambiguous missing-id approval candidates fail-closed.
 */

import { commandVerb, extractGrokRun } from '../core/commands.js';
import type { Millis } from '../core/world.js';
import { byCreation, inOrder } from './null-nodes.js';
import { isBotComment, isEditedComment, isQueueCommand, type RawComment } from './read-world-query.js';

/** Ranks comment copies by timestamp freshness (excluding edit provenance so equal-second body differences conflict, #13786). */
export function editRank(c: { createdAt: string; updatedAt?: string; lastEditedAt?: string | null }): number {
  const created = Date.parse(c.createdAt);
  if (!Number.isFinite(created)) return Number.POSITIVE_INFINITY;
  const updated = c.updatedAt === undefined ? created : Date.parse(c.updatedAt);
  if (!Number.isFinite(updated)) return Number.POSITIVE_INFINITY;
  let rank = Math.max(created, updated);
  if (c.lastEditedAt !== undefined && c.lastEditedAt !== null) {
    const edited = Date.parse(c.lastEditedAt);
    if (!Number.isFinite(edited)) return Number.POSITIVE_INFINITY;
    rank = Math.max(rank, edited);
  }
  return rank;
}

const equalRankOrder = (a: RawComment, b: RawComment): number =>
  Number(isQueueCommand(b.body)) - Number(isQueueCommand(a.body)) ||
  a.body.localeCompare(b.body) ||
  (a.author?.login ?? '').localeCompare(b.author?.login ?? '') ||
  (a.author?.__typename ?? '').localeCompare(b.author?.__typename ?? '');

export interface CommentConflict {
  rank: number;
  identity: boolean;
  /** True when at least one conflicting copy was an unedited, unmarked non-bot `/queue approve-workflows` comment (#13786). */
  approval: boolean;
  /** Non-bot author logins observed across conflicting copies (`''` when unreadable), so outsider-only author conflicts never block maintainer approvals (#13786). */
  authors: Set<string>;
}

/**
 * Merges duplicate comment copies by id, keeping the higher editRank and preserving finite createdAt for ordering.
 * Equal-rank conflicting copies are chosen deterministically and recorded in `conflicts` (keyed by conflict rank and
 * whether author identity disagreed) so merging a conflicted representative over an older snapshot preserves it (#13786).
 */
export function mergeComment(byId: Map<number, RawComment>, c: RawComment, conflicts?: Map<number, CommentConflict>): void {
  if (c.databaseId === null) return;
  const nextRank = editRank(c);
  const prev = byId.get(c.databaseId);
  if (!prev) {
    const prior = conflicts?.get(c.databaseId);
    if (prior !== undefined && nextRank > prior.rank) conflicts!.delete(c.databaseId);
    byId.set(c.databaseId, c);
    return;
  }
  const prevRank = editRank(prev);
  if (nextRank > prevRank) {
    const prior = conflicts?.get(c.databaseId);
    if (prior !== undefined && nextRank > prior.rank) conflicts!.delete(c.databaseId);
    const next = !Number.isFinite(Date.parse(c.createdAt)) && Number.isFinite(Date.parse(prev.createdAt))
      ? { ...c, createdAt: prev.createdAt, updatedAt: 'invalid' }
      : c;
    byId.set(c.databaseId, next);
    return;
  }
  if (nextRank === prevRank) {
    const authorDiffers =
      (prev.author?.login.toLowerCase() ?? '') !== (c.author?.login.toLowerCase() ?? '') ||
      (prev.author?.__typename ?? '') !== (c.author?.__typename ?? '');
    const differs = prev.body !== c.body || authorDiffers;
    const hasEdit = (x: RawComment): boolean => x.lastEditedAt !== undefined && x.lastEditedAt !== null;
    if (differs) {
      if (conflicts) {
        const hasApproval = isUneditedApproval(prev) || isUneditedApproval(c);
        const copyAuthors = [prev, c].filter((x) => !isBotComment(x)).map((x) => x.author?.login ?? '');
        const prior = conflicts.get(c.databaseId);
        if (!prior || nextRank > prior.rank) conflicts.set(c.databaseId, { rank: nextRank, identity: authorDiffers, approval: hasApproval, authors: new Set(copyAuthors) });
        else if (nextRank === prior.rank) {
          conflicts.set(c.databaseId, { rank: nextRank, identity: prior.identity || authorDiffers, approval: prior.approval || hasApproval, authors: new Set([...prior.authors, ...copyAuthors]) });
        }
      }
      const chosen = equalRankOrder(c, prev) < 0 ? c : prev;
      const other = chosen === c ? prev : c;
      const withEdit = !hasEdit(chosen) && hasEdit(other) ? { ...chosen, lastEditedAt: other.lastEditedAt } : chosen;
      const safe = !Number.isFinite(Date.parse(withEdit.createdAt)) && Number.isFinite(Date.parse(other.createdAt))
        ? { ...withEdit, createdAt: other.createdAt, updatedAt: 'invalid' }
        : withEdit;
      byId.set(c.databaseId, safe);
    } else if (hasEdit(c) && !hasEdit(prev)) {
      byId.set(c.databaseId, c);
    } else if (!hasEdit(prev) && ((prev.restOnly && !c.restOnly) || (prev.lastEditedAt === undefined && c.lastEditedAt !== undefined))) {
      byId.set(c.databaseId, c);
    }
  }
}

/** True when REST rows account for every null in `nodes` after a readable comment since `floor` (#13768, #13786). */
export function nullsListed(nodes: ReadonlyArray<RawComment | null>, rest: readonly RawComment[], floor: Millis): boolean {
  const inWindow = new Set(nodes.map((c) => c?.databaseId));
  // A missing-id GraphQL node cannot be matched against REST ids, so its REST copy could falsely account for a separate null (#13786).
  if (!inOrder(nodes) || nodes.some((c) => c !== null && c.databaseId === null)) return false;
  const extra = rest.filter((c) => !inWindow.has(c.databaseId)).sort(byCreation);
  let k = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i] !== null) continue;
    let j = i;
    while (j < nodes.length && nodes[j] === null) j++;
    const prev = nodes[i - 1], next = nodes[j];
    if (!prev || Date.parse(prev.createdAt) < floor) return false; // nothing dates a leading null
    while (k < extra.length && byCreation(extra[k], prev) <= 0) k++;
    for (let need = j - i; need > 0; need--, k++) if (!(k < extra.length && (!next || byCreation(extra[k], next) < 0))) return false;
    i = j;
  }
  return true;
}

const noIdKey = (c: RawComment): string => `${c.createdAt}\0${c.author?.login.toLowerCase() ?? ''}`;

export const isUneditedApproval = (c: RawComment): boolean =>
  !isBotComment(c) && !isEditedComment(c) && commandVerb(c.body) === 'approve-workflows' && extractGrokRun(c.body) === null;

const cmpNoId = (a: RawComment, b: RawComment): number =>
  a.body.localeCompare(b.body) ||
  editRank(b) - editRank(a) ||
  (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '') ||
  (a.lastEditedAt ?? '').localeCompare(b.lastEditedAt ?? '');

const fresher = (a: RawComment, b: RawComment): RawComment => {
  const diff = editRank(a) - editRank(b);
  if (diff !== 0) return diff > 0 ? a : b;
  return cmpNoId(a, b) <= 0 ? a : b;
};

/**
 * Commutative reconciliation of missing-id comments sharing `(createdAt, author)`: matches exact copies first, then
 * same-body edits, then pairs only non-approval edits so an ambiguous approval candidate is never dropped (#13786).
 */
function mergeNoIdBucket(aList: readonly RawComment[], bList: readonly RawComment[], isBarrier: (c: RawComment) => boolean): RawComment[] {
  const a = [...aList].sort(cmpNoId);
  const b = [...bList].sort(cmpNoId);
  const usedA = new Array<boolean>(a.length).fill(false);
  const usedB = new Array<boolean>(b.length).fill(false);
  const out: RawComment[] = [];
  const pair = (pred: (x: RawComment, y: RawComment) => boolean): void => {
    for (let i = 0; i < a.length; i++) {
      if (usedA[i]) continue;
      for (let j = 0; j < b.length; j++) {
        if (usedB[j] || !pred(a[i], b[j])) continue;
        usedA[i] = usedB[j] = true;
        out.push(fresher(a[i], b[j]));
        break;
      }
    }
  };
  pair((x, y) => x.body === y.body && (x.updatedAt ?? '') === (y.updatedAt ?? '') && isBarrier(x) === isBarrier(y));
  pair((x, y) => x.body === y.body && isBarrier(x) === isBarrier(y));
  pair((x, y) => !isBarrier(x) && !isBarrier(y));
  for (let i = 0; i < a.length; i++) if (!usedA[i]) out.push(a[i]);
  for (let j = 0; j < b.length; j++) if (!usedB[j]) out.push(b[j]);
  return out.sort(cmpNoId);
}

/**
 * Returns numbered `/queue` comment ids missing from another complete, ordered, null-free, ID-complete GraphQL `last: limit`
 * window that covers their position (deleted or inconsistent across duplicate reads -> unverified until next tick, #13786).
 */
export function absentAcrossCompleteWindows(
  rawWindows: ReadonlyArray<ReadonlyArray<RawComment | null>>,
  merged: readonly RawComment[],
  limit: number,
): number[] {
  if (rawWindows.length < 2) return [];
  const complete = rawWindows.filter(
    (w): w is RawComment[] =>
      inOrder(w) && w.every((c): c is RawComment => c !== null && c.databaseId !== null && Number.isFinite(Date.parse(c.createdAt))),
  );
  if (complete.length === 0) return [];
  const seenInGraphQl = new Set<number>();
  for (const w of rawWindows) for (const c of w) if (c !== null && c.databaseId !== null) seenInGraphQl.add(c.databaseId);
  const winSets = complete.map((w) => ({
    first: w[0],
    underFull: w.length < limit,
    ids: new Set(w.map((c) => c.databaseId as number)),
  }));
  const absent: number[] = [];
  for (const c of merged) {
    if (c.databaseId === null || !seenInGraphQl.has(c.databaseId) || !Number.isFinite(Date.parse(c.createdAt)) || !isQueueCommand(c.body)) continue;
    const missing = winSets.some(
      (w) => !w.ids.has(c.databaseId as number) && (w.underFull || (w.first !== undefined && byCreation(w.first, c) < 0)),
    );
    if (missing) absent.push(c.databaseId);
  }
  return absent;
}

/**
 * Reconciles all GraphQL comment windows for a target with REST rows into one order-independent, fail-closed sequence:
 * - Merges readable `databaseId !== null` comments and reconciles missing-id copies symmetrically across all windows.
 * - Evaluates unresolved `null` nodes independently per window and preserves each barrier before its tightest upper bound.
 */
export function reconcileCommentWindows(
  cut: ReadonlyArray<RawComment | null>,
  winCuts: ReadonlyArray<ReadonlyArray<RawComment | null>>,
  merged: readonly RawComment[],
  listed: readonly RawComment[] | undefined,
  floor: Millis,
  limit: number,
  maintainers?: ReadonlySet<string>,
): ReadonlyArray<RawComment | null> {
  const isApprovalBarrier = (c: RawComment): boolean => {
    if (!isUneditedApproval(c)) return false;
    if (!maintainers) return true;
    const login = c.author?.login.toLowerCase() ?? '';
    return !login || maintainers.has(login);
  };
  const windows = winCuts.length > 0 ? winCuts : [cut];
  let first: RawComment | null = null;
  for (const w of windows) {
    for (const c of w) {
      if (c !== null && (first === null || byCreation(c, first) < 0)) first = c;
    }
  }
  const firstAt = first ? Date.parse(first.createdAt) : null;
  const idComments = first
    ? merged.filter((c) => c.databaseId !== null && byCreation(c, first) >= 0)
    : [];
  // Match exact/unique non-barrier missing-id copies per window against numbered REST/cross-window twins not already
  // present in that window, preserving distinct comments proven to coexist and keeping window order commutative (#13786).
  const noIdByKey = new Map<string, RawComment[]>();
  for (const w of windows) {
    const winIds = new Set(w.flatMap((c) => (c !== null && c.databaseId !== null ? [c.databaseId] : [])));
    const perWin = new Map<string, RawComment[]>();
    for (const c of w) {
      if (c === null || c.databaseId !== null || (firstAt !== null && Date.parse(c.createdAt) < firstAt)) continue;
      const k = noIdKey(c);
      perWin.set(k, [...(perWin.get(k) ?? []), c]);
    }
    for (const [k, rawList] of perWin) {
      const list = [...rawList].sort(cmpNoId);
      const twins = idComments.filter((r) => r.databaseId !== null && noIdKey(r) === k && !isApprovalBarrier(r) && !winIds.has(r.databaseId));
      const usedTwin = new Array<boolean>(twins.length).fill(false);
      const unmatched: RawComment[] = [];
      const pendingBody: RawComment[] = [];
      for (const m of list) {
        if (isApprovalBarrier(m)) {
          unmatched.push(m);
          continue;
        }
        const exactIdx = twins.findIndex((r, i) => !usedTwin[i] && r.body === m.body && (r.updatedAt ?? '') === (m.updatedAt ?? ''));
        if (exactIdx !== -1) {
          usedTwin[exactIdx] = true;
          continue;
        }
        pendingBody.push(m);
      }
      for (const m of pendingBody) {
        const sameBodyIdxs = twins
          .map((r, i) => (!usedTwin[i] && r.body === m.body && editRank(r) >= editRank(m) ? i : -1))
          .filter((i) => i !== -1);
        if (sameBodyIdxs.length === 1) {
          usedTwin[sameBodyIdxs[0]] = true;
          continue;
        }
        unmatched.push(m);
      }
      if (unmatched.length === 0) continue;
      const prev = noIdByKey.get(k);
      noIdByKey.set(k, prev ? mergeNoIdBucket(prev, unmatched, isApprovalBarrier) : unmatched.sort(cmpNoId));
    }
  }
  const remainingNoId = [...noIdByKey.values()].flat();
  const out: Array<RawComment | null> = [...idComments, ...remainingNoId].sort(byCreation);
  // Preserve every unresolved null across every duplicate window at its tightest fail-closed barrier position (#13786).
  let trailingNull = false;
  for (const w of windows) {
    if (!w.includes(null) || (listed && nullsListed(w, listed, floor))) continue;
    if (!inOrder(w)) {
      trailingNull = true;
      continue;
    }
    for (let i = 0; i < w.length; i++) {
      if (w[i] !== null) continue;
      let j = i + 1;
      while (j < w.length && w[j] === null) j++;
      const next = w[j];
      if (!next) {
        trailingNull = true;
      } else {
        // When `next` lacks an id, a same-second numbered comment is not provably later than the null barrier (#13786).
        const nextAt = Date.parse(next.createdAt);
        const idx = next.databaseId !== null
          ? out.findIndex((c) => c !== null && c.databaseId === next.databaseId)
          : Number.isFinite(nextAt)
            ? out.findIndex((c) => c !== null && Date.parse(c.createdAt) > nextAt)
            : -1;
        const pos = idx === -1 && next.databaseId !== null
          ? out.findIndex((c) => c !== null && byCreation(c, next) >= 0)
          : idx;
        if (pos === -1) trailingNull = true;
        else if (pos === 0 || out[pos - 1] !== null) out.splice(pos, 0, null);
      }
      i = j;
    }
  }
  if (trailingNull && out[out.length - 1] !== null) out.push(null);
  // Enforce the newest-`limit` approval window boundary while retaining adjacent/trailing unresolved null barriers (#13786).
  let seen = 0;
  let start = out.length;
  while (start > 0 && seen < limit) {
    start--;
    if (out[start] !== null) seen++;
  }
  while (start > 0 && out[start - 1] === null) start--;
  if (start === 0) return out;
  const trimmed = out.slice(start);
  const cutoff = trimmed.find((c): c is RawComment => c !== null);
  if (cutoff) {
    const cutoffAt = Date.parse(cutoff.createdAt);
    const tiedDroppedNoId = out
      .slice(0, start)
      .filter((c): c is RawComment => c !== null && c.databaseId === null && Date.parse(c.createdAt) === cutoffAt);
    if (tiedDroppedNoId.length > 0) {
      // Compute worst-case membership for each numbered comment at `cutoffAt`, counting all missing-id ties at `cutoffAt`
      // as potentially newer; retain provably included comments and any dropped missing-id approval barriers (#13786).
      const readable = out.filter((c): c is RawComment => c !== null);
      const newerStrict = readable.filter((c) => Date.parse(c.createdAt) > cutoffAt).length;
      const tiedNoId = readable.filter((c) => c.databaseId === null && Date.parse(c.createdAt) === cutoffAt).length;
      const numberedAtCutoff = readable.filter((c) => c.databaseId !== null && Date.parse(c.createdAt) === cutoffAt);
      const kept = trimmed.filter((c) => {
        if (c === null || c.databaseId === null || Date.parse(c.createdAt) > cutoffAt) return true;
        const newerAtCutoff = numberedAtCutoff.filter((x) => x.databaseId! > c.databaseId!).length;
        return newerStrict + newerAtCutoff + tiedNoId < limit;
      });
      const droppedApprovals = tiedDroppedNoId.filter(isApprovalBarrier);
      return droppedApprovals.length > 0 ? [...droppedApprovals, ...kept] : kept;
    }
  }
  return trimmed;
}
