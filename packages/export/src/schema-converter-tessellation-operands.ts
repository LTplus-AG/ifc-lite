/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The face sets a Boolean result names as an operand (#12742). IFC2X3's
 * `IfcBooleanOperand` accepts no surface model, so the tessellation conversion
 * refuses an operand it would write as one. Twin of `Index::operands` in
 * `rust/export/src/schema_tessellation_read.rs`.
 */

import { slotRef, type SourceRecords } from './schema-converter-structural-source.js';
import { readStepSlots } from './step-argument-parser.js';

/** IFC4's `IfcBooleanResult` and its subtype, whose operands are slots 1 and 2. */
const BOOLEAN_RESULTS = ['IFCBOOLEANRESULT', 'IFCBOOLEANCLIPPINGRESULT'];

/** Why such an operand is refused. */
export const OPERAND = "a Boolean result names it as an operand, and IFC2X3's IfcBooleanOperand accepts no surface model (#12742)";

/** The records a Boolean result names as an operand, read without caching the results' slots. */
export function booleanOperands(source: SourceRecords): Set<number> {
  const operands = new Set<number>();
  for (const type of BOOLEAN_RESULTS) {
    for (const id of source.ids(type)) {
      const slots = readStepSlots(source.text(id) ?? '')?.slots;
      for (const at of [1, 2]) {
        const operand = slotRef(slots?.[at]);
        if (operand !== null) operands.add(operand);
      }
    }
  }
  return operands;
}
