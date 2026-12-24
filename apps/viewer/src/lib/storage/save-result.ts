/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The result channel for a localStorage write.
 *
 * A `void`-returning save that swallows its own failure lets the UI commit an
 * edit that is gone on the next reload. Every persisted store slice should hand
 * this back to its caller so a component can surface the message.
 *
 * The shape matches the one `lib/clash/persistence.ts` and
 * `lib/scripts/persistence.ts` grew independently; this module is the shared
 * home so new call sites do not add a fourth variant.
 */

import type { TranslationKey } from '@/i18n';
import { refusal, shownRefusal, type RefusalMessage } from '../refusal';

export type SaveFailureReason =
  /** The store is present but out of room. */
  | 'quota'
  /** No usable localStorage at all (blocked cookies / site data, private mode). */
  | 'unavailable'
  /** The value could not be turned into JSON. */
  | 'serialize';

export type SaveResult =
  | { ok: true }
  | SaveFailure<SaveFailureReason>;

/** `message` is English for logs, scripts and the assistant; the interface shows `shownSaveFailure`. */
export interface SaveFailure<Reason extends string> {
  ok: false;
  reason: Reason;
  message: string;
  /** The same statement as a catalogue key (#14777). */
  shown?: RefusalMessage;
}

type SaveKey = Extract<TranslationKey, `notices.save.${string}`>;
/** What was being saved, as the end of a `notices.save.what.*` key. */
export type SaveSubject = SaveKey extends infer Key ? Key extends `notices.save.what.${infer Subject}` ? Subject : never : never;

export function saveFailure<Reason extends string>(reason: Reason, key: SaveKey, params?: RefusalMessage['params']): SaveFailure<Reason> {
  const { reason: message, message: shown } = refusal(key, params);
  return { ok: false, reason, message, shown };
}

/** A failure whose sentence names what was being saved. */
export const saveFailureOf = <Reason extends string>(reason: Reason, key: SaveKey, subject: SaveSubject): SaveFailure<Reason> =>
  saveFailure(reason, key, { what: refusal(`notices.save.what.${subject}`) });

/** What the user reads for a failed save, in the language of this moment. */
export const shownSaveFailure = ({ message, shown }: Pick<SaveFailure<string>, 'message' | 'shown'>): string =>
  shownRefusal({ reason: message, message: shown });

/** Firefox's legacy quota error name; Chrome/Safari use `QuotaExceededError`. */
const QUOTA_ERROR_NAMES = new Set(['QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED']);

/**
 * Serialize `value` and write it to `key`, reporting rather than throwing.
 *
 * `subject` names what was being saved; the message quotes it.
 */
export function saveJson(key: string, value: unknown, subject: SaveSubject, beforeWrite?: () => SaveResult): SaveResult {
  let payload: string | undefined;
  try {
    payload = JSON.stringify(value);
  } catch {
    return saveFailureOf('serialize', 'notices.save.failed', subject);
  }
  // `JSON.stringify` does not throw for a top-level `undefined`, function, or
  // symbol — it returns `undefined` instead. Without this check, `setItem`
  // would stringify that `undefined` itself and store the literal string
  // "undefined", reporting `ok: true` for a value that never round-trips
  // (PR #2091 review) — the same failure-reported-as-success shape #2101
  // fixed one layer up, where the store committed a value storage refused.
  if (payload === undefined) {
    return saveFailureOf('serialize', 'notices.save.failed', subject);
  }
  const allowed = beforeWrite?.();
  if (allowed && !allowed.ok) return allowed;
  try {
    localStorage.setItem(key, payload);
    return { ok: true };
  } catch (err) {
    // A blocked or absent store throws from `setItem` exactly like a full one.
    // Telling a private-mode user their storage is "full" sends them deleting
    // data that would not help, so the two are separated by error name.
    const quota = err instanceof DOMException && QUOTA_ERROR_NAMES.has(err.name);
    return quota
      ? saveFailureOf('quota', 'notices.save.full', subject)
      : saveFailureOf('unavailable', 'notices.save.unavailable', subject);
  }
}
