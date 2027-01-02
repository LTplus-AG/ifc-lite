/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CollabSession } from '@ifc-lite/collab';
import {
  MAX_AUTHORS_PER_CHILD,
  MAX_OBSERVED_AUTHORS,
  MAX_OVERFLOWS,
  OVERFLOW_PREFIX,
  ROOM_STOREY_NOTICE_LIMIT,
  acknowledgedClock,
  buildBaseSeen,
  compactBuckets,
  compareOldest,
  keyFor,
  mergeSeenClocks,
  oldestPeer,
  overflowKeyFor,
  readNote,
  readOverflow,
  retireSuperseded,
  validPositive,
  validTrimmedChild,
  type LocalMove,
  type Note,
  type ObservedPeer,
  type Overflow,
  type StoreyMove,
  type StoreyNoticeDetails,
  type TrimBucket,
} from './room-storey-notices-codec';

export { ROOM_STOREY_NOTICE_LIMIT, type StoreyMove, type StoreyNoticeDetails };

type Doc = CollabSession['doc'];

function yjsClock(doc: Doc, clientId: number): number {
  const structs = doc.store.clients.get(clientId);
  if (!structs || structs.length === 0) return 0;
  const last = structs[structs.length - 1];
  return last.id.clock + last.length;
}

const sessions = new WeakMap<Doc, ReturnType<typeof watchRoomStoreyNotices>>();
export const roomStoreyNoticesFor = (doc: Doc) => sessions.get(doc);

