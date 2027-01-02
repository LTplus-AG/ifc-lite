/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The width limit on one STEP record (#13610), as this package reports it. */

import { createLogger } from '@ifc-lite/data';
import { stepRecordWidthRefusal } from '@ifc-lite/encoding';
import type { EntityRef } from './types.js';
import type { UnreadRecord } from './unread-records.js';

const log = createLogger('EntityExtractor');

/** Byte offsets of the records already reported, per source. */
const reportedIn = new WeakMap<object, Set<number>>();
/** Structured unread metadata keyed by the same `reported` set, per byte offset. */
const detailsBySet = new WeakMap<Set<number>, Map<number, UnreadRecord>>();

/** Structured unread records captured alongside the byte offsets in `reported`. */
export function reportedUnreadRecords(reported: Set<number>): Map<number, UnreadRecord> {
  let details = detailsBySet.get(reported);
  if (!details) detailsBySet.set(reported, details = new Map());
  return details;
}

/** The reported records of one source. The readers of a load share the source
 * and so report a record once. A reader keeps this set, not the source. A model
 * without its file has no source, and its reader gets a set of its own. */
export function reportedRecords(source: object | undefined): Set<number> {
  const known = source && reportedIn.get(source);
  if (known) return known;
  const reported = new Set<number>();
  if (source) reportedIn.set(source, reported);
  return reported;
}

/** Keep the reports on `source` in `reported` from now on. A load starts a set
 * of its own, as an earlier load of the same source has reported for itself,
 * and gives it to the source of its store, which may be another object. */
export function keepReportsIn(source: object, reported: Set<number>): void {
  reportedIn.set(source, reported);
}

/** The `onDiagnostic` line for the records a load refused. `more`: an earlier line named others. */
export function refusedMessage(count: number, more = false): string {
  return `refused: ${count}${more ? ' more' : ''} record${count === 1 ? ' is' : 's are'} too wide to build`;
}

/** Whether a record holds too many values to build, reported the first time.
 * `open` is the index just past the `(` that opens its attributes in `text`. */
export function reportTooWide(reported: Set<number>, ref: EntityRef, text: string, open: number): boolean {
  const refusal = stepRecordWidthRefusal(text, open);
  if (refusal === undefined) return false;
  if (reported.has(ref.byteOffset)) return true;
  reported.add(ref.byteOffset);
  reportedUnreadRecords(reported).set(ref.byteOffset, {
    expressId: ref.expressId,
    entityType: ref.type ? ref.type.toUpperCase() : null,
    reason: `Record #${ref.expressId} is too wide to build`,
  });
  log.error('Failed to extract entity', new Error(`#${ref.expressId}: ${refusal}`), {
    operation: 'extractEntity',
    entityId: ref.expressId,
    entityType: ref.type,
  });
  return true;
}
