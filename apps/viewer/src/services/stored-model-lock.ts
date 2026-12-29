/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shows every tab which stored copies belong to a model that is open or loading (#14851): the entries of
 * `ifc-lite-cache`, and the folders of `ifc-lite-opfs` beside the lock of their own that a reopened model holds.
 *
 * A viewer from before this lock may still be open in another tab and shows nothing. So this version notes each entry
 * it wrote or read while it held the lock. An entry without that note stays.
 */

import { holdShared } from '../lib/storage/in-use-lock.js';

const NOTE_PREFIX = 'ifc-lite:stored-model-lock:';
/** The part of a cache key that names the file. All copies of one file, whatever the load options, have one lock. */
const FILE_OF_KEY = /^ifc-\d+-[0-9a-f]+(?=-)/;
const held = new Map<string, number>();
/** Latest `setCached` write seen in this tab, so same-ms replacements invalidate remembered sizes even without `localStorage` or a held lock. */
const lastWrite = new Map<string, { createdAt: number; writeId: string }>();

const noteValue = (createdAt: number, writeId?: string) => (writeId === undefined ? String(createdAt) : `${createdAt}:${writeId}`);

export const storedModelLock = (key: string): string => `ifc-lite:stored-model:${FILE_OF_KEY.exec(key)?.[0] ?? key}`;

/** Hold the lock of a file's copies until the returned function is called. Null: do not read a copy now. */
export async function takeStoredModel(locks: LockManager, key: string): Promise<(() => void) | null> {
  const name = storedModelLock(key);
  const release = await holdShared(locks, name);
  if (!release) return null;
  held.set(name, (held.get(name) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const others = held.get(name)! - 1;
    if (others) held.set(name, others); else held.delete(name);
    release();
  };
}

/** Record a committed write in this tab so memoized sizes see same-millisecond replacements immediately. */
export function noteCacheWrite(key: string, createdAt: number, writeId: string): void {
  lastWrite.set(key, { createdAt, writeId });
}

/** Note that this version has written or read the entry while it held its lock. */
export function noteLockedUse(key: string, createdAt: number, writeId?: string): void {
  if (!held.has(storedModelLock(key))) return;
  try {
    localStorage.setItem(NOTE_PREFIX + key, noteValue(createdAt, writeId));
  } catch (error) {
    console.debug('[storage] use of a stored model not noted; it is not cleared later:', error);
  }
}

/** Whether everybody who uses this entry holds its lock, as far as can be known. */
export function isLockKnown(key: string, createdAt: number, writeId?: string): boolean {
  try {
    return localStorage.getItem(NOTE_PREFIX + key) === noteValue(createdAt, writeId);
  } catch (error) {
    console.debug('[storage] notes on stored models cannot be read:', error);
    return false;
  }
}

/**
 * Whether a memoized `(key, createdAt, writeId)` still matches the latest write known in this tab or via the shared
 * `localStorage` lock note. False when a same-millisecond replacement wrote a different `writeId`.
 */
export function matchesRememberedWrite(key: string, createdAt: number, writeId?: string): boolean {
  const local = lastWrite.get(key);
  if (local && local.createdAt === createdAt && local.writeId !== writeId) return false;
  try {
    const noted = localStorage.getItem(NOTE_PREFIX + key);
    if (noted !== null && (noted === String(createdAt) || noted.startsWith(`${createdAt}:`)) && noted !== noteValue(createdAt, writeId)) {
      return false;
    }
  } catch (error) {
    console.debug('[storage] notes on stored models cannot be read for revalidation:', error);
  }
  return true;
}

/** After the entry is gone. Without a key: after all entries are gone. */
export function forgetLockedUse(key?: string): void {
  if (key === undefined) lastWrite.clear(); else lastWrite.delete(key);
  try {
    const all = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').filter(name => name.startsWith(NOTE_PREFIX));
    const notes = key === undefined ? all() : [NOTE_PREFIX + key];
    for (const note of notes) localStorage.removeItem(note);
  } catch (error) {
    console.debug('[storage] note on a stored model not removed:', error);
  }
}
