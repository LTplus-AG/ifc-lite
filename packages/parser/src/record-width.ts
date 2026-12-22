/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The width limit on one STEP record (#13610), as this package reports it. */

import { createLogger } from '@ifc-lite/data';
import { stepRecordWidthRefusal } from '@ifc-lite/encoding';
import type { EntityRef } from './types.js';

const log = createLogger('EntityExtractor');

/** Whether a record holds too many values to build, reported if so. `open` is
 * the index just past the `(` that opens its attributes in `text`. */
export function reportTooWide(ref: EntityRef, text: string, open: number): boolean {
  const refusal = stepRecordWidthRefusal(text, open);
  if (refusal === undefined) return false;
  log.error('Failed to extract entity', new Error(`#${ref.expressId}: ${refusal}`), {
    operation: 'extractEntity',
    entityId: ref.expressId,
    entityType: ref.type,
  });
  return true;
}
