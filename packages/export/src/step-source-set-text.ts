/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readStepSlots } from './step-argument-parser.js';
import { entityLineText, type PropertySetContext } from './step-property-set-readers.js';

/**
 * What a source set says about itself and the overlay does not carry: the raw
 * `Description` of an IfcPropertySet or IfcElementQuantity, and the raw
 * `MethodOfMeasurement` of the latter. Each is a STEP token (`'text'` with its
 * escapes, or `$`), copied as written so no decoding can change it.
 */
export interface SourceSetText {
  readonly description: string;
  readonly method?: string;
}

/** The text of the source set record `setId`, or null when it cannot be read. */
export function sourceSetText(ctx: PropertySetContext, setId: number, quantity: boolean): SourceSetText | null {
  const line = entityLineText(ctx, setId);
  const record = line === null ? null : readStepSlots(line);
  if (!record) return null;
  return quantity
    ? { description: record.slots[3] ?? '$', method: record.slots[4] ?? '$' }
    : { description: record.slots[3] ?? '$' };
}
