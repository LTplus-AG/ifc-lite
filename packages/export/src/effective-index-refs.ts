/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Authored and source-backed reference resolution helpers for {@link EffectiveEntityIndex}.
 */

import { schemaFromIdentifier } from '@ifc-lite/parser';
import { writableNamedValue } from './step-earlier-list.js';
import { schemaAttributeNames } from './schema-attribute-names.js';
import { lookupEntityInfo } from './retype.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import type { IfcAttributeValue, MutablePropertyView } from '@ifc-lite/mutations';
import type { CompleteEntityIndex } from './entity-iteration.js';

export function writerRetypeSchema(schema: string | undefined): IfcSchemaVersion {
  if (schema === undefined) return 'IFC4';
  if (schema === 'IFC5') return 'IFC5';
  return schemaFromIdentifier(schema) ?? 'IFC4';
}

/** Shared by `sourceOnly` and `OverlayIndex.hasSourceMutation` —
 *  see `EffectiveEntityIndex.hasSourceMutation` for why this needs to stay
 *  a cheap map-lookup-only check with no decode or parse. */
export function hasQueuedSourceMutation(view: MutablePropertyView, id: number): boolean {
  const positional = typeof view.getPositionalMutationsForEntity === 'function'
    ? view.getPositionalMutationsForEntity(id)
    : null;
  if (positional && positional.size > 0) return true;
  const attributeMutations = typeof view.getAttributeMutationsForEntity === 'function'
    ? view.getAttributeMutationsForEntity(id)
    : [];
  return attributeMutations.length > 0;
}

/**
 * Every express id an AUTHORED attribute value references, recursing into lists.
 *
 * `'#42'` is the documented `StoreEditor.addEntity` form for a reference; a
 * value that merely contains one ('detail #999') is text, and a bare number is a
 * measure, not an id. That is the same distinction the byte scanner makes for
 * source records, and the reason this cannot be shared with the source path:
 * there a reference IS a number, because the parser already resolved it.
 */
export function appendAuthoredEntityRefs(value: IfcAttributeValue | string | undefined, out: number[]): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) appendAuthoredEntityRefs(value[i], out);
    return;
  }
  const id = authoredSingleRef(value);
  if (id !== undefined) out.push(id);
}

export function authoredEntityRefs(value: IfcAttributeValue | string | undefined): number[] {
  const out: number[] = [];
  appendAuthoredEntityRefs(value, out);
  return out;
}

