/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Pure helpers for `CommandCursor` id-range deduplication and cross-tick command ordering (#13786). */

import { authorize, commandVerb, parseCommand } from '../core/commands.js';
import type { Action, Command, DoMemory, Millis, PrState, World } from '../core/world.js';
import type { HoldLabelInfo } from './hold-continuity.js';

/** Maximum merged id intervals kept for evicted commands in `CommandCursor.evictedIds`. */
export const EVICTED_RANGES_MAX = 2_000;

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

/** Compact range-compressed queue of unsent expiry/eviction retry replies per `(target, kind)` (#13786). */
export interface PendingReplyGroup {
  target: number | 'control';
  kind: 'expired' | 'evicted';
  ids: IdRange[];
}

export function addPendingReplies(
  existing: readonly PendingReplyGroup[] | undefined,
  additions: ReadonlyArray<{ target: number | 'control'; inReplyTo: number; kind: 'expired' | 'evicted' }>,
): PendingReplyGroup[] {
  const byKey = new Map<string, { target: number | 'control'; kind: 'expired' | 'evicted'; ranges: IdRange[]; add: number[] }>();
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

export function takePendingReplies(
  groups: readonly PendingReplyGroup[] | undefined,
  limit: number,
): Array<{ target: number | 'control'; inReplyTo: number; kind: 'expired' | 'evicted' }> {
  if (!groups || groups.length === 0 || limit <= 0) return [];
  const cursors = groups
    .filter((g) => g.ids.length > 0)
    .map((g) => ({ g, rangeIdx: 0, id: g.ids[0][0] }));
  const out: Array<{ target: number | 'control'; inReplyTo: number; kind: 'expired' | 'evicted' }> = [];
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

/** Active safeguard state snapshotted when a command first enters `pending`, so a newer safeguard supersedes it (#13786). */
export interface HeldSafeguards {
  safety?: Millis;
  manual?: Millis;
  /** True when `manual` was created in-tick by a `/queue pause` strictly older than this held command (#13786). */
  manualFromOlderCmd?: true;
  /** Control issue number when a `'control'` command entered `pending`, so disabling or switching it invalidates it (#13786). */
  controlIssue?: number;
  budget?: Millis;
  /** Observed presence of the hold label on the PR (`false` when definitively absent on a complete label read). */
  holdLabel?: boolean;
  /** Continuity token of the observed hold label (`id:` / `n:` / `fc:`), so a remove+reapply supersedes delayed releases (#13786). */
  holdToken?: string;
  /** Set while an in-tick older `/queue hold` label write is pending in the journal; promotes `holdLabel` to `true` only once confirmed (#13786). */
  awaitingHoldAdd?: true;
  /** True when `holdLabel: true` was promoted from an older in-tick `/queue hold` before the next timeline read (#13786). */
  promotedHoldAdd?: true;
  /** True when `holdToken` tracks a continuous hold applied by an older `/queue hold` (exempt from timestamp supersession, #13786). */
  holdFromOlderCmd?: true;
  /** Timeline hold counts / filteredCount snapshotted before an in-tick older `/queue hold` add (#13786). */
  holdCountBeforeAdd?: number;
  holdUnlabeledBeforeAdd?: number;
  holdFilteredBeforeAdd?: number;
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
  const holdLabel =
    pr && holdLabelName && info?.unprovenHoldTime !== true
      ? pr.labels.includes(holdLabelName)
        ? true
        : labelsKnown
          ? false
          : undefined
      : undefined;
  const holdToken = holdLabel === true ? info?.token : undefined;
  return {
    ...(safety !== undefined ? { safety } : {}),
    ...(manual !== undefined ? { manual } : {}),
    ...(controlIssue !== undefined ? { controlIssue } : {}),
    ...(budget !== undefined ? { budget } : {}),
    ...(holdLabel !== undefined ? { holdLabel } : {}),
    ...(holdToken !== undefined ? { holdToken } : {}),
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
}

export function appliedCommandIds(
  world: Pick<World, 'commands' | 'prs' | 'policy' | 'switches'>,
  preMemory: DoMemory,
  postMemory: DoMemory,
  actions: readonly Action[],
  deferred: readonly number[],
): AppliedCommandPlan {
  const authCtx = { policy: world.policy, killSwitchOn: world.switches.grokKill !== 'off' };
  const replyById = new Map(actions.flatMap((a) => (a.kind === 'comment' && a.inReplyTo !== null ? [[a.inReplyTo, a]] : [])));
  const prIds = new Set(world.prs.map((p) => p.number));
  const immediate: number[] = [];
  const pendingLabel: number[] = [];
  const labelOrders = new Map<number, { key: string; at: Millis; id: number }>();
  for (const c of world.commands) {
    if (deferred.includes(c.commentId)) continue;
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
        if (typeof c.target !== 'number' || !prIds.has(c.target)) break;
        if (labelIdx !== -1) {
          pendingLabel.push(c.commentId);
          labelOrders.set(labelIdx, { key: `${c.target}:hold`, at: c.createdAt, id: c.commentId });
        } else if (!hasShadow) {
          immediate.push(c.commentId);
        }
        break;
      case 'release': {
        if (typeof c.target !== 'number' || !prIds.has(c.target)) break;
        if (labelIdx !== -1) {
          pendingLabel.push(c.commentId);
          labelOrders.set(labelIdx, { key: `${c.target}:hold`, at: c.createdAt, id: c.commentId });
        } else if (!hasShadow) {
          const refusedBudgetHold = auth.grokRun !== null && Boolean(preMemory.grok?.budgetHolds[String(c.target)]);
          if (!refusedBudgetHold) immediate.push(c.commentId);
        }
        break;
      }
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
  return { immediate, pendingLabel, labelOrders };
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
