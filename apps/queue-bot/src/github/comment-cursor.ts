/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Pure helpers for `CommandCursor` id-range deduplication and cross-tick command ordering (#13786). */

import { authorize, commandVerb, parseCommand } from '../core/commands.js';
import type { Action, Command, DoMemory, Millis, PrState, World } from '../core/world.js';
import type { HeldSafeguards, HoldLabelInfo } from './hold-continuity.js';
export type { HeldSafeguards } from './hold-continuity.js';

/** Maximum merged id intervals kept for evicted commands in `CommandCursor.evictedIds`. */
export const EVICTED_RANGES_MAX = 2_000;
/** How far back a REST read reaches, however long ticks failed: older commands past the window are lost (#13724 review). */
export const READ_HORIZON_MS = 3_600_000;
/** Maximum per-PR floors kept in `CommandCursor.floors`, bounding DO storage even under prolonged partial reads (#13786). */
export const FLOORS_MAX = 200;

/** Keeps floors for capped PRs plus unread prior floors within the horizon (or while PR list is incomplete), capped at `FLOORS_MAX`. */
export function boundFloors(
  prior: Record<string, Millis> | undefined,
  read: { comments: ReadonlyMap<number | 'control', unknown>; capped: ReadonlySet<number> },
  floorOf: (n: number) => Millis,
  incomplete: boolean,
  now: Millis,
): Record<string, Millis> {
  const notRead = Object.entries(prior ?? {})
    .filter(([k, at]) => !read.comments.has(Number(k)) && (incomplete || at > now - READ_HORIZON_MS))
    .map(([k]) => Number(k));
  const entries = [...new Set([...notRead, ...read.capped])].map((n) => [n, floorOf(n)] as const);
  if (entries.length > FLOORS_MAX) {
    entries.sort(([a, atA], [b, atB]) => Number(read.capped.has(b)) - Number(read.capped.has(a)) || atB - atA || b - a);
    entries.length = FLOORS_MAX;
  }
  return Object.fromEntries(entries.map(([n, at]) => [String(n), at]));
}

/** Inclusive integer id range `[lo, hi]` for exact deduplication without suppressing unseen gaps. */
export type IdRange = [number, number];

export function mergeIdRanges(existing: readonly IdRange[] | undefined, ids: readonly number[]): IdRange[] {
  const all: IdRange[] = [...(existing ?? []).map(([lo, hi]): IdRange => [lo, hi]), ...ids.map((id): IdRange => [id, id])];
  if (all.length === 0) return [];
  all.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: IdRange[] = [all[0]];
  for (let i = 1; i < all.length; i++) {
    const prev = merged[merged.length - 1];
    const [lo, hi] = all[i];
    if (lo <= prev[1] + 1) prev[1] = Math.max(prev[1], hi);
    else merged.push([lo, hi]);
  }
  return merged;
}

export function hasIdInRanges(ranges: readonly IdRange[] | undefined, id: number): boolean {
  if (!ranges || ranges.length === 0) return false;
  let lo = 0, hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const [a, b] = ranges[mid];
    if (id < a) hi = mid - 1;
    else if (id > b) lo = mid + 1;
    else return true;
  }
  return false;
}

export function removeIdFromRanges(ranges: readonly IdRange[], id: number): IdRange[] {
  const out: IdRange[] = [];
  for (const [lo, hi] of ranges) {
    if (id < lo || id > hi) out.push([lo, hi]);
    else {
      if (lo < id) out.push([lo, id - 1]);
      if (id < hi) out.push([id + 1, hi]);
    }
  }
  return out;
}

export type PendingReplyKind = 'expired' | 'evicted' | 'unproven-hold';

const PENDING_REPLY_COPY: Record<PendingReplyKind, string> = {
  expired: 'No action was taken: this command could not be verified before it expired. Post a fresh comment to retry.',
  evicted: 'No action was taken: the pending command queue is full. Post a fresh comment to retry.',
  'unproven-hold': 'No action was taken: could not verify when the hold label was applied from GitHub\'s label history. Remove the hold label directly to release.',
};

/** Body for a queued retry/refusal reply, tagged with `inReplyTo` so crash recovery verifies it uniquely (#13786). */
export function pendingReplyText(kind: PendingReplyKind, inReplyTo: number): string {
  return `${PENDING_REPLY_COPY[kind]}\n<!-- queue-bot:reply-to=${inReplyTo} -->`;
}

/** Compact range-compressed queue of unsent expiry/eviction/refusal replies per `(target, kind)` (#13786). */
export interface PendingReplyGroup {
  target: number | 'control';
  kind: PendingReplyKind;
  ids: IdRange[];
}

