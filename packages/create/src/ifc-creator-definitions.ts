/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * STEP emission for the two IfcRelDefinesByProperties payloads `IfcCreator`
 * attaches to an element: IfcPropertySet and IfcElementQuantity, each with the
 * IfcPropertySingleValue / IfcPhysicalSimpleQuantity entities it owns.
 *
 * Split out of `ifc-creator.ts` so that file stays under its recorded
 * module-size budget (`scripts/module-size-allowlist.txt`), the same way
 * `ifc-creator-scheduling.ts` and `ifc-creator-cost.ts` are. The dependency on
 * the creator is narrowed to three callbacks — allocate-and-write an entity,
 * mint a GlobalId, and render the trailing IFC4-only attribute — so nothing
 * here reaches into the creator's private state. Behaviour is unchanged from
 * when these bodies lived on the class.
 */

import { esc, serializePropertyValue, serializeQuantity } from './ifc-creator-math.js';
import type { EmitEntity } from './ifc-creator-cost.js';
import type { PropertySetDef, QuantitySetDef } from './types.js';

/**
 * Refuse an empty or sparse array before anything is emitted. Both aggregates
 * are `SET [1:?]`, so `[]` would write a schema-invalid `()`; and `map`
 * skips holes while `join` renders them as empty refs, so `new Array(1)`
 * would write the same instead of failing like the pre-split `for...of` loop.
 */
function assertDense(items: readonly unknown[], what: string): void {
  if (!Array.isArray(items) || items.length === 0) throw new Error(`${what} must contain at least one entry`);
  for (let i = 0; i < items.length; i++) {
    if (!(i in items) || items[i] == null) throw new Error(`${what}[${i}] is missing`);
  }
}

/** The set's name as a STEP string. Script and JSON callers are untyped, so it can be missing (#14815). */
function setNameText(name: unknown, method: string): string {
  if (typeof name !== 'string') throw new Error(`${method}: Name is required and must be text, got ${JSON.stringify(name) ?? String(name)}`);
  return `'${esc(name)}'`;
}

/** The creator hooks these emitters need. */
export interface DefinitionContext {
  schema: 'IFC2X3' | 'IFC4' | 'IFC4X3';
  emit: EmitEntity;
  newGlobalId: () => string;
  ownerRef: string;
  /** Renders a trailing IFC4/IFC4X3-only attribute, or nothing under IFC2X3. */
  ifc4Only: (value: string) => string;
}

/**
 * Emit an IfcPropertySet, its IfcPropertySingleValue properties, and the
 * IfcRelDefinesByProperties binding it to `elementId`. Returns the pset id.
 */
export function emitPropertySet(
  elementId: number,
  pset: PropertySetDef,
  context: DefinitionContext,
): number {
  const name = setNameText(pset.Name, 'addIfcPropertySet');
  assertDense(pset.Properties, `addIfcPropertySet '${pset.Name}': Properties`);
  // Every value is serialized, and both GlobalIds are made, before the first record is written:
  // one that is refused must not leave the properties before it behind without a set (#14651, #14815).
  const propArgs = pset.Properties.map(prop => `'${esc(prop.Name)}',$,${serializePropertyValue(prop)},$`);
  const setGlobalId = context.newGlobalId(), relGlobalId = context.newGlobalId();
  const propIds = propArgs.map(args => context.emit('IFCPROPERTYSINGLEVALUE', args));
  const refs = propIds.map(id => `#${id}`).join(',');
  const psetId = context.emit('IFCPROPERTYSET',
    `'${setGlobalId}',${context.ownerRef},${name},$,(${refs})`);
  context.emit('IFCRELDEFINESBYPROPERTIES',
    `'${relGlobalId}',${context.ownerRef},$,$,(#${elementId}),#${psetId}`);
  return psetId;
}

/**
 * Emit an IfcElementQuantity, its IfcPhysicalSimpleQuantity members, and the
 * IfcRelDefinesByProperties binding it to `elementId`. Returns the qset id.
 */
export function emitElementQuantity(
  elementId: number,
  qset: QuantitySetDef,
  context: DefinitionContext,
): number {
  const name = setNameText(qset.Name, 'addIfcElementQuantity');
  assertDense(qset.Quantities, `addIfcElementQuantity '${qset.Name}': Quantities`);
  // As for a property set: everything that can be refused comes before the first record (#14788, #14815).
  const records = qset.Quantities.map(qty => {
    const { type, valueField } = serializeQuantity(qty, context.schema);
    return { type, args: `'${esc(qty.Name)}',$,${valueField}${context.ifc4Only('$')}` };
  });
  const setGlobalId = context.newGlobalId(), relGlobalId = context.newGlobalId();
  const qtyIds = records.map(({ type, args }) => context.emit(type, args));
  const refs = qtyIds.map(id => `#${id}`).join(',');
  const qsetId = context.emit('IFCELEMENTQUANTITY',
    `'${setGlobalId}',${context.ownerRef},${name},$,$,(${refs})`);
  context.emit('IFCRELDEFINESBYPROPERTIES',
    `'${relGlobalId}',${context.ownerRef},$,$,(#${elementId}),#${qsetId}`);
  return qsetId;
}
