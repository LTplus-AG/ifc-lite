/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { splitTopLevelStepArguments } from './step-argument-parser.js';
import { frameArgs, stepRecordFrame } from './step-record-frame.js';
import { skipStepTrivia } from './step-slot-grammar.js';
import { IFC4_REQUIRED_SLOTS, IFC4X3_REQUIRED_SLOTS, type Ifc4RequiredSlot, type Ifc4RequiredSlotRow } from './generated/ifc4-required-slots.js';

/** A target whose required slots are counted. */
export type RequiredSlotTarget = 'IFC4' | 'IFC4X3';

const byType = (rows: readonly Ifc4RequiredSlotRow[]): ReadonlyMap<string, { arity: number; slots: readonly Ifc4RequiredSlot[] }> =>
  new Map(rows.map(([type, arity, slots]) => [type, { arity, slots }]));
/** The generated rows keyed by UPPERCASE entity type, built once per target. */
const BY_TARGET: Record<RequiredSlotTarget, ReturnType<typeof byType>> = { IFC4: byType(IFC4_REQUIRED_SLOTS), IFC4X3: byType(IFC4X3_REQUIRED_SLOTS) };

/**
 * `$`, possibly wrapped in STEP whitespace and block comments, read by the
 * shared trivia reader in one linear pass: a literal is never taken for a
 * comment, as Rust `is_null_token` (`slot_unset`) reads it (#14048).
 */
function isNullToken(slot: string): boolean {
  const start = skipStepTrivia(slot, 0);
  return start >= 0 && slot[start] === '$' && skipStepTrivia(slot, start + 1) === slot.length;
}

/**
 * Counts slots IFC4 requires a value in that a downgrade from IFC4X3 or IFC5
 * leaves `$` (#5202).
 *
 * `schema-converter.ts` only guarded cardinality for `toSchema === 'IFC2X3'`
 * (`Ifc2x3SlotFill`, #4714). IFC4X3 made some attributes optional that IFC4
 * declares mandatory, e.g. `IfcProjectedCRS.Name` at position 0, so a valid
 * IFC4X3 (or IFC5) record legitimately carries `$` where IFC4 requires a value.
 *
 * Unlike {@link Ifc2x3SlotFill} this never writes a value. None of these
 * slots has an honest default: the only candidates were BOOLEANs, and every
 * BOOLEAN slot IFC4 requires is required in IFC4X3 too (`SameSense`,
 * `Orientation`, …), where `.F.` would flip geometry rather than claim
 * nothing. Enums stay unfilled because enum reconciliation is a separate
 * problem (#5202 finding 1). The count surfaces as one warning, so the caller
 * learns the file is not valid IFC4 instead of receiving an invented value.
 *
 * `convertStepLine` consults this for `fromSchema` `'IFC4X3'`/`'IFC5'`, and for
 * the IFC2X3 → IFC4 records a structural rewrite or an attribute map wrote
 * (`upgradeCountsSlots`, #10763). The rest of IFC2X3 → IFC4 is a separately
 * audited upgrade path, pinned byte-for-byte by `schema-converter-door-window-type.test.ts`.
 * An IFC2X3 → IFC4X3 upgrade counts the same records, and those the typed-property
 * pass wrote, against IFC4X3's own required slots (#11135), so a slot IFC4X3 made
 * optional is not counted.
 */
export class Ifc4SlotCheck {
  /** Required slots left `$`, per target. Counted per SLOT: one record can leave several. */
  private readonly requiredUnfilled: Record<RequiredSlotTarget, number> = { IFC4: 0, IFC4X3: 0 };

  /** One warning per target with a slot left `$`, in the exporters' warning channel. */
  warnings(): string[] {
    return (Object.entries(this.requiredUnfilled) as [RequiredSlotTarget, number][]).filter(([, count]) => count > 0).map(([target, count]) =>
      `${count} slot(s) keep $ where ${target} requires a value and the source offers none ` +
      '(the converter does not invent measures, labels, identifiers, references, flags or enums); ' +
      `the file is not valid ${target} (${target === 'IFC4' ? '#5202' : '#11135'}).`);
  }

  /**
   * Count every required slot of an already-converted `line` that holds `$`,
   * and return the line unchanged. A line that does not parse, whose type IFC4
   * gives no required slot, or whose ARITY is not IFC4's is not counted: its
   * position `i` need not be attribute `i` (the same guard
   * {@link Ifc2x3SlotFill} uses).
   */
  apply(line: string, target: RequiredSlotTarget = 'IFC4'): string {
    // A comment before the `=` may hold a `(` or `=` (#14048).
    const frame = stepRecordFrame(line, { allowMissingSemicolon: true });
    if (frame === null) return line;
    const row = BY_TARGET[target].get(line.slice(frame.head.typeStart, frame.head.typeEnd).toUpperCase());
    if (row === undefined) return line;
    const values = splitTopLevelStepArguments(frameArgs(line, frame));
    if (values === null || values.length !== row.arity) return line;
    this.requiredUnfilled[target] += row.slots.filter(([index]) => isNullToken(values[index])).length;
    return line;
  }
}