/** Advisory move notes for #14789. No note is a containment record or a source of placement for a reader. */
export function watchRoomStoreyNotices(doc: Doc, {
  isStorey, notify, maxNotes = ROOM_STOREY_NOTICE_LIMIT,
}: {
  isStorey: (path: string) => boolean;
  notify: (children: readonly string[], details?: StoreyNoticeDetails) => void;
  maxNotes?: number;
}) {
  const limit = Number.isSafeInteger(maxNotes) && maxNotes >= 1 ? maxNotes : ROOM_STOREY_NOTICE_LIMIT;
  const readBudget = Math.max(limit * 4, 256);
  const maxIndexed = Math.max(limit * 2, 64);
  const selfAuthor = String(doc.clientID);
  const notes = doc.getMap<unknown>('ifclite::storeyMoveNotices');
  const byChild = new Map<string, Map<string, Note>>();
  const liveAuthorCount = new Map<string, number>();
  const overflows = new Map<string, Overflow>();
  const seenOverflow = new Map<string, number>();
  const observedAuthor = new Map<string, ObservedPeer>();
  const local = new Map<string, LocalMove>();
  const revisions = new Map<string, number>();
  let indexedCount = 0, maxSeq = 0, trimCount = 0;
  const liveClock = (author: string) => yjsClock(doc, Number(author));

  const bumpLiveAuthor = (author: string, delta: 1 | -1) => {
    const next = (liveAuthorCount.get(author) ?? 0) + delta;
    if (next <= 0) liveAuthorCount.delete(author);
    else liveAuthorCount.set(author, next);
  };

  const recordObserved = (author: string, c: number, s = 0) => {
    if (c <= 0 && s <= 0) return;
    const prev = observedAuthor.get(author);
    if (prev !== undefined) {
      if (c > prev.c || s > prev.s) observedAuthor.set(author, { ...prev, c: Math.max(c, prev.c), s: Math.max(s, prev.s) });
      return;
    }
    if (observedAuthor.size >= MAX_OBSERVED_AUTHORS) {
      let oldestKey: string | undefined, oldestVal = Infinity;
      for (const [k, v] of observedAuthor) {
        if (k !== selfAuthor && v.s < oldestVal) { oldestKey = k; oldestVal = v.s; }
      }
      if (oldestKey !== undefined && s > oldestVal) observedAuthor.delete(oldestKey);
      else if (author !== selfAuthor) return;
    }
    observedAuthor.set(author, { c, s });
  };

  const absorbNoteClocks = (note: Note, before?: ReadonlyMap<string, ObservedPeer> | null) => {
    recordObserved(note.author, note.c, note.s);
    const peer = observedAuthor.get(note.author);
    if (before && peer && note.author !== selfAuthor && note.c > 0) {
      const clock = acknowledgedClock(note.v, selfAuthor, before);
      if (clock > (peer.acknowledgement?.local ?? 0)) {
        observedAuthor.set(note.author, { ...peer, acknowledgement: { peer: note.c, local: clock } });
      }
    }
    for (const [peer, clock] of Object.entries(note.v)) recordObserved(peer, clock);
  };

  const absorbOverflowClocks = (ov: Overflow) => {
    for (const bucket of ov.b) {
      for (const [peer, clock] of Object.entries(bucket.t)) recordObserved(peer, clock, bucket.s);
      for (const [peer, clock] of Object.entries(bucket.w)) recordObserved(peer, clock);
    }
  };

  const removeNote = (child: string, author: string) => {
    const group = byChild.get(child);
    if (!group?.delete(author)) return;
    indexedCount -= 1;
    bumpLiveAuthor(author, -1);
    if (group.size === 0) byChild.delete(child);
  };

  const indexNote = (key: string, value: unknown): { child?: string; note?: Note; capped: boolean } => {
    if (key.startsWith('\0')) return { capped: false };
    const split = key.lastIndexOf('\n');
    if (split <= 0) return { capped: false };
    const child = key.slice(0, split), author = key.slice(split + 1);
    const note = readNote(key, value);
    if (!note) { removeNote(child, author); return { child, capped: false }; }
    if (note.s > maxSeq) maxSeq = note.s;
    let group = byChild.get(child);
    if (group?.has(author)) { group.set(author, note); return { child, note, capped: false }; }
    let capped = false;
    if (group && group.size >= MAX_AUTHORS_PER_CHILD) {
      capped = true;
      const oldest = oldestPeer(group.values(), selfAuthor);
      if (!oldest || (author !== selfAuthor && note.s <= oldest.s)) return { child, note, capped: true };
      group.delete(oldest.author);
      bumpLiveAuthor(oldest.author, -1);
      indexedCount -= 1;
    }
    if (indexedCount >= maxIndexed && author !== selfAuthor && !local.has(child)) return { child, note, capped: true };
    if (!group) byChild.set(child, group = new Map());
    group.set(author, note);
    bumpLiveAuthor(author, 1);
    indexedCount += 1;
    return { child, note, capped };
  };

  const indexOverflow = (key: string, value: unknown): { overflow?: Overflow; capped: boolean } => {
    if (!key.startsWith(OVERFLOW_PREFIX)) return { capped: false };
    const author = key.slice(OVERFLOW_PREFIX.length);
    const ov = readOverflow(key, value);
    if (!ov) { overflows.delete(author); return { capped: false }; }
    if (ov.s > maxSeq) maxSeq = ov.s;
    if (ov.author === selfAuthor && ov.n > trimCount) trimCount = ov.n;
    if (!overflows.has(author) && overflows.size >= MAX_OVERFLOWS) {
      const oldest = oldestPeer(overflows.values(), selfAuthor);
      if (!oldest || (author !== selfAuthor && ov.s <= oldest.s)) return { overflow: ov, capped: true };
      overflows.delete(oldest.author);
    }
    overflows.set(author, ov);
    return { overflow: ov, capped: false };
  };

  let initScanned = 0;
  notes.forEach((value, key) => {
    if (++initScanned > readBudget) return;
    if (key.startsWith(OVERFLOW_PREFIX)) {
      const { overflow } = indexOverflow(key, value);
      if (overflow) {
        seenOverflow.set(overflow.author, Math.max(seenOverflow.get(overflow.author) ?? 0, overflow.n));
        absorbOverflowClocks(overflow);
      }
    } else {
      const { note } = indexNote(key, value);
      if (note) absorbNoteClocks(note);
    }
  });

  const onNotes: Parameters<typeof notes.observe>[0] = (event, txn) => {
    const observedBefore = txn.local ? null : new Map(observedAuthor);
    const changed = new Set<string>();
    const incomingBuckets: TrimBucket[] = [];
    let cappedOverflow = false, processed = 0;
    for (const key of event.keysChanged) {
      if (++processed > readBudget) { if (!txn.local) cappedOverflow = true; break; }
      const value = notes.get(key);
      if (key.startsWith(OVERFLOW_PREFIX)) {
        const { overflow, capped } = indexOverflow(key, value);
        if (!txn.local && overflow && overflow.author !== selfAuthor) {
          absorbOverflowClocks(overflow);
          const prev = seenOverflow.get(overflow.author) ?? 0;
          if (overflow.n > prev || capped) {
            seenOverflow.set(overflow.author, Math.max(prev, overflow.n));
            for (const bucket of overflow.b) incomingBuckets.push(bucket);
            if (capped) cappedOverflow = true;
          }
        }
        continue;
      }
      const { child, note, capped } = indexNote(key, value);
      if (note) absorbNoteClocks(note, observedBefore);
      if (child !== undefined) changed.add(child);
      if (!txn.local && capped) cappedOverflow = true;
    }
    if (txn.local) return;
    const beforeClock = (author: string) =>
      Math.max(observedBefore!.get(author)?.c ?? 0, txn.beforeState.get(Number(author)) ?? 0);
    const unseenBuckets = incomingBuckets.filter(bucket =>
      bucket.x || Object.entries(bucket.t).some(([a, clock]) => a !== selfAuthor && clock > beforeClock(a)),
    );

    retireSuperseded(local, incomingBuckets, selfAuthor);
    const overlaps: string[] = [];
    for (const child of changed) {
      const move = local.get(child);
      if (!move) continue;
      const group = byChild.get(child);
      let seenByPeer = false, conflict = false;
      if (group) {
        for (const other of group.values()) {
          if (other.author === move.author) continue;
          if ((other.v[move.author] ?? 0) >= move.c || (other.p[move.author] ?? 0) >= move.r) {
            seenByPeer = true;
            break;
          }
          if (other.to !== move.to) conflict = true;
        }
      }
      if (seenByPeer) { local.delete(child); continue; }
      const mine = group?.get(move.author);
      const minePresent = mine !== undefined && mine.r === move.r;
      if (!minePresent && !move.evictedLocally) {
        const myNoteTrimmed = incomingBuckets.some(bucket => (bucket.t[selfAuthor] ?? 0) >= move.c);
        if (!myNoteTrimmed) {
          local.delete(child);
          continue;
        }
        move.evictedLocally = true;
      }
      if (!conflict) continue;
      overlaps.push(child);
      local.delete(child);
    }

    let more = false;
    if (cappedOverflow || unseenBuckets.length > 0) {
      const clocks = unseenBuckets.map(bucket => acknowledgedClock(bucket.w, selfAuthor, observedBefore!));
      for (const move of local.values()) {
        if (!move.overflowWarned && (cappedOverflow || clocks.some(c => move.c > c))) { more = true; break; }
      }
    }
    if (more) for (const move of local.values()) move.overflowWarned = true; // Applies to the entire pending set.
    if (overlaps.length > 0 || more) notify(overlaps, more ? { more: true } : undefined);
  };
  notes.observe(onNotes);

  const service = {
    isStorey,
    record(moves: readonly StoreyMove[], sourceStoreys?: ReadonlySet<string>): () => void {
      const valid = moves.filter(({ from, to }) => !(from === null && to === null)
        && (from === null || sourceStoreys?.has(from) || isStorey(from))
        && (to === null || isStorey(to)));
      if (valid.length === 0) return () => {};

      const previous = new Map<string, unknown>();
      const prevLocal = new Map(local), prevRevisions = new Map(revisions), prevObserved = new Map(observedAuthor);
      const prevMaxSeq = maxSeq, prevTrimCount = trimCount;
      const indexKey = (key: string, value: unknown) =>
        (key.startsWith(OVERFLOW_PREFIX) ? indexOverflow(key, value) : indexNote(key, value));
      const setKey = (key: string, value: unknown) => {
        if (!previous.has(key)) previous.set(key, notes.get(key));
        notes.set(key, value);
        indexKey(key, value);
      };
      const deleteKey = (key: string) => {
        if (!previous.has(key)) previous.set(key, notes.get(key));
        notes.delete(key);
        indexKey(key, undefined);
      };

      const baseSeen = buildBaseSeen(selfAuthor, liveAuthorCount.keys(), overflows.values(), observedAuthor, liveClock);
      const batchClock = yjsClock(doc, doc.clientID) + 1;

      const deduped = new Map<string, StoreyMove>();
      for (const move of valid) { deduped.delete(move.child); deduped.set(move.child, move); }
      const ordered = [...deduped.values()];
      const keepStart = Math.max(0, ordered.length - limit);
      const newBuckets: TrimBucket[] = [];
      let trimmedAny = false, maxTrimmedSeq = 0;

      for (let i = 0; i < ordered.length; i += 1) {
        const { child, to } = ordered[i];
        const myKey = keyFor(child, selfAuthor);
        const existingGroup = byChild.get(child);
        const directSeen = new Map<string, number>();
        const fallbackSeen = new Map<string, number>();
        if (existingGroup) {
          for (const peer of [...existingGroup.values()]) {
            if (peer.author === selfAuthor) {
              for (const [seenPeer, clock] of Object.entries(peer.v)) {
                if (seenPeer === selfAuthor) continue;
                const latest = Math.max(clock, liveClock(seenPeer), observedAuthor.get(seenPeer)?.c ?? 0);
                fallbackSeen.set(seenPeer, Math.max(fallbackSeen.get(seenPeer) ?? 0, latest));
              }
              continue;
            }
            const seenClock = Math.max(peer.c, liveClock(peer.author), observedAuthor.get(peer.author)?.c ?? 0);
            if (seenClock > 0) directSeen.set(peer.author, Math.max(directSeen.get(peer.author) ?? 0, seenClock));
            deleteKey(keyFor(child, peer.author));
          }
        }
        // Prioritize direct superseded peers on this child, then active/trimmed peers, then prior self.v.
        const { seenObj, seenCount } = mergeSeenClocks(directSeen, baseSeen, fallbackSeen);

        const r = Math.max(revisions.get(child) ?? 0, existingGroup?.get(selfAuthor)?.r ?? 0) + 1;
        if (!validPositive(r)) continue;
        const s = ++maxSeq;
        revisions.set(child, r);
        recordObserved(selfAuthor, batchClock, s);

        if (i < keepStart) {
          if (notes.has(myKey)) deleteKey(myKey);
          local.set(child, { author: selfAuthor, to, r, s, c: batchClock, evictedLocally: true, overflowWarned: false });
          trimmedAny = true;
          if (s > maxTrimmedSeq) maxTrimmedSeq = s;
          newBuckets.push({ children: [child], s, t: { [selfAuthor]: batchClock }, w: seenObj, x: false });
          continue;
        }
        const stored: Record<string, unknown> = seenCount > 0 ? { to, r, s, c: batchClock, v: seenObj } : { to, r, s, c: batchClock };
        setKey(myKey, stored);
        local.set(child, { author: selfAuthor, to, r, s, c: batchClock, evictedLocally: false, overflowWarned: false });
      }

      const live: Array<{ key: string; note: Note }> = [];
      let scanned = 0;
      notes.forEach((value, key) => {
        if (key.startsWith(OVERFLOW_PREFIX) || ++scanned > readBudget) return;
        const parsed = readNote(key, value);
        if (!parsed) { deleteKey(key); return; }
        live.push({ key, note: parsed });
      });
      if (live.length > limit) {
        live.sort((a, b) => compareOldest({ s: a.note.s, key: a.key }, { s: b.note.s, key: b.key }));
        for (let i = 0; i < live.length - limit; i += 1) {
          const { key, note } = live[i];
          deleteKey(key);
          trimmedAny = true;
          if (note.s > maxTrimmedSeq) maxTrimmedSeq = note.s;
          newBuckets.push({ children: [note.child], s: note.s, t: { [note.author]: note.c }, w: note.v, x: false });
          if (note.author === selfAuthor) {
            const held = local.get(note.child);
            if (held && held.r === note.r) local.set(note.child, { ...held, evictedLocally: true });
          }
        }
      }

      if (trimmedAny) {
        let highestOverflowSeq = maxTrimmedSeq;
        const allBuckets: TrimBucket[] = [];
        for (const ov of [...overflows.values()]) {
          if (ov.s > highestOverflowSeq) highestOverflowSeq = ov.s;
          for (const bucket of ov.b) allBuckets.push(bucket);
          if (ov.author !== selfAuthor) deleteKey(overflowKeyFor(ov.author));
        }
        for (const bucket of newBuckets) allBuckets.push(bucket);
        const compacted = compactBuckets(allBuckets).map(bucket => {
          const entry: Record<string, unknown> = { s: bucket.s, t: bucket.t, w: bucket.w };
          if (bucket.children?.length && Object.keys(bucket.w).length) entry.children = bucket.children.filter(validTrimmedChild);
          if (bucket.x) entry.x = 1;
          return entry;
        });
        trimCount += 1;
        setKey(overflowKeyFor(selfAuthor), { s: highestOverflowSeq, n: trimCount, b: compacted });
      }

      return () => {
        for (const [key, raw] of [...previous.entries()].reverse()) {
          if (raw === undefined) notes.delete(key);
          else notes.set(key, raw);
          indexKey(key, raw);
        }
        local.clear();
        for (const [k, v] of prevLocal) local.set(k, v);
        revisions.clear();
        for (const [k, v] of prevRevisions) revisions.set(k, v);
        observedAuthor.clear();
        for (const [k, v] of prevObserved) observedAuthor.set(k, v);
        maxSeq = prevMaxSeq;
        trimCount = prevTrimCount;
      };
    },
    detach() {
      notes.unobserve(onNotes);
      sessions.delete(doc);
    },
  };
  sessions.set(doc, service);
  return service;
}