export function addPendingReplies(
  existing: readonly PendingReplyGroup[] | undefined,
  additions: ReadonlyArray<{ target: number | 'control'; inReplyTo: number; kind: PendingReplyKind }>,
): PendingReplyGroup[] {
  const byKey = new Map<string, { target: number | 'control'; kind: PendingReplyKind; ranges: IdRange[]; add: number[] }>();
  for (const g of existing ?? []) {
    byKey.set(`${g.target}:${g.kind}`, { target: g.target, kind: g.kind, ranges: g.ids.map(([a, b]) => [a, b]), add: [] });
  }
  for (const r of additions) {
    const k = `${r.target}:${r.kind}`;
    let entry = byKey.get(k);
    if (!entry) byKey.set(k, (entry = { target: r.target, kind: r.kind, ranges: [], add: [] }));
    entry.add.push(r.inReplyTo);
  }
  const out: PendingReplyGroup[] = [];
  for (const entry of byKey.values()) {
    const ids = mergeIdRanges(entry.ranges, entry.add);
    if (ids.length > 0) out.push({ target: entry.target, kind: entry.kind, ids });
  }
  return out;
}

export const hasPendingReply = (groups: readonly PendingReplyGroup[] | undefined, id: number): boolean =>
  groups?.some((g) => hasIdInRanges(g.ids, id)) ?? false;

export function takePendingReplies(
  groups: readonly PendingReplyGroup[] | undefined,
  limit: number,
): Array<{ target: number | 'control'; inReplyTo: number; kind: PendingReplyKind }> {
  if (!groups || groups.length === 0 || limit <= 0) return [];
  const cursors = groups
    .filter((g) => g.ids.length > 0)
    .map((g) => ({ g, rangeIdx: 0, id: g.ids[0][0] }));
  const out: Array<{ target: number | 'control'; inReplyTo: number; kind: PendingReplyKind }> = [];
  while (out.length < limit && cursors.length > 0) {
    let best = 0;
    for (let i = 1; i < cursors.length; i++) if (cursors[i].id < cursors[best].id) best = i;
    const c = cursors[best];
    out.push({ target: c.g.target, inReplyTo: c.id, kind: c.g.kind });
    if (c.id < c.g.ids[c.rangeIdx][1]) c.id++;
    else if (++c.rangeIdx < c.g.ids.length) c.id = c.g.ids[c.rangeIdx][0];
    else cursors.splice(best, 1);
  }
  return out;
}

/** Conflict group for commands whose causal order must hold across ticks (`hold`/`release`, `priority`, manual `pause`/`resume`). */
export function conflictGroup(body: string): string | null {
  const parsed = parseCommand(body);
  if (parsed.kind !== 'ok') return null;
  switch (parsed.command.verb) {
    case 'hold':
    case 'release':
      return 'hold';
    case 'priority':
      return 'priority';
    case 'pause':
      return 'pause-manual';
    case 'resume':
      return parsed.command.scope === 'safety' ? 'pause-safety' : 'pause-manual';
    default:
      return null;
  }
}

export function snapshotSafeguards(
  preMemory: DoMemory,
  target: number | 'control',
  prs?: readonly PrState[],
  holdLabelName?: string,
  labelsComplete?: ReadonlySet<number>,
  controlIssueNum?: number,
  holdInfo?: ReadonlyMap<number, HoldLabelInfo>,
): HeldSafeguards {
  const safety = target === 'control' ? preMemory.pause.safety?.since : undefined;
  const manual = target === 'control' ? preMemory.pause.manual?.since : undefined;
  const controlIssue = target === 'control' && controlIssueNum && controlIssueNum > 0 ? controlIssueNum : undefined;
  const budget = typeof target === 'number' ? preMemory.grok?.budgetHolds[String(target)]?.since : undefined;
  const pr = typeof target === 'number' ? prs?.find((p) => p.number === target) : undefined;
  const labelsKnown = pr ? (labelsComplete ? labelsComplete.has(pr.number) : !pr.readIncomplete) : false;
  const info = typeof target === 'number' ? holdInfo?.get(target) : undefined;
  const hasHold = Boolean(pr && holdLabelName && pr.labels.includes(holdLabelName));
  const holdUnproven = info === undefined || info.unprovenHoldTime === true || info.token === undefined;
  const holdLabel = pr && holdLabelName && info?.unprovenHoldTime !== true ? (hasHold ? true : labelsKnown ? false : undefined) : undefined;
  const holdToken = holdLabel === true ? info?.token : undefined;
  const awaitingRestHold = hasHold && info?.labelConflict !== true && holdUnproven ? true : undefined;
  return {
    ...(safety !== undefined ? { safety } : {}),
    ...(manual !== undefined ? { manual } : {}),
    ...(controlIssue !== undefined ? { controlIssue } : {}),
    ...(budget !== undefined ? { budget } : {}),
    ...(holdLabel !== undefined ? { holdLabel } : {}),
    ...(holdToken !== undefined ? { holdToken } : {}),
    ...(awaitingRestHold ? { awaitingRestHold } : {}),
  };
}

