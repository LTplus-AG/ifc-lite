/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Codec, bounds, and causal-clock helpers for `ifclite::storeyMoveNotices` (#14789). */

export interface StoreyMove { child: string; from: string | null; to: string | null }
export interface StoreyNoticeDetails { readonly more?: boolean }

/** Maximum live per-element advisory notes kept in `ifclite::storeyMoveNotices`. */
export const ROOM_STOREY_NOTICE_LIMIT = 256;
export const MAX_AUTHORS_PER_CHILD = 16;
export const MAX_PARENTS = 16;
/** A fold can keep one peer more than either vector has: each bucket's only author, known to the other bucket. */
const MAX_WATERMARKS = 2 * MAX_PARENTS;
export const MAX_BUCKETS = 32;
export const MAX_OVERFLOWS = 32;
export const MAX_OBSERVED_AUTHORS = 1024;
export const OVERFLOW_PREFIX = '\0overflow\n';

export interface Note {
  child: string;
  to: string | null;
  author: string;
  r: number;
  s: number;
  /** Author's Yjs client clock when this note was written (exact across supersedes/reopens). */
  c: number;
  /** Highest observed Yjs clock per peer when this note was written. */
  v: Readonly<Record<string, number>>;
  /** Legacy per-author revision map for rooms saved before compact `v`. */
  p: Readonly<Record<string, number>>;
}

export interface LocalMove {
  author: string;
  to: string | null;
  r: number;
  s: number;
  c: number;
  evictedLocally: boolean;
  overflowWarned: boolean;
}

export interface TrimBucket {
  /** Children whose trimmed edits saw every clock in w. Absence proves nothing. */
  children?: readonly string[];
  /** Highest Lamport sequence of notes trimmed in this bucket (global age for folding order). */
  s: number;
  /** Highest trimmed Yjs client clock per author in this bucket. */
  t: Readonly<Record<string, number>>;
  /** Lowest seen Yjs client clock per peer across all notes trimmed in this bucket. */
  w: Readonly<Record<string, number>>;
  /** True when the bucket's trimmed-author map exceeded MAX_PARENTS. */
  x: boolean;
}

export interface ObservedPeer {
  c: number;
  s: number;
  /** A note at this peer clock acknowledged our local clock. Never advance them independently. */
  acknowledgement?: { peer: number; local: number };
}

// A capped vector may omit us after many reopens. If it includes a note
// that already saw us, the writer saw at least that same local revision.
// Only use acknowledgements known before delivery: a later note by the
// same peer cannot retroactively explain an earlier conflicting move.
export function acknowledgedClock(
  vector: Readonly<Record<string, number>>,
  self: string,
  observed: ReadonlyMap<string, ObservedPeer>,
): number {
  let clock = vector[self] ?? 0;
  for (const [peer, through] of Object.entries(vector)) {
    const ack = observed.get(peer)?.acknowledgement;
    if (ack && through >= ack.peer) clock = Math.max(clock, ack.local);
  }
  return clock;
}

export interface Overflow {
  author: string;
  s: number;
  n: number;
  b: readonly TrimBucket[];
}

const authorId = /^(0|[1-9]\d{0,9})$/;
export const validPositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
export const validNonNegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export const keyFor = (child: string, author: string) => `${child}\n${author}`;
export const overflowKeyFor = (author: string) => `${OVERFLOW_PREFIX}${author}`;
export const compareOldest = (a: { s: number; key: string }, b: { s: number; key: string }) =>
  (a.s - b.s) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

function readClockMap(raw: unknown, { allowZero = false, max = MAX_PARENTS } = {}): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  let count = 0;
  for (const key in raw as Record<string, unknown>) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const seq = (raw as Record<string, unknown>)[key];
    if (!authorId.test(key) || !validNonNegative(seq) || (!allowZero && seq === 0)) continue;
    out[key] = seq;
    if (++count >= max) break;
  }
  return out;
}

