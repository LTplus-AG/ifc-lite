/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The width limit on one STEP record (#13610), as this package reports it. */

import { createLogger } from '@ifc-lite/data';
import { stepRecordWidthRefusal } from '@ifc-lite/encoding';
import type { EntityRef } from './types.js';

const log = createLogger('EntityExtractor');

/** Byte offsets of the records already reported, per source. */
const reportedIn = new WeakMap<object, Set<number>>();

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

/** Let `to`, another object over the same bytes, know what is reported for
 * `from`, now and later: a load reads other objects than the store it returns. */
export function shareReportedRecords(from: object, to: object): void {
  reportedIn.set(to, reportedRecords(from));
}

/** Whether a record holds too many values to build, reported the first time.
 * `open` is the index just past the `(` that opens its attributes in `text`. */
export function reportTooWide(reported: Set<number>, ref: EntityRef, text: string, open: number): boolean {
  const refusal = stepRecordWidthRefusal(text, open);
  if (refusal === undefined) return false;
  if (reported.has(ref.byteOffset)) return true;
  reported.add(ref.byteOffset);
  log.error('Failed to extract entity', new Error(`#${ref.expressId}: ${refusal}`), {
    operation: 'extractEntity',
    entityId: ref.expressId,
    entityType: ref.type,
  });
  return true;
}