/** Last applied command verb in `group` strictly older than `(createdAt, commentId)` (plus whether any newer one ran). */
export function appliedRelativeTo(
  applied: readonly Pick<Command, 'body' | 'createdAt' | 'commentId'>[] | undefined,
  group: string,
  createdAt: Millis,
  commentId: number,
): { lastBeforeVerb: string | null; hasAfter: boolean } {
  let lastBeforeVerb: string | null = null;
  let hasAfter = false;
  for (const c of applied ?? []) {
    if (conflictGroup(c.body) !== group) continue;
    if (c.createdAt < createdAt || (c.createdAt === createdAt && c.commentId < commentId)) {
      lastBeforeVerb = commandVerb(c.body);
    } else if (c.createdAt > createdAt || (c.createdAt === createdAt && c.commentId > commentId)) {
      hasAfter = true;
    }
  }
  return { lastBeforeVerb, hasAfter };
}

/** True when a safeguard relevant to `target` was newly created during this tick's `step()` (pre vs post memory). */
export function hasNewSafeguard(preMemory: DoMemory, postMemory: DoMemory, target: number | 'control'): boolean {
  if (target === 'control') {
    if (postMemory.pause.safety?.since !== undefined && postMemory.pause.safety.since !== preMemory.pause.safety?.since) return true;
    if (postMemory.pause.manual?.since !== undefined && postMemory.pause.manual.since !== preMemory.pause.manual?.since) return true;
    return false;
  }
  const key = String(target);
  return postMemory.grok?.budgetHolds[key]?.since !== undefined && postMemory.grok.budgetHolds[key].since !== preMemory.grok?.budgetHolds[key]?.since;
}

/** True when the current timeline positively confirms an older in-tick `/queue hold` add originated from the bot and was not replaced (#13786). */
export function isPromotedHoldContinuous(heldAt: HeldSafeguards, info: HoldLabelInfo | undefined): boolean {
  if (!info || info.appliedByBot !== true || info.unprovenHoldTime === true) return false;
  if (heldAt.holdCountBeforeAdd !== undefined && info.applyCount !== undefined) {
    return info.applyCount === heldAt.holdCountBeforeAdd + 1 && (info.unlabeledCount ?? 0) === (heldAt.holdUnlabeledBeforeAdd ?? 0);
  }
  if (heldAt.holdFilteredBeforeAdd !== undefined && info.filteredCount !== undefined) {
    return info.filteredCount === heldAt.holdFilteredBeforeAdd + 1;
  }
  return false;
}

/**
 * True when an automatic safeguard (safety/manual pause or Grok budget hold) or a directly-applied hold label
 * appeared after this pending command was created or first deferred/held (`skewMs = workerNow - githubDate`).
 */
export function isSupersededBySafeguard(
  memory: DoMemory,
  target: number | 'control',
  body: string,
  createdAt: Millis,
  heldAt: HeldSafeguards | undefined,
  skewMs = 0,
  hasHoldLabelNow = false,
  holdInfo?: HoldLabelInfo,
): boolean {
  const parsed = parseCommand(body);
  if (parsed.kind !== 'ok') return false;
  const newer = (current: Millis | undefined, prior: Millis | undefined): boolean =>
    current !== undefined && ((heldAt !== undefined && current !== prior) || createdAt <= current - skewMs);
  switch (parsed.command.verb) {
    case 'resume':
      if (parsed.command.scope === 'safety') return newer(memory.pause.safety?.since, heldAt?.safety);
      if (heldAt?.manualFromOlderCmd && memory.pause.manual?.since !== undefined && memory.pause.manual.since === heldAt.manual) return false;
      return newer(memory.pause.manual?.since, heldAt?.manual);
    case 'release': {
      if (typeof target !== 'number') return false;
      if (newer(memory.grok?.budgetHolds[String(target)]?.since, heldAt?.budget)) return true;
      if (!hasHoldLabelNow) return false;
      if (holdInfo?.unprovenHoldTime === true || (holdInfo !== undefined && holdInfo.token === undefined)) return true;
      // Both `createdAt` and `holdInfo.appliedAt` are GitHub timestamps: compare directly without worker skew (#13786).
      if (heldAt === undefined) return holdInfo?.appliedAt !== undefined && createdAt <= holdInfo.appliedAt;
      if (heldAt.awaitingRestHold) return holdInfo?.appliedAt === undefined || createdAt <= holdInfo.appliedAt;
      if (heldAt.holdLabel !== true) return true;
      if (heldAt.promotedHoldAdd) return !isPromotedHoldContinuous(heldAt, holdInfo);
      if (heldAt.holdToken === undefined || holdInfo?.token === undefined || holdInfo.token !== heldAt.holdToken) return true;
      if (heldAt.holdFromOlderCmd) return heldAt.holdToken.startsWith('fc:') && holdInfo.appliedByBot !== true;
      return holdInfo.appliedAt !== undefined && createdAt <= holdInfo.appliedAt;
    }
    default:
      return false;
  }
}

