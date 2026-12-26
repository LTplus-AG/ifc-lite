/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CollabSession } from '@ifc-lite/collab';

type Doc = CollabSession['doc'];
export interface StoreyMove { child: string; from: string | null; to: string | null }
interface Note {
  child: string;
  to: string | null;
  author: string;
  revision: number;
  remaining: number;
  seen: Readonly<Record<string, number>>;
}
interface LocalMove { note: Note; batch: object }

const authorId = /^(0|[1-9]\d{0,9})$/;
const validRevision = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const keyFor = (child: string, author: string) => `${child}\n${author}`;
const saw = (observer: Note, observed: Note) => (observer.seen[observed.author] ?? 0) >= observed.revision;

function readNote(key: string, value: unknown): Note | undefined {
  if (value === null || typeof value !== 'object') return;
  const note = value as Partial<Note>;
  if (typeof note.child !== 'string' || typeof note.author !== 'string' || !authorId.test(note.author)
    || key !== keyFor(note.child, note.author) || (note.to !== null && typeof note.to !== 'string')
    || !validRevision(note.revision) || typeof note.remaining !== 'number'
    || !Number.isSafeInteger(note.remaining) || note.remaining < 0 || note.remaining > note.revision
    || !note.seen || typeof note.seen !== 'object' || Array.isArray(note.seen)) return;
  const seen = Object.fromEntries(Object.entries(note.seen).filter(([author, revision]) => authorId.test(author) && validRevision(revision)));
  return { ...note, child: note.child, to: note.to, author: note.author, revision: note.revision, remaining: note.remaining, seen };
}

const sessions = new WeakMap<Doc, ReturnType<typeof watchRoomStoreyNotices>>();
export const roomStoreyNoticesFor = (doc: Doc) => sessions.get(doc);

/** Advisory move notes for #14789. No note is a containment record or a source of placement for a reader. */
export function watchRoomStoreyNotices(doc: Doc, {
  isStorey, notify,
}: {
  isStorey: (path: string) => boolean;
  notify: (children: readonly string[]) => void;
}) {
  const notes = doc.getMap<unknown>('ifclite::storeyMoveNotices');
  const byChild = new Map<string, Map<string, Note>>();
  const local = new Map<string, LocalMove>();
  const index = (key: string, value: unknown) => {
    const split = key.lastIndexOf('\n');
    if (split < 0) return;
    const child = key.slice(0, split), author = key.slice(split + 1);
    const note = readNote(key, value);
    let group = byChild.get(child);
    if (note) {
      if (!group) byChild.set(child, group = new Map());
      group.set(author, note);
    } else if (group?.delete(author) && group.size === 0) {
      byChild.delete(child);
    }
    return child;
  };

  notes.forEach((value, key) => index(key, value));
  const onNotes: Parameters<typeof notes.observe>[0] = (event, txn) => {
    const changed = new Set<string>();
    for (const key of event.keysChanged) {
      const child = index(key, notes.get(key));
      if (child !== undefined) changed.add(child);
    }
    if (txn.local) return;
    const batches = new Map<object, string[]>();
    for (const child of changed) {
      const move = local.get(child);
      if (!move || move.note.remaining === 0) continue;
      const group = [...byChild.get(child)?.values() ?? []];
      const newest = group.filter(note => !group.some(other => other !== note && saw(other, note)));
      if (!newest.some(note => note.author === move.note.author && note.revision === move.note.revision)) {
        local.delete(child);
        continue;
      }
      const conflict = newest.some(note => note.author !== move.note.author && note.remaining > 0 && note.to !== move.note.to);
      if (!conflict) continue;
      let children = batches.get(move.batch);
      if (!children) batches.set(move.batch, children = []);
      children.push(child);
      local.delete(child);
    }
    for (const children of batches.values()) notify(children);
  };
  notes.observe(onNotes);

  const service = {
    record(moves: readonly StoreyMove[], undoing: boolean): () => void {
      const author = String(doc.clientID), batch = {};
      const previous: Array<{ key: string; child: string; raw: unknown; move: LocalMove | undefined }> = [];
      for (const { child, from, to } of moves) {
        if ((from === null && to === null) || (from !== null && !isStorey(from)) || (to !== null && !isStorey(to))) continue;
        const key = keyFor(child, author);
        const raw = notes.get(key);
        const mine = readNote(key, raw);
        const group = [...byChild.get(child)?.values() ?? []];
        const remaining = mine && mine.to === from && group.every(note => note.author === author || saw(mine, note))
          ? mine.remaining : 0;
        const revision = (mine?.revision ?? 0) + 1;
        if (!validRevision(revision)) continue;
        const seen = new Map<string, number>();
        for (const note of group) {
          for (const [peer, count] of Object.entries(note.seen)) seen.set(peer, Math.max(count, seen.get(peer) ?? 0));
          seen.set(note.author, Math.max(note.revision, seen.get(note.author) ?? 0));
        }
        const note = { child, to, author, revision, remaining: undoing ? Math.max(0, remaining - 1) : remaining + 1,
          seen: Object.fromEntries(seen) };
        previous.push({ key, child, raw, move: local.get(child) });
        notes.set(key, note);
        local.set(child, { note, batch });
      }
      return () => {
        for (const { key, child, raw, move } of previous.reverse()) {
          if (raw === undefined) notes.delete(key);
          else notes.set(key, raw);
          if (move) local.set(child, move);
          else local.delete(child);
        }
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
