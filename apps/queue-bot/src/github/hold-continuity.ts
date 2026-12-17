/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hold-label continuity extraction and duplicate-PR snapshot conflict tracking (#13786).
 * Fails closed when GraphQL label history is truncated/unreadable or when duplicate PR copies
 * (listing + batch alias) disagree on headRefOid, hold-label presence, or label continuity.
 */

import type { Millis } from '../core/world.js';
import type { GitHubClient } from './client.js';
import { BudgetExceededError, RateLimitError } from './errors.js';
import { linkRel } from './http-util.js';
import { MAX_LABEL_EVENT_PAGES } from './label-provenance.js';
import type { RawPr } from './read-world-query.js';
import { QUEUE_ACTION_REQUEST_RESERVE } from './workflow-approval.js';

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
  /** True when duplicate PR copies disagreed on hold-label presence (`holdLabelConflict`), so REST fallback must stay closed (#13786). */
  labelConflict?: true;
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
      tl.nodes.length > count ||
      (count > tl.nodes.length && tl.pageInfo?.hasPreviousPage !== true) ||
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
        ? { ...(merged.appliedAt !== undefined ? { appliedAt: merged.appliedAt } : {}), unprovenHoldTime: true, labelConflict: true }
        : merged,
    );

    if (pageDate !== null) this.observedAt.set(pr.number, Math.max(this.observedAt.get(pr.number) ?? 0, pageDate + 1_000));
  }
}

/** Result of looking up the active hold label's latest `labeled` timestamp via REST `/issues/{pr}/events` (#13786). */
export type RestHoldLookup =
  | { kind: 'dated'; appliedAt: Millis }
  | { kind: 'unproven' }
  | { kind: 'unread' };

interface RestHoldEvent {
  event?: string;
  created_at?: string;
  label?: { name?: string } | null;
}

function scanHoldPage(events: unknown, holdLabel: string): RestHoldLookup | 'continue' {
  if (!Array.isArray(events)) return { kind: 'unread' };
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i] as RestHoldEvent | null;
    if (e === null || typeof e !== 'object') return { kind: 'unread' };
    if (e.event !== 'labeled' && e.event !== 'unlabeled') continue;
    if (e.label === null || typeof e.label?.name !== 'string') return { kind: 'unproven' };
    if (e.label.name !== holdLabel) continue;
    if (e.event === 'unlabeled') return { kind: 'unproven' };
    const at = typeof e.created_at === 'string' ? Date.parse(e.created_at) : Number.NaN;
    return Number.isFinite(at) ? { kind: 'dated', appliedAt: at } : { kind: 'unproven' };
  }
  return 'continue';
}

/**
 * Walks REST issue events newest-page-first (up to `MAX_LABEL_EVENT_PAGES`, respecting the action reserve)
 * to date the active `holdLabel` when GraphQL `timelineItems` is incomplete (#13786).
 */
export async function resolveHoldAppliedAtFromRest(
  client: GitHubClient,
  api: string,
  pr: number,
  holdLabel: string,
): Promise<RestHoldLookup> {
  const canTake = (): boolean => client.remainingBudget > QUEUE_ACTION_REQUEST_RESERVE;
  try {
    if (!canTake()) return { kind: 'unread' };
    const first = await client.get<RestHoldEvent[]>(`${api}/issues/${pr}/events`, { query: { per_page: 100 }, cache: false, retry: false });
    const firstLink = first.headers.get('link');
    const last = linkRel(firstLink, 'last', client.baseUrl);
    if (!last && linkRel(firstLink, 'next', client.baseUrl)) return { kind: 'unread' };
    if (!last) {
      const hit = scanHoldPage(first.data, holdLabel);
      return hit === 'continue' ? { kind: 'unproven' } : hit;
    }
    let url: string | undefined = last;
    for (let read = 1; url && read <= MAX_LABEL_EVENT_PAGES; read++) {
      if (!canTake()) return { kind: 'unread' };
      const page = await client.get<RestHoldEvent[]>(url, { cache: false, retry: false });
      const link = page.headers.get('link');
      if (read === 1 && linkRel(link, 'next', client.baseUrl)) return { kind: 'unread' };
      const hit = scanHoldPage(page.data, holdLabel);
      if (hit !== 'continue') return hit;
      url = linkRel(link, 'prev', client.baseUrl);
    }
    return { kind: 'unproven' };
  } catch (error) {
    if (error instanceof RateLimitError || error instanceof BudgetExceededError) throw error;
    /* swallow-ok: transient REST event read failure holds the release command rather than expiring or applying it */
    return { kind: 'unread' };
  }
}

