/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `IfcQuantityNumber` exists from IFC4X3 on. An IFC2X3 or IFC4 export leaves
 * such a quantity out and says so (#14882): `IfcQuantityCount` would call the
 * value something it is not. The final reference pass
 * (`schema-converter-unrooted-upgrade.ts`) removes the records and what they
 * leave empty; this module says which exports do so, and words the warning.
 * The Rust twin is `rust/export/src/schema_quantity_number.rs`.
 */

import { decodeStepStringLiteral } from '@ifc-lite/encoding';
import { getInheritanceChainAcrossSchemas } from '@ifc-lite/parser';
import type { IfcSchemaVersion } from './schema-converter.js';
import { splitTopLevelStepArguments } from './step-argument-parser.js';
import { withoutComments } from './step-comment-skip.js';
import { stepRecordType } from './step-record-frame.js';
import { forEachExpressRef } from './step-ref-scan.js';

const QUANTITY_NUMBER = 'IFCQUANTITYNUMBER';

/** Whether a file in `target` has no place for a record of `type` because it is an `IfcQuantityNumber`. */
export function omitsQuantityNumber(type: string, target: IfcSchemaVersion): boolean {
  return (target === 'IFC2X3' || target === 'IFC4') && type.toUpperCase() === QUANTITY_NUMBER;
}

/** {@link omitsQuantityNumber} of a written record. */
export function isOmittedQuantityNumber(line: string, target: IfcSchemaVersion): boolean {
  if (target !== 'IFC2X3' && target !== 'IFC4') return false;
  // The search spares most lines the record read.
  return /ifcquantitynumber/i.test(line) && omitsQuantityNumber(stepRecordType(line) ?? '', target);
}

/** The records of the file whose class the session changed to `IfcQuantityNumber`, where `target` lacks it. `typeInFile` is the class before. */
export function retypedToQuantityNumber(
  retypes: ReadonlyMap<number, { readonly newType: string }> | undefined, typeInFile: (id: number) => string | undefined, target: IfcSchemaVersion,
): Set<number> {
  const changed = [...retypes ?? []].filter(([id, { newType }]) => omitsQuantityNumber(newType, target) && !omitsQuantityNumber(typeInFile(id) ?? '', target));
  return new Set(changed.map(([id]) => id));
}

interface WrittenRecord { id: number; type: string; raw: string }

const args = (record: WrittenRecord): string[] => splitTopLevelStepArguments(record.raw, Number.MAX_SAFE_INTEGER) ?? [];

function text(token: string | undefined): string | null {
  const literal = withoutComments(token ?? '');
  return literal.length > 1 && literal.startsWith("'") && literal.endsWith("'") ? decodeStepStringLiteral(literal.slice(1, -1)) : null;
}

const typeObjects = new Map<string, boolean>();
function isTypeObject(type: string): boolean {
  let known = typeObjects.get(type);
  if (known === undefined) typeObjects.set(type, known = getInheritanceChainAcrossSchemas(type).includes('IfcTypeObject'));
  return known;
}

/**
 * The warning for each `IfcQuantityNumber` in `omitted`, by its id: the
 * quantity, its value, and the set and element (or type) it stood in.
 * `records` is the converted file before anything is removed from it. `owners`
 * has the elements and types of each such quantity, of a complex quantity
 * around it and of its set; a cost item owns its quantities itself.
 */
export function omittedQuantityWarnings(
  records: readonly (WrittenRecord | undefined)[], omitted: ReadonlySet<number>, target: IfcSchemaVersion,
): { warnings: Map<number, string>; owners: ReadonlyMap<number, readonly number[]> } {
  const warnings = new Map<number, string>();
  /** Set → the elements and types that have it. */
  const owners = new Map<number, number[]>();
  const quantities = records.filter((rec): rec is WrittenRecord => rec?.type === QUANTITY_NUMBER && omitted.has(rec.id));
  if (quantities.length === 0) return { warnings, owners };

  // A quantity, or a complex quantity around it → every record that lists it (first kept for the wording).
  const holders = new Map<number, WrittenRecord[]>();
  const inside = new Set(quantities.map(({ id }) => id));
  const hold = (rec: WrittenRecord): boolean => {
    let holds = false;
    forEachExpressRef(rec.raw, (id) => {
      if (inside.has(id)) {
        holds = true;
        const list = holders.get(id);
        if (!list) holders.set(id, [rec]);
        else if (!list.includes(rec)) list.push(rec);
      }
      return false;
    });
    return holds;
  };
  const complex = records.filter((rec): rec is WrittenRecord => rec?.type === 'IFCPHYSICALCOMPLEXQUANTITY');
  for (let before = -1; before !== inside.size;) {
    before = inside.size;
    for (const rec of complex) if (hold(rec)) inside.add(rec.id);
  }
  const sets = new Set<number>();
  for (const rec of records) {
    if (rec && (rec.type === 'IFCELEMENTQUANTITY' || rec.type === 'IFCCOSTITEM') && hold(rec)) sets.add(rec.id);
  }

  const own = (definitions: string | undefined, objects: readonly number[]) => forEachExpressRef(definitions ?? '', (id) => {
    if (sets.has(id)) owners.set(id, [...owners.get(id) ?? [], ...objects]);
    return false;
  });
  for (const rec of records) {
    if (rec?.type === 'IFCRELDEFINESBYPROPERTIES') {
      const slots = args(rec);
      const objects: number[] = [];
      forEachExpressRef(slots[4] ?? '', (id) => { objects.push(id); return false; });
      own(slots[5], objects);
    } else if (rec && isTypeObject(rec.type)) own(args(rec)[5], [rec.id]);
  }
  const named = new Set([...owners.values()].map(([first]) => first));
  const globalIds = new Map<number, string | null>();
  for (const rec of records) if (rec && named.has(rec.id)) globalIds.set(rec.id, text(args(rec)[0]));

  const outermost = (id: number): WrittenRecord | undefined => {
    let holder = holders.get(id)?.[0];
    const seen = new Set<number>();
    while (holder?.type === 'IFCPHYSICALCOMPLEXQUANTITY' && holders.has(holder.id) && !seen.has(holder.id)) {
      seen.add(holder.id);
      holder = holders.get(holder.id)?.[0];
    }
    return holder;
  };
  const outermostAll = (id: number): WrittenRecord[] => {
    const roots: WrittenRecord[] = [];
    const seen = new Set<number>();
    const visit = (current: number): void => {
      for (const holder of holders.get(current) ?? []) {
        if (seen.has(holder.id)) continue;
        seen.add(holder.id);
        if (holder.type === 'IFCPHYSICALCOMPLEXQUANTITY' && holders.has(holder.id)) visit(holder.id);
        else roots.push(holder);
      }
    };
    visit(id);
    return roots;
  };
  const place = (quantity: WrittenRecord): string => {
    const holder = outermost(quantity.id);
    if (!holder) return ` (#${quantity.id})`;
    const name = text(args(holder)[holder.type === 'IFCPHYSICALCOMPLEXQUANTITY' ? 0 : 2]);
    const [first, ...others] = owners.get(holder.id) ?? [];
    const set = ` in ${name === null ? `#${holder.id}` : `'${name}'`}`;
    if (first === undefined) return set;
    const globalId = globalIds.get(first);
    return `${set} of #${first}${globalId ? ` (${globalId})` : ''}${others.length > 0 ? ` and ${others.length} more` : ''}`;
  };
  for (const quantity of quantities) {
    const slots = args(quantity);
    const value = withoutComments(slots[3] ?? '$').replace(/\.$/, '');
    warnings.set(quantity.id,
      `Quantity '${text(slots[0]) ?? ''}'${place(quantity)}: ${value} was left out, because ${target} has no IfcQuantityNumber.`);
  }
  for (const id of inside) {
    const merged = new Set<number>();
    for (const holder of outermostAll(id)) {
      for (const owner of owners.get(holder.id) ?? [holder.id]) merged.add(owner);
    }
    if (merged.size > 0) owners.set(id, [...merged]);
  }
  return { warnings, owners };
}
