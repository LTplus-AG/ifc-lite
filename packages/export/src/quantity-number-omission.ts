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

  // A quantity, or a complex quantity around it → first holder (for wording) and reverse children (for iterative owner propagation).
  const firstHolder = new Map<number, WrittenRecord>();
  const children = new Map<number, Set<number>>();
  const inside = new Set(quantities.map(({ id }) => id));
  const hold = (rec: WrittenRecord): boolean => {
    let holds = false;
    forEachExpressRef(rec.raw, (id) => {
      if (inside.has(id)) {
        holds = true;
        if (!firstHolder.has(id)) firstHolder.set(id, rec);
        let list = children.get(rec.id);
        if (!list) children.set(rec.id, list = new Set());
        list.add(id);
      }
      return false;
    });
    return holds;
  };
  const complex = records.filter((rec): rec is WrittenRecord => rec?.type === 'IFCPHYSICALCOMPLEXQUANTITY');
  const complexParents = new Map<number, WrittenRecord[]>();
  for (const rec of complex) {
    const seenRefs = new Set<number>();
    forEachExpressRef(rec.raw, (id) => {
      if (seenRefs.has(id)) return false;
      seenRefs.add(id);
      let list = complexParents.get(id);
      if (!list) complexParents.set(id, list = []);
      list.push(rec);
      return false;
    });
  }
  const queue = [...inside];
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head];
    for (const rec of complexParents.get(id) ?? []) {
      if (!firstHolder.has(id)) firstHolder.set(id, rec);
      let list = children.get(rec.id);
      if (!list) children.set(rec.id, list = new Set());
      list.add(id);
      if (!inside.has(rec.id)) {
        inside.add(rec.id);
        queue.push(rec.id);
      }
    }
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

  const outermostCache = new Map<number, WrittenRecord | undefined>();
  const outermost = (id: number): WrittenRecord | undefined => {
    if (outermostCache.has(id)) return outermostCache.get(id);
    const path: number[] = [];
    const seen = new Set<number>();
    let current = id;
    let holder = firstHolder.get(current);
    while (holder?.type === 'IFCPHYSICALCOMPLEXQUANTITY' && firstHolder.has(holder.id) && !seen.has(holder.id)) {
      if (outermostCache.has(holder.id)) { holder = outermostCache.get(holder.id); break; }
      path.push(current);
      seen.add(holder.id);
      current = holder.id;
      holder = firstHolder.get(current);
    }
    path.push(current);
    if (!holder || !seen.has(holder.id)) {
      for (const node of path) outermostCache.set(node, holder);
    }
    return holder;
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
  // Propagate each distinct effective owner (including fallback root ids) in file order iteratively
  // downward, stopping whenever a node was already visited for that owner. Output-sensitive: each
  // distinct owner traverses its reachable subgraph at most once regardless of how many sets share it.
  const roots: number[] = [...sets];
  for (const rec of complex) if (inside.has(rec.id) && !firstHolder.has(rec.id)) roots.push(rec.id);
  const rootsByOwner = new Map<number, Set<number>>();
  for (const root of roots) {
    for (const owner of owners.get(root) ?? [root]) {
      let list = rootsByOwner.get(owner);
      if (!list) rootsByOwner.set(owner, list = new Set());
      list.add(root);
    }
  }
  const propagated = new Map<number, number[]>();
  for (const [owner, ownerRoots] of rootsByOwner) {
    const visited = new Set<number>(ownerRoots);
    const stack = [...ownerRoots];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const child of children.get(current) ?? []) {
        if (visited.has(child)) continue;
        visited.add(child);
        let list = propagated.get(child);
        if (!list) propagated.set(child, list = []);
        list.push(owner);
        stack.push(child);
      }
    }
  }
  for (const id of inside) {
    const list = propagated.get(id);
    if (list && list.length > 0) owners.set(id, list);
  }
  return { warnings, owners };
}
