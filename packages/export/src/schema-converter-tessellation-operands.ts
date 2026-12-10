/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The face sets a Boolean result names as an operand (#12742). IFC2X3's
 * `IfcBooleanOperand` accepts no surface model, so the tessellation conversion
 * refuses an operand it would write as one. Twin of `Index::operands` in
 * `rust/export/src/schema_tessellation_read.rs`.
 */

import { slotRef, slotUnset, type SourceRecords } from './schema-converter-structural-source.js';
import { readStepSlots } from './step-argument-parser.js';

/** IFC4's `IfcBooleanResult` and its subtype, whose operands are slots 1 and 2. */
const BOOLEAN_RESULTS = ['IFCBOOLEANRESULT', 'IFCBOOLEANCLIPPINGRESULT'];

/** Why such an operand is refused. */
export const OPERAND = "a Boolean result names it as an operand, and IFC2X3's IfcBooleanOperand accepts no surface model (#12742)";

/** Why a surface model is refused when a Boolean result cannot be parsed (#12742). */
export const UNREADABLE_BOOLEAN = "an unreadable Boolean result prevents verifying it is not an operand, and IFC2X3's IfcBooleanOperand accepts no surface model (#12742)";

/**
 * The records a Boolean result names as an operand, or null when any Boolean
 * result cannot be parsed, so callers refuse surface models conservatively.
 */
export function booleanOperands(source: SourceRecords): Set<number> | null {
  const operands = new Set<number>();
  for (const type of BOOLEAN_RESULTS) {
    for (const id of source.ids(type)) {
      const slots = readStepSlots(source.text(id) ?? '')?.slots;
      if (slots === undefined || slots.length < 3) return null;
      for (const at of [1, 2]) {
        const operand = slotRef(slots[at]);
        if (operand !== null) operands.add(operand);
        else if (!slotUnset(slots[at])) return null;
      }
    }
  }
  return operands;
}

/** Lazy cached predicate returning the refusal reason for a surface model, or undefined. */
export function createOperandCheck(source: SourceRecords): (id: number) => string | undefined {
  let operands: Set<number> | null | undefined;
  return (id: number): string | undefined => {
    if (operands === undefined) operands = booleanOperands(source);
    if (operands === null) return UNREADABLE_BOOLEAN;
    return operands.has(id) ? OPERAND : undefined;
  };
}
