/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property and quantity reads that see what an occurrence inherits from its
 * `IfcTypeProduct` (`IfcRelDefinesByType` -> the type's `HasPropertySets`,
 * `IfcElementQuantity` included).
 *
 * `bim.properties()` / `bim.quantities()` stay occurrence-only: the mutation
 * commands read them to edit what the occurrence itself carries. The read
 * commands (`export` and `schedule` columns, `query --where`/`--sum`/sorting/
 * grouping, `props`) go through {@link withTypeInheritedValues} so every one of
 * them answers from the same merged sets and cannot disagree with another.
 *
 * The merge is the parser's `mergeInherited*Sets` (the one the IDS bridge
 * uses): per property or quantity, the occurrence winning a same-named
 * collision. The occurrence side is `bim.properties()`, which already carries
 * the session's queued edits, so an edited occurrence value still wins.
 */

import { mergeInheritedPropertySets, mergeInheritedQuantitySets } from '@ifc-lite/parser';
import type { EntityRef, PropertySetData, QuantitySetData, TypePropertiesData } from '@ifc-lite/sdk';
import { createHeadlessContext, createReadOnlyContext } from './loader.js';

export interface InheritableValueBim {
  properties(ref: EntityRef): PropertySetData[];
  quantities(ref: EntityRef): QuantitySetData[];
  typeProperties(ref: EntityRef): TypePropertiesData | null;
}

export function effectiveProperties(bim: InheritableValueBim, ref: EntityRef): PropertySetData[] {
  return mergeInheritedPropertySets(bim.properties(ref), bim.typeProperties(ref)?.properties ?? []);
}

export function effectiveQuantities(bim: InheritableValueBim, ref: EntityRef): QuantitySetData[] {
  return mergeInheritedQuantitySets(bim.quantities(ref), bim.typeProperties(ref)?.quantities ?? []);
}

/**
 * `bim` with `properties()` and `quantities()` answering the merged sets.
 * Everything else, including `typeProperties()`, is the original.
 */
export function withTypeInheritedValues<T extends InheritableValueBim>(bim: T): T {
  const view = Object.create(bim) as T;
  view.properties = (ref: EntityRef) => effectiveProperties(bim, ref);
  view.quantities = (ref: EntityRef) => effectiveQuantities(bim, ref);
  return view;
}

/**
 * {@link createHeadlessContext} for `export`, which also needs the exporters:
 * the same context with `bim` answering the merged sets.
 */
export async function createReadContext(
  ...args: Parameters<typeof createHeadlessContext>
): Promise<Awaited<ReturnType<typeof createHeadlessContext>>> {
  const context = await createHeadlessContext(...args);
  return { ...context, bim: withTypeInheritedValues(context.bim) };
}

/**
 * {@link createReadOnlyContext} with `bim` answering the merged sets, for the
 * commands that only query. It loads none of the authoring or export packages.
 */
export async function createReadOnlyInheritedContext(
  ...args: Parameters<typeof createReadOnlyContext>
): Promise<Awaited<ReturnType<typeof createReadOnlyContext>>> {
  const context = await createReadOnlyContext(...args);
  return { ...context, bim: withTypeInheritedValues(context.bim) };
}