export function topClocks(entries: Iterable<readonly [string, number]>): { clocks: Record<string, number>; truncated: boolean } {
  const list = [...entries];
  const truncated = list.length > MAX_PARENTS;
  if (truncated) list.sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { clocks: Object.fromEntries(list.slice(0, MAX_PARENTS)), truncated };
}

export function clockSignature(clocks: Readonly<Record<string, number>>): string {
  return Object.entries(clocks)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}:${v}`)
    .join(',');
}

function onlyBucketAuthor(bucket: TrimBucket): string | undefined {
  if (bucket.x) return undefined;
  let single: string | undefined;
  for (const key in bucket.t) {
    if (!Object.prototype.hasOwnProperty.call(bucket.t, key)) continue;
    if (single !== undefined) return undefined;
    single = key;
  }
  return single;
}

function effectiveSeen(bucket: TrimBucket, onlyAuthor: string | undefined, peer: string): number {
  return onlyAuthor === peer ? Infinity : (bucket.w[peer] ?? 0);
}

function foldLoss(a: TrimBucket, b: TrimBucket): number {
  const onlyA = onlyBucketAuthor(a), onlyB = onlyBucketAuthor(b);
  let loss = 0;
  for (const k in a.w) {
    if (!Object.prototype.hasOwnProperty.call(a.w, k)) continue;
    const va = effectiveSeen(a, onlyA, k), vb = effectiveSeen(b, onlyB, k);
    if (va !== vb && Number.isFinite(va) && Number.isFinite(vb)) loss += 1;
  }
  for (const k in b.w) {
    if (!Object.prototype.hasOwnProperty.call(b.w, k) || Object.prototype.hasOwnProperty.call(a.w, k)) continue;
    const va = effectiveSeen(a, onlyA, k), vb = effectiveSeen(b, onlyB, k);
    if (va !== vb && Number.isFinite(va) && Number.isFinite(vb)) loss += 1;
  }
  return loss;
}

function maxClock(clocks: Readonly<Record<string, number>>): number {
  let best = 0;
  for (const k in clocks) {
    if (Object.prototype.hasOwnProperty.call(clocks, k) && clocks[k] > best) best = clocks[k];
  }
  return best;
}

export function buildBaseSeen(
  selfAuthor: string,
  liveAuthors: Iterable<string>,
  overflows: Iterable<Overflow>,
  observed: ReadonlyMap<string, ObservedPeer>,
  liveClock: (author: string) => number,
): Record<string, number> {
  const liveSet = new Set<string>();
  const liveEntries: Array<[string, number, number]> = [];
  for (const author of liveAuthors) {
    if (author === selfAuthor) continue;
    liveSet.add(author);
    const info = observed.get(author);
    const c = Math.max(liveClock(author), info?.c ?? 0);
    if (c > 0) liveEntries.push([author, c, info?.s ?? 0]);
  }
  liveEntries.sort((a, b) => (b[2] - a[2]) || (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const baseSeen: Record<string, number> = {};
  let count = 0;
  for (const [peer, c] of liveEntries) {
    baseSeen[peer] = c;
    if (++count >= MAX_PARENTS) return baseSeen;
  }
  const trimmedPeers = new Set<string>();
  for (const ov of overflows) {
    for (const bucket of ov.b) {
      for (const author of Object.keys(bucket.t)) {
        if (author !== selfAuthor && !liveSet.has(author)) trimmedPeers.add(author);
      }
    }
  }
  const trimmedEntries: Array<[string, number, number]> = [];
  for (const peer of trimmedPeers) {
    const info = observed.get(peer);
    const c = Math.max(liveClock(peer), info?.c ?? 0);
    if (c > 0) trimmedEntries.push([peer, c, info?.s ?? 0]);
  }
  trimmedEntries.sort((a, b) => (b[2] - a[2]) || (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [peer, c] of trimmedEntries) {
    if (count >= MAX_PARENTS) break;
    baseSeen[peer] = c;
    count += 1;
  }
  return baseSeen;
}

export function mergeSeenClocks(
  directSeen: ReadonlyMap<string, number>,
  baseSeen: Readonly<Record<string, number>>,
  fallbackSeen: ReadonlyMap<string, number>,
): { seenObj: Record<string, number>; seenCount: number } {
  const seenObj: Record<string, number> = {};
  let seenCount = 0;
  for (const [peer, c] of directSeen) {
    seenObj[peer] = c;
    if (++seenCount >= MAX_PARENTS) return { seenObj, seenCount };
  }
  for (const [peer, c] of Object.entries(baseSeen)) {
    if (seenObj[peer] !== undefined) continue;
    seenObj[peer] = c;
    if (++seenCount >= MAX_PARENTS) return { seenObj, seenCount };
  }
  for (const [peer, c] of fallbackSeen) {
    if (seenObj[peer] !== undefined) continue;
    seenObj[peer] = c;
    if (++seenCount >= MAX_PARENTS) break;
  }
  return { seenObj, seenCount };
}

export function foldBuckets(a: TrimBucket, b: TrimBucket): TrimBucket {
  const t = new Map<string, number>();
  for (const [k, v] of Object.entries(a.t)) t.set(k, v);
  for (const [k, v] of Object.entries(b.t)) t.set(k, Math.max(v, t.get(k) ?? 0));
  if (t.size > 4) {
    let remainingA = Object.keys(a.t).length;
    let remainingB = Object.keys(b.t).length;
    for (const [k, c] of [...t]) {
      const inA = a.t[k] !== undefined, inB = b.t[k] !== undefined;
      if (inA && !inB && remainingB > 0 && (b.w[k] ?? 0) >= c) {
        t.delete(k);
        remainingA -= 1;
      } else if (inB && !inA && remainingA > 0 && (a.w[k] ?? 0) >= c) {
        t.delete(k);
        remainingB -= 1;
      }
    }
  }
  const mergedT = topClocks(t);
  const onlyA = onlyBucketAuthor(a), onlyB = onlyBucketAuthor(b);
  const w: Record<string, number> = {};
  const peers = new Set<string>([...Object.keys(a.w), ...Object.keys(b.w)]);
  for (const k of peers) {
    const min = Math.min(effectiveSeen(a, onlyA, k), effectiveSeen(b, onlyB, k));
    if (Number.isFinite(min) && min > 0) w[k] = min;
  }
  // effectiveSeen treats an author's own bucket as infinity for overflow
  // comparisons. That cannot prove a different editor superseded a child.
  const children = new Set<string>();
  for (const part of [a, b]) {
    if (Object.keys(w).length && Object.entries(w).every(([k, c]) => (part.w[k] ?? 0) >= c)) {
      for (const child of part.children ?? []) children.add(child);
    }
  }
  return { children: [...children].slice(-MAX_PARENTS), s: Math.max(a.s, b.s), t: mergedT.clocks, w, x: a.x || b.x || mergedT.truncated };
}

export function compactBuckets(buckets: readonly TrimBucket[]): TrimBucket[] {
  const bySig = new Map<string, TrimBucket>();
  const order: string[] = [];
  for (const bucket of buckets) {
    const sig = clockSignature(bucket.w);
    const existing = bySig.get(sig);
    if (existing) {
      bySig.set(sig, foldBuckets(existing, bucket));
    } else {
      bySig.set(sig, bucket);
      order.push(sig);
    }
  }
  const list = order.map(sig => bySig.get(sig)!);
  list.sort((a, b) => a.s - b.s);
  // First merge exact zero-loss pairs (no watermark downgrade for any peer).
  for (let i = 0; i < list.length && list.length > MAX_BUCKETS; i += 1) {
    for (let j = i + 1; j < list.length && list.length > MAX_BUCKETS; j += 1) {
      if (foldLoss(list[i], list[j]) === 0) {
        list[i] = foldBuckets(list[i], list[j]);
        list.splice(j, 1);
        j -= 1;
      }
    }
  }
  // A nonadjacent fold keeps the earlier slot but takes the later sequence.
  // Restore age order before folding the oldest pair by position.
  if (list.length > MAX_BUCKETS) list.sort((a, b) => a.s - b.s);
  while (list.length > MAX_BUCKETS) {
    const folded = foldBuckets(list[0], list[1]);
    list.splice(0, 2, folded);
  }
  return list;
}

export function readNote(key: string, value: unknown): Note | undefined {
  if (key.startsWith('\0') || value === null || typeof value !== 'object' || Array.isArray(value)) return;
  const split = key.lastIndexOf('\n');
  if (split <= 0) return;
  const child = key.slice(0, split), author = key.slice(split + 1);
  if (!authorId.test(author)) return;
  const record = value as Record<string, unknown>;
  const to = record.to;
  if (to !== null && typeof to !== 'string') return;
  if (validPositive(record.r) && validNonNegative(record.s)) {
    const c = validPositive(record.c) ? record.c : record.s;
    return { child, author, to, r: record.r, s: record.s, c, v: readClockMap(record.v), p: readClockMap(record.p) };
  }
  // Rooms saved before compact notes stored `{ child, author, to, revision, seen }` without `s`.
  if (record.child === child && record.author === author && validPositive(record.revision)) {
    return { child, author, to, r: record.revision, s: 0, c: 0, v: {}, p: readClockMap(record.seen) };
  }
  return;
}

// Limit the extra path payload on both write and read. Longer paths
// retain the original conservative overflow behaviour.
export const validTrimmedChild = (child: unknown): child is string => typeof child === 'string' && child.length <= 512;

function readBucket(raw: unknown): TrimBucket | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const record = raw as Record<string, unknown>;
  const t = readClockMap(record.t, { allowZero: true });
  const s = validNonNegative(record.s) ? record.s : maxClock(t);
  // A watermark alone cannot prove that another author edited this child.
  // Drop invalid witnesses before folding could lend them an unrelated author.
  const children = maxClock(t) > 0 && Array.isArray(record.children)
    ? record.children.slice(0, MAX_PARENTS).filter(validTrimmedChild)
    : [];
  // Keys come in numeric order, so a lower limit forgets the peer with the highest client id, and warns it for nothing.
  return { children, s, t, w: readClockMap(record.w, { max: MAX_WATERMARKS }), x: Boolean(record.x) };
}

export function readOverflow(key: string, value: unknown): Overflow | undefined {
  if (!key.startsWith(OVERFLOW_PREFIX) || value === null || typeof value !== 'object' || Array.isArray(value)) return;
  const author = key.slice(OVERFLOW_PREFIX.length);
  const record = value as Record<string, unknown>;
  if (!authorId.test(author) || !validNonNegative(record.s) || !validPositive(record.n)) return;
  if (Array.isArray(record.b)) {
    const b: TrimBucket[] = [];
    for (let i = 0; i < record.b.length && b.length < MAX_BUCKETS; i += 1) {
      const parsed = readBucket(record.b[i]);
      if (parsed) b.push(parsed);
    }
    if (record.b.length > MAX_BUCKETS) b.push({ s: record.s, t: {}, w: {}, x: true });
    return { author, s: record.s, n: record.n, b };
  }
  return { author, s: record.s, n: record.n, b: [{ s: record.s, t: {}, w: {}, x: true }] };
}

export function oldestPeer<T extends { author: string; s: number }>(items: Iterable<T>, selfAuthor: string): T | undefined {
  let oldest: T | undefined;
  for (const item of items) {
    if (item.author === selfAuthor) continue;
    if (!oldest || item.s < oldest.s || (item.s === oldest.s && item.author < oldest.author)) oldest = item;
  }
  return oldest;
}

/** A later edit to the same child retires our pending move even if the
 * edit itself was trimmed before it reached us. Merely trimming our
 * note, or seeing our move on a different child, is insufficient. */
export function retireSuperseded(
  local: Map<string, LocalMove>, incoming: readonly TrimBucket[], self: string,
): void {
  for (const bucket of incoming) {
    const clock = bucket.w[self];
    if (!clock) continue;
    for (const child of bucket.children ?? []) {
      const move = local.get(child);
      if (move && move.c <= clock) local.delete(child);
    }
  }
}