/**
 * Splits applied commands in `world.commands` into immediately applied ones (in-memory/no-op) vs label-mutation ones
 * whose `appliedOrder` is recorded from journal outcomes so rejected label writes do not supersede held commands (#13786).
 */
export interface AppliedCommandPlan {
  immediate: number[];
  pendingLabel: number[];
  labelOrders: Map<number, { key: string; at: Millis; id: number }>;
  addedHoldIdxByCmd: Map<number, number>;
}

export function appliedCommandIds(
  world: Pick<World, 'commands' | 'prs' | 'policy' | 'switches'>,
  postMemory: DoMemory,
  actions: readonly Action[],
  deferred: readonly number[],
  refused: readonly number[] = [],
): AppliedCommandPlan {
  const authCtx = { policy: world.policy, killSwitchOn: world.switches.grokKill !== 'off' };
  const replyById = new Map(actions.flatMap((a) => (a.kind === 'comment' && a.inReplyTo !== null ? [[a.inReplyTo, a]] : [])));
  const prIds = new Set(world.prs.map((p) => p.number));
  const immediate: number[] = [];
  const pendingLabel: number[] = [];
  const labelOrders = new Map<number, { key: string; at: Millis; id: number }>();
  const addedHoldIdxByCmd = new Map<number, number>();
  const lastLabelIdxByPr = new Map<number, number>();
  const recordLabelOrder = (pr: number, c: Command, labelIdx: number, allowImmediate: boolean): void => {
    if (labelIdx !== -1) {
      pendingLabel.push(c.commentId);
      labelOrders.set(labelIdx, { key: `${pr}:hold`, at: c.createdAt, id: c.commentId });
      lastLabelIdxByPr.set(pr, labelIdx);
    } else if (allowImmediate) {
      const depIdx = lastLabelIdxByPr.get(pr);
      if (depIdx !== undefined) {
        pendingLabel.push(c.commentId);
        labelOrders.set(depIdx, { key: `${pr}:hold`, at: c.createdAt, id: c.commentId });
      } else {
        immediate.push(c.commentId);
      }
    }
  };
  for (const c of world.commands) {
    if (deferred.includes(c.commentId) || refused.includes(c.commentId)) continue;
    const auth = authorize(c, authCtx);
    if (auth.kind !== 'accept') continue;
    const confirms = replyById.get(c.commentId)?.confirms;
    let labelIdx = -1;
    let hasShadow = false;
    if (confirms) {
      for (let i = confirms.from; i < confirms.to; i++) {
        if (actions[i]?.kind === 'label' && labelIdx === -1) labelIdx = i;
        if (actions[i]?.kind === 'shadow') hasShadow = true;
      }
    }
    switch (auth.command.verb) {
      case 'hold':
        if (typeof c.target === 'number' && prIds.has(c.target)) {
          recordLabelOrder(c.target, c, labelIdx, !hasShadow);
          const act = labelIdx !== -1 ? actions[labelIdx] : undefined;
          if (act?.kind === 'label' && act.add.includes(world.policy.labels.hold)) addedHoldIdxByCmd.set(c.commentId, labelIdx);
        }
        break;
      case 'release':
        if (typeof c.target === 'number' && prIds.has(c.target)) recordLabelOrder(c.target, c, labelIdx, !hasShadow && !c.holdLabelUnproven);
        break;
      case 'priority':
        if (typeof c.target === 'number' && prIds.has(c.target)) immediate.push(c.commentId);
        break;
      case 'pause':
        if (postMemory.pause.manual !== null) immediate.push(c.commentId);
        break;
      case 'resume':
        immediate.push(c.commentId);
        break;
      default:
        immediate.push(c.commentId);
        break;
    }
  }
  return { immediate, pendingLabel, labelOrders, addedHoldIdxByCmd };
}

/** True when a newer command in the same conflict group already applied on `target`. */
export function isSuperseded(
  appliedOrder: Record<string, { at: Millis; id: number }> | undefined,
  target: number | 'control',
  body: string,
  createdAt: Millis,
  commentId: number,
): boolean {
  const group = conflictGroup(body);
  if (!group) return false;
  const last = appliedOrder?.[`${target}:${group}`];
  return last !== undefined && (createdAt < last.at || (createdAt === last.at && commentId < last.id));
}
