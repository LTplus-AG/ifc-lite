/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { saveFailureOf, saveJson, type SaveResult, type SaveSubject } from './save-result.js';

/** Known neighboring rows remain usable; they never prove a complete read. */
export interface LocalLibrarySource<T> {
  phase: 'absent' | 'ready' | 'unreadable' | 'unavailable';
  rows: T[];
  raw: string | null;
}

/** Native family codecs own every migration and validation decision (#7300). */
export function readLocalLibrary<T>(key: string, decode: (value: unknown) => T | null): LocalLibrarySource<T> {
  let raw: string | null;
  try { raw = localStorage.getItem(key); }
  catch (error) {
    console.warn(`[Library] Could not read ${key}; its originals remain untouched.`, error);
    return { phase: 'unavailable', rows: [], raw: null };
  }
  if (raw === null) return { phase: 'absent', rows: [], raw };
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch (error) {
    console.warn(`[Library] Could not parse ${key}; its originals remain untouched.`, error);
    return { phase: 'unreadable', rows: [], raw };
  }
  if (!Array.isArray(parsed)) return { phase: 'unreadable', rows: [], raw };
  const rows: T[] = [];
  let phase: 'ready' | 'unreadable' = 'ready';
  for (const entry of parsed) {
    try {
      const row = decode(entry);
      if (row === null) phase = 'unreadable';
      else rows.push(row);
    } catch (error) {
      console.warn(`[Library] Could not read a saved entry in ${key}; its originals remain untouched.`, error);
      phase = 'unreadable';
    }
  }
  return { phase, rows, raw };
}

/** Fresh source checks precede serialization and the final synchronous write.
 * This is a refusal boundary, not a transaction across browser libraries. */
export function saveLocalLibrary<T>(key: string, value: unknown, source: LocalLibrarySource<T>, subject: SaveSubject): SaveResult {
  const refusal = localLibraryWriteRefusal(source, subject);
  if (refusal) return refusal;
  return saveJson(key, value, subject, () => {
    try {
      if (localStorage.getItem(key) !== source.raw) return saveFailureOf('unavailable', 'notices.save.changedMeanwhile', subject);
      return { ok: true };
    } catch (error) {
      console.warn(`[Library] Could not recheck ${key}; its originals remain untouched.`, error);
      return saveFailureOf('unavailable', 'notices.save.unreadable', subject);
    }
  });
}

/** Refuse incomplete reads before reconciliation or serialization. */
export function localLibraryWriteRefusal<T>(source: LocalLibrarySource<T>, subject: SaveSubject): Extract<SaveResult, { ok: false }> | null {
  if (source.phase === 'unreadable') return saveFailureOf('unavailable', 'notices.save.libraryUnreadable', subject);
  if (source.phase === 'unavailable') return saveFailureOf('unavailable', 'notices.save.unreadableKept', subject);
  return null;
}