export type ReleaseHoldVerdict = 'allow' | 'expire' | 'hold-rest' | 'unproven-hold';

/** Per-tick memoized REST hold lookup and incomplete-timeline release evaluator (#13786). */
export function makeIncompleteHoldReleaseCheck(client: GitHubClient, api: string, holdLabel: string) {
  const cache = new Map<number, Promise<RestHoldLookup>>();
  const lookup = (pr: number): Promise<RestHoldLookup> => {
    let p = cache.get(pr);
    if (!p) cache.set(pr, (p = resolveHoldAppliedAtFromRest(client, api, pr, holdLabel)));
    return p;
  };
  return async (pr: number, createdAt: Millis, info: HoldLabelInfo | undefined, authorCanWrite: boolean): Promise<ReleaseHoldVerdict> => {
    if (info?.appliedAt !== undefined && createdAt <= info.appliedAt) return 'expire';
    if (!authorCanWrite) return 'allow';
    const rest = await lookup(pr);
    if (rest.kind === 'unread') return 'hold-rest';
    if (rest.kind === 'unproven') return 'unproven-hold';
    const appliedAt = info?.appliedAt !== undefined ? Math.max(info.appliedAt, rest.appliedAt) : rest.appliedAt;
    return createdAt <= appliedAt ? 'expire' : 'allow';
  };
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
  awaitingHoldAddIdx?: number;
  /** Transient marker that an earlier confirmed ADD in this tick transitioned the hold label `false -> true` (#13786). */
  inTickHoldAdded?: true;
  /** True when `holdLabel: true` was promoted from an older in-tick `/queue hold` before the next timeline read (#13786). */
  promotedHoldAdd?: true;
  /** True when `holdToken` tracks a continuous hold applied by an older `/queue hold` (exempt from timestamp supersession, #13786). */
  holdFromOlderCmd?: true;
  /** Timeline hold counts / filteredCount snapshotted before an in-tick older `/queue hold` add (#13786). */
  holdCountBeforeAdd?: number;
  holdUnlabeledBeforeAdd?: number;
  holdFilteredBeforeAdd?: number;
  /** True when held solely because REST hold-label history was transiently unreadable (#13786). */
  awaitingRestHold?: true;
}

function stripHoldBaseline(h: HeldSafeguards): HeldSafeguards {
  const { holdCountBeforeAdd: _c, holdUnlabeledBeforeAdd: _u, holdFilteredBeforeAdd: _f, inTickHoldAdded: _i, ...rest } = h;
  return rest;
}

/** Updates `heldAt` after a hold-label DELETE succeeds (`confirmedRemoved = false` when 404 already-absent, #13786). */
export function applyHoldRemoveToHeldAt(heldAt: HeldSafeguards, confirmedRemoved: boolean): HeldSafeguards {
  const { holdToken: _t, promotedHoldAdd: _p, holdFromOlderCmd: _o, awaitingRestHold: _r, inTickHoldAdded, ...rest } = heldAt;
  if (!rest.awaitingHoldAdd) return { ...stripHoldBaseline(rest), holdLabel: false };
  if (!confirmedRemoved) {
    // 404 on an already-absent label creates no UnlabeledEvent: preserve baseline; if it was present/unknown, fail closed.
    return rest.holdLabel === false ? { ...rest, holdLabel: false } : { ...stripHoldBaseline(rest), holdLabel: false };
  }
  if (rest.holdLabel !== true) return { ...stripHoldBaseline(rest), holdLabel: false };
  const addDelta = inTickHoldAdded ? 1 : 0;
  return {
    ...rest,
    holdLabel: false,
    ...(rest.holdCountBeforeAdd !== undefined ? { holdCountBeforeAdd: rest.holdCountBeforeAdd + addDelta } : {}),
    ...(rest.holdUnlabeledBeforeAdd !== undefined ? { holdUnlabeledBeforeAdd: rest.holdUnlabeledBeforeAdd + 1 } : {}),
    ...(rest.holdFilteredBeforeAdd !== undefined ? { holdFilteredBeforeAdd: rest.holdFilteredBeforeAdd + 1 + addDelta } : {}),
  };
}