// An aggregate is never a scalar reference, even when it has just one member.
function authoredSingleRef(value: IfcAttributeValue | string | undefined): number | undefined {
  if (typeof value !== 'string') return undefined;
  // Every spelling the writer takes for a reference: `#0007` is record 7 (#14967).
  const id = Number(/^#(\d+)$/.exec(value.trim())?.[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** One authored attribute's contribution to `refGroupsOf`'s grouped shape: a
 *  bare id for a single-valued attribute, an array (even an empty one, once
 *  it's known to be list-valued) for a SET/LIST, or `undefined` when the
 *  value carries no reference at all — matching `relationshipRefsSurviveExclusion`'s
 *  own "no group == does not participate" reading. */
function groupFromAttributeValue(value: IfcAttributeValue | string | undefined): number | readonly number[] | undefined {
  const ids = authoredEntityRefs(value);
  if (ids.length === 0) return undefined;
  return Array.isArray(value) || ids.length > 1 ? ids : ids[0];
}

/** {@link groupFromAttributeValue}, applied over a whole authored attribute
 *  list — the shared tail of `refGroupsOf`'s overlay-created branch. */
export function groupsFromAttributeValues(
  values: ReadonlyArray<IfcAttributeValue | string | undefined>,
): Array<number | readonly number[]> {
  const groups: Array<number | readonly number[]> = [];
  for (const value of values) {
    const group = groupFromAttributeValue(value);
    if (group !== undefined) groups.push(group);
  }
  return groups;
}

/**
 * Re-lay-out a slot-indexed list across a retype by attribute name, using the
 * writer's own schema lookup (`lookupEntityInfo` / `retypeArgTokens`): known
 * zero-attribute classes like `IfcVertex` resolve to `[]` (dropping old
 * attributes), while unknown classes keep the original slot order verbatim.
 */
export function retypeSlots<T>(
  values: ReadonlyArray<T>,
  sourceType: string,
  newType: string,
  schema: string | undefined,
): Array<T | undefined> {
  if (sourceType.toUpperCase() === newType.toUpperCase()) return values.slice();
  const s = writerRetypeSchema(schema);
  const sourceInfo = lookupEntityInfo(s, sourceType);
  const targetInfo = lookupEntityInfo(s, newType);
  if (!sourceInfo || !targetInfo) return values.slice();
  const byName = new Map<string, T>();
  const span = Math.min(sourceInfo.attributes.length, values.length);
  for (let i = 0; i < span; i++) byName.set(sourceInfo.attributes[i], values[i]);
  return targetInfo.attributes.map((name) => byName.get(name));
}

/**
 * `refGroupsOf` for a SOURCE-backed id (one with no `NewEntity` creation
 * payload) — shared by `OverlayIndex.refGroupsOf`'s source-backed branch and
 * `sourceOnly`'s wiring, since neither has a parsed attribute list of its
 * own to start from: `sourceGroups`, already parsed from the raw STEP line
 * by the caller (`reference-collector.ts`), is the only starting point
 * either has. Re-lays out slots across a retype by attribute name, then
 * splices in a queued positional or named-attribute mutation at the position
 * it names. Both STEP writers apply positional edits last.
 *
 * Returns undefined — not `sourceGroups` verbatim — when `id` has no
 * mutation or retype at all (the overwhelmingly common case for an `IFCREL*`
 * entity), so a caller with no override to apply keeps using its own
 * already-computed answer instead of paying for a copy that changes nothing.
 */
export function sourceBackedRefGroups(
  view: MutablePropertyView,
  base: CompleteEntityIndex,
  retypes: ReadonlyMap<number, { newType: string }>,
  id: number,
  sourceGroups: ReadonlyArray<number | readonly number[] | undefined> | undefined,
  schema: string | undefined,
): ReadonlyArray<number | readonly number[]> | undefined {
  if (!sourceGroups) return undefined;
  const positional = typeof view.getPositionalMutationsForEntity === 'function'
    ? view.getPositionalMutationsForEntity(id)
    : null;
  const attributeMutations = typeof view.getAttributeMutationsForEntity === 'function'
    ? view.getAttributeMutationsForEntity(id)
    : [];
  const retype = retypes.get(id);
  if ((!positional || positional.size === 0) && attributeMutations.length === 0 && !retype) return undefined;

  const record = base.get(id);
  const effective: Array<number | readonly number[] | undefined> = retype && record
    ? retypeSlots(sourceGroups, record.type, retype.newType, schema)
    : sourceGroups.slice();
  if (attributeMutations.length > 0 && record) {
    const effectiveType = retype?.newType ?? record.type;
    const names = schemaAttributeNames(effectiveType, schema);
    for (const [name, value] of writtenAttributeEdits(view, id, effectiveType, schema, attributeMutations)) {
      const index = names.indexOf(name);
      if (index >= 0) effective[index] = groupFromAttributeValue(value);
    }
  }
  if (positional) {
    for (const [index, value] of positional) effective[index] = groupFromAttributeValue(value);
  }
  const out: Array<number | readonly number[]> = [];
  for (const group of effective) if (group !== undefined) out.push(group);
  return out;
}

/** The value an edit or the creation payload gives one attribute, with the STEP
 * writer's precedence, or undefined when the source row still decides.
 *
 * When `matchWriterRetype` is true, a retype between two known schema classes
 * carries over only attributes with the same name (matching `retypeArgTokens`
 * writing `$` for unmapped attributes, including zero-attribute classes like
 * `IfcVertex`); unknown layouts preserve positional values. Left off by default
 * for `host-feature-visibility.ts`, whose tests (`overlay-effective-model.test.ts`
 * and `visible-only-dangling-refs.test.ts`) pin positional fallback on
 * `IfcRelAggregates` retyped to `IfcRelVoidsElement`. */
function authoredAttribute(
  view: MutablePropertyView,
  id: number,
  type: string,
  attrName: string,
  created: readonly IfcAttributeValue[] | undefined,
  schema: string | undefined,
  createdType?: string,
  matchWriterRetype?: boolean,
): { value: IfcAttributeValue | string | undefined } | undefined {
  const slot = schemaAttributeNames(type, schema).indexOf(attrName);
  if (slot < 0) return { value: undefined };
  const positional = view.getPositionalMutationsForEntity?.(id);
  if (positional?.has(slot)) return { value: positional.get(slot) };
  const named = view.getAttributeMutationsForEntity?.(id)?.find(edit => edit.name === attrName);
  if (named) {
    const value = writableNamedValue(view, id, type, writerRetypeSchema(schema), attrName, slot, named.value);
    if (value !== undefined) return { value };
  }
  if (!created) return undefined;
  if (createdType && createdType.toUpperCase() !== type.toUpperCase()) {
    const s = writerRetypeSchema(schema);
    const sourceInfo = lookupEntityInfo(s, createdType);
    const targetInfo = lookupEntityInfo(s, type);
    if (sourceInfo && targetInfo) {
      const sourceSlot = sourceInfo.attributes.indexOf(attrName);
      if (sourceSlot >= 0) return { value: created[sourceSlot] };
      if (matchWriterRetype) return { value: undefined };
    }
  }
  return { value: created[slot] };
}

/** A single reference on either a created row or a source row. A cleared
 * override must not restore the source. */
export function effectiveSingleRef(
  view: MutablePropertyView,
  id: number,
  type: string | undefined,
  attrName: string,
  sourceRef: number | undefined,
  created: readonly IfcAttributeValue[] | undefined,
  schema: string | undefined,
  createdType?: string,
  matchWriterRetype?: boolean,
): number | undefined {
  if (!type) return undefined;
  const authored = authoredAttribute(view, id, type, attrName, created, schema, createdType, matchWriterRetype);
  return authored ? authoredSingleRef(authored.value) : sourceRef;
}

/** The references of an attribute that holds a list, nested ones included.
 * Empty for a single reference, which {@link effectiveSingleRef} answers. */
export function effectiveListRefs(
  view: MutablePropertyView,
  id: number,
  type: string | undefined,
  attrName: string,
  sourceRefs: readonly number[] | undefined,
  created: readonly IfcAttributeValue[] | undefined,
  schema: string | undefined,
  createdType?: string,
  matchWriterRetype?: boolean,
): readonly number[] {
  if (!type) return [];
  const authored = authoredAttribute(view, id, type, attrName, created, schema, createdType, matchWriterRetype);
  if (!authored) return sourceRefs ?? [];
  return Array.isArray(authored.value) ? authoredEntityRefs(authored.value) : [];
}

/** Named edits of a relation, resolved before the consumer applies its positional overrides. */
export function writtenAttributeEdits(
  view: MutablePropertyView, id: number, type: string, schema: string | undefined,
  edits = view.getAttributeMutationsForEntity?.(id) ?? [],
) {
  const result = new Map<string, IfcAttributeValue>();
  if (!edits.length) return result;
  const names = schemaAttributeNames(type, schema);
  for (const { name, value } of edits) {
    const resolved = writableNamedValue(view, id, type, writerRetypeSchema(schema), name, names.indexOf(name), value);
    if (resolved !== undefined) result.set(name, resolved);
  }
  return result;
}
