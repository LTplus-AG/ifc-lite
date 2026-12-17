/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hold-label continuity extraction and duplicate-PR snapshot conflict tracking (#13786).
 * Fails closed when GraphQL label history is truncated/unreadable or when duplicate PR copies
 * (listing + batch alias) disagree on headRefOid, hold-label presence, or label continuity.
 */

import type { Millis } from '../core/world.js';
import type { RawPr } from './read-world-query.js';

/** Continuity snapshot of a PR's hold label from its GraphQL label timeline (#13786). */
export interface HoldLabelInfo {
  token?: string;
  appliedAt?: Millis;
  /** True when the latest visible hold-label event is a `LabeledEvent` attributed to a Bot actor (#13786). */
  appliedByBot?: boolean;
  applyCount?: number;
  unlabeledCount?: number;
  filteredCount?: number;
  /** True when GraphQL label history has unreadable/dropped events, so a delayed release cannot prove it postdates the hold (#13786). */
  unprovenHoldTime?: true;
}

const normalizeBotLogin = (login: string): string => login.trim().toLowerCase().replace(/\[bot\]$/, '');

/** Extracts a fail-closed continuity token and latest visible hold timestamp for `holdLabel` from `raw.timelineItems` (#13786). */
export function holdLabelContinuity(raw: RawPr, holdLabel: string, botLogin?: string): HoldLabelInfo {
  const tl = raw.timelineItems;
  const count = tl?.filteredCount;
  if (!tl || typeof count !== 'number' || count < 0) return {};
  const hasUnreadable = tl.nodes.some((n) => n === null || n.label === null || typeof n.label.name !== 'string');
  const complete = !tl.pageInfo?.hasPreviousPage && !tl.pageInfo?.hasNextPage && tl.nodes.length === count && !hasUnreadable;
  let applyCount = 0;
  let unlabeledCount = 0;
  let lastType: 'labeled' | 'unlabeled' | null = null;
  let lastLabeled: NonNullable<(typeof tl.nodes)[number]> | undefined;
  let maxAppliedAt: Millis | undefined;
  let badHoldDate = false;
  for (const n of tl.nodes) {
    if (!n || !n.label || n.label.name !== holdLabel) continue;
    if (n.__typename === 'LabeledEvent') {
      applyCount++;
      lastType = 'labeled';
      lastLabeled = n;
      const parsedAt = typeof n.createdAt === 'string' ? Date.parse(n.createdAt) : Number.NaN;
      if (Number.isFinite(parsedAt)) maxAppliedAt = maxAppliedAt === undefined ? parsedAt : Math.max(maxAppliedAt, parsedAt);
      else badHoldDate = true;
    } else if (n.__typename === 'UnlabeledEvent') {
      unlabeledCount++;
      lastType = 'unlabeled';
    }
  }
  const actorLogin = lastLabeled?.actor?.login;
  const expectedBot = typeof botLogin === 'string' && botLogin.trim().length > 0 ? normalizeBotLogin(botLogin) : null;
  const appliedByBot =
    lastType === 'labeled' &&
    lastLabeled?.actor?.__typename === 'Bot' &&
    typeof actorLogin === 'string' &&
    expectedBot !== null &&
    normalizeBotLogin(actorLogin) === expectedBot;
  const hasHold = raw.labels.nodes.some((l) => l?.name === holdLabel);
  if (hasHold && lastType === 'unlabeled') return {};
  if (!complete) {
    const tailIncomplete =
      Boolean(tl.pageInfo?.hasNextPage) ||
      hasUnreadable ||
      tl.nodes.length < Math.min(100, count) ||
      badHoldDate ||
      (hasHold && maxAppliedAt === undefined);
    return {
      token: `fc:${count}`,
      filteredCount: count,
      appliedByBot,
      ...(maxAppliedAt !== undefined ? { appliedAt: maxAppliedAt } : {}),
      ...(tailIncomplete ? { unprovenHoldTime: true as const } : {}),
    };
  }
  if (!lastLabeled) {
    return {
      token: `fc:${count}`,
      applyCount,
      unlabeledCount,
      filteredCount: count,
      appliedByBot: false,
      ...(hasHold ? { unprovenHoldTime: true as const } : {}),
    };
  }
  const token = lastLabeled.id ? `id:${lastLabeled.id}` : `n:${applyCount}:${maxAppliedAt ?? ''}`;
  return {
    token,
    appliedByBot,
    ...(maxAppliedAt !== undefined ? { appliedAt: maxAppliedAt } : {}),
    ...(badHoldDate || (hasHold && maxAppliedAt === undefined) ? { unprovenHoldTime: true as const } : {}),
    applyCount,
    unlabeledCount,
    filteredCount: count,
  };
}

/** Merges hold-label continuity snapshots across duplicate PR copies (listing + batch alias), failing closed on any conflict (#13786). */
export function mergeHoldLabelInfo(a: HoldLabelInfo, b: HoldLabelInfo): HoldLabelInfo {
  const maxAppliedAt =
    a.appliedAt === undefined ? b.appliedAt : b.appliedAt === undefined ? a.appliedAt : Math.max(a.appliedAt, b.appliedAt);
  const unproven =
    a.unprovenHoldTime === true || b.unprovenHoldTime === true || a.token === undefined || b.token === undefined || a.token !== b.token;
  if (unproven) {
    return { ...(maxAppliedAt !== undefined ? { appliedAt: maxAppliedAt } : {}), unprovenHoldTime: true };
  }
  return {
    token: a.token,
    appliedByBot: a.appliedByBot === true && b.appliedByBot === true,
    ...(maxAppliedAt !== undefined ? { appliedAt: maxAppliedAt } : {}),
    ...(a.applyCount !== undefined && b.applyCount !== undefined && a.applyCount === b.applyCount ? { applyCount: a.applyCount } : {}),
    ...(a.unlabeledCount !== undefined && b.unlabeledCount !== undefined && a.unlabeledCount === b.unlabeledCount ? { unlabeledCount: a.unlabeledCount } : {}),
    ...(a.filteredCount !== undefined && b.filteredCount !== undefined && a.filteredCount === b.filteredCount ? { filteredCount: a.filteredCount } : {}),
  };
}

/** Tracks per-PR duplicate-copy consistency (headRefOid, hold-label presence, label completeness, hold continuity) across GraphQL reads (#13786). */
export class PrCopyTracker {
  readonly observedAt = new Map<number, Millis>();
  readonly labelsIncomplete = new Set<number>();
  readonly holdInfo = new Map<number, HoldLabelInfo>();
  readonly headConflict = new Set<number>();
  readonly holdLabelConflict = new Set<number>();
  private readonly seenHead = new Map<number, string>();
  private readonly seenHasHold = new Map<number, boolean>();

  record(pr: RawPr, holdLabel: string, botLogin: string | undefined, pageDate: number | null): void {
    const prevHead = this.seenHead.get(pr.number);
    if (prevHead !== undefined && prevHead !== pr.headRefOid) this.headConflict.add(pr.number);
    else this.seenHead.set(pr.number, pr.headRefOid);

    const hasHold = pr.labels.nodes.some((l) => l?.name === holdLabel);
    const prevHasHold = this.seenHasHold.get(pr.number);
    if (prevHasHold !== undefined && prevHasHold !== hasHold) {
      this.holdLabelConflict.add(pr.number);
      this.labelsIncomplete.add(pr.number);
    } else {
      this.seenHasHold.set(pr.number, hasHold);
    }
    if (pr.labels.nodes.includes(null) || pr.labels.nodes.length >= 50) this.labelsIncomplete.add(pr.number);

    const info = holdLabelContinuity(pr, holdLabel, botLogin);
    const prevInfo = this.holdInfo.get(pr.number);
    const merged = prevInfo ? mergeHoldLabelInfo(prevInfo, info) : info;
    this.holdInfo.set(
      pr.number,
      this.holdLabelConflict.has(pr.number)
        ? { ...(merged.appliedAt !== undefined ? { appliedAt: merged.appliedAt } : {}), unprovenHoldTime: true }
        : merged,
    );

    if (pageDate !== null) this.observedAt.set(pr.number, Math.max(this.observedAt.get(pr.number) ?? 0, pageDate + 1_000));
  }
}