/** Updates an `awaitingHoldAdd` `heldAt` after a hold-label ADD succeeds, distinguishing transitions from redundant ADDs (#13786). */
export function applyHoldAddToHeldAt(heldAt: HeldSafeguards, itemIdx?: number): HeldSafeguards {
  if (itemIdx !== undefined && heldAt.awaitingHoldAddIdx !== undefined && itemIdx > heldAt.awaitingHoldAddIdx) return heldAt;
  const isFinal = itemIdx === undefined || heldAt.awaitingHoldAddIdx === undefined || itemIdx === heldAt.awaitingHoldAddIdx;
  if (heldAt.holdLabel === true) {
    if (!isFinal) return heldAt;
    const { awaitingHoldAdd: _a, awaitingHoldAddIdx: _i, inTickHoldAdded, ...rest } = heldAt;
    if (inTickHoldAdded) {
      const { holdToken: _t, holdFromOlderCmd: _o, awaitingRestHold: _r, ...clean } = rest;
      return { ...clean, holdLabel: true, promotedHoldAdd: true };
    }
    return stripHoldBaseline(rest);
  }
  if (heldAt.holdLabel === false) {
    if (!isFinal) return { ...heldAt, holdLabel: true, inTickHoldAdded: true };
    const { awaitingHoldAdd: _a, awaitingHoldAddIdx: _i, inTickHoldAdded: _in, holdToken: _t, holdFromOlderCmd: _o, awaitingRestHold: _r, ...rest } = heldAt;
    return { ...rest, holdLabel: true, promotedHoldAdd: true };
  }
  // Prior hold presence was unknown: cannot prove whether this ADD created a LabeledEvent; fail closed.
  const { awaitingHoldAdd: _a, awaitingHoldAddIdx: _i, holdToken: _t, holdFromOlderCmd: _o, awaitingRestHold: _r, ...rest } = stripHoldBaseline(heldAt);
  return isFinal
    ? { ...rest, holdLabel: true, promotedHoldAdd: true }
    : { ...rest, awaitingHoldAdd: true, ...(heldAt.awaitingHoldAddIdx !== undefined ? { awaitingHoldAddIdx: heldAt.awaitingHoldAddIdx } : {}), holdLabel: true };
}

/** Fails closed on an `awaitingHoldAdd` baseline after an ambiguous (unknown-outcome) hold-label write failure (#13786). */
export function invalidateAwaitingHoldOnHeldAt(heldAt: HeldSafeguards): HeldSafeguards {
  const { holdLabel: _l, holdToken: _t, promotedHoldAdd: _p, holdFromOlderCmd: _o, awaitingRestHold: _r, ...rest } = stripHoldBaseline(heldAt);
  return rest;
}

/** Finalizes remaining `awaitingHoldAdd` entries at tick end, promoting an active unremoved in-tick hold if one stands (#13786). */
export function clearAwaitingHoldOnHeldAt(heldAt: HeldSafeguards): HeldSafeguards {
  const { awaitingHoldAdd: _a, awaitingHoldAddIdx: _i, inTickHoldAdded, ...rest } = heldAt;
  if (inTickHoldAdded) {
    const { holdToken: _t, holdFromOlderCmd: _o, awaitingRestHold: _r, ...clean } = rest;
    return { ...clean, holdLabel: true, promotedHoldAdd: true };
  }
  return stripHoldBaseline(rest);
}
