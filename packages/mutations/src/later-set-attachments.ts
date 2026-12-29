/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Journal-timeline endpoint matching for property sets attached after a
 * name-wide deletion (#15377). Both endpoints of an `IfcRelDefinesByProperties`
 * (owner in `RelatedObjects` and set in `RelatingPropertyDefinition`) must match
 * at the same point in the journal before an attachment counts as active.
 */

import { historyForEntity, historyPosition } from './indexed-mutation-history.js';
import type { PropertyOverlayContext } from './property-overlay-ops.js';
import { sourceEntityData } from './source-entity-index.js';
import type { Mutation, MutationStoreShape } from './types.js';

const RELATED_OBJECTS = 4, DEFINITION = 5, HAS_PROPERTY_SETS = 5;
const RELATION_TYPE = 'IFCRELDEFINESBYPROPERTIES';
const DECODER = new TextDecoder();
const UNKNOWN = Symbol('unknown'), KNOWN_MATCH = Symbol('known-match');
const REFERENCE = /^\s*#\d+\s*$/, REFERENCES = /^\s*(#\d+|\(\s*#\d+(\s*,\s*#\d+)*\s*\))\s*$/;

/** Only a list of references alone attaches what it lists. */
function listsReferences(value: unknown): boolean {
  return Array.isArray(value) ? value.length > 0 && value.every(item => typeof item === 'string' && REFERENCE.test(item))
    : typeof value === 'string' && REFERENCES.test(value);
}

/** Whether `value` names `#id` as a complete reference token. */
function mentions(value: unknown, id: number): boolean {
  const token = `#${id}`;
  const has = (text: string) => {
    for (let at = text.indexOf(token); at >= 0; at = text.indexOf(token, at + token.length)) {
      const next = text.charCodeAt(at + token.length);
      if (!(next >= 48 && next <= 57)) return true;
    }
    return false;
  };
  return Array.isArray(value) ? value.some(item => typeof item === 'string' && has(item))
    : typeof value === 'string' && has(value);
}

/** Whether `value` contains any `#<id>` reference token. */
function hasReference(value: unknown): boolean {
  return Array.isArray(value) ? value.some(item => typeof item === 'string' && /#\d+/.test(item))
    : typeof value === 'string' && /#\d+/.test(value);
}

function stripStepComments(text: string): string {
  let at = text.indexOf('/*');
  if (at < 0) return text;
  let out = '', from = 0;
  while (at >= 0) {
    out += text.slice(from, at);
    const end = text.indexOf('*/', at + 2);
    if (end < 0) return out;
    from = end + 2;
    at = text.indexOf('/*', from);
  }
  return out + text.slice(from);
}

/** Read a source record's uppercase type and top-level STEP arguments through slot 5. */
function readSourceRecord(store: MutationStoreShape | undefined, id: number): { type: string; slots: string[] } | undefined {
  if (!store) return undefined;
  const data = sourceEntityData(store, id);
  if (!data) return undefined;
  const text = DECODER.decode(data.source), eq = text.indexOf('=');
  if (eq < 0) return undefined;
  let i = eq + 1, open = -1;
  while (i < text.length) {
    if (text[i] === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return undefined;
      i = end + 2;
      continue;
    }
    if (text[i] === '(') { open = i; break; }
    i++;
  }
  if (open < 0) return undefined;
  const type = (data.ref.type || stripStepComments(text.slice(eq + 1, open)).trim()).toUpperCase();
  const slots: string[] = [];
  let depth = 0, start = open + 1;
  i = open + 1;
  while (i < text.length && slots.length <= DEFINITION) {
    const ch = text[i];
    if (ch === "'") {
      for (i++; i < text.length; i++) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") { i++; continue; }
          break;
        }
      }
      i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) break;
      i = end + 2;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      if (depth === 0) {
        slots.push(stripStepComments(text.slice(start, i)).trim());
        break;
      }
      depth--;
    } else if (ch === ',' && depth === 0) {
      slots.push(stripStepComments(text.slice(start, i)).trim());
      start = i + 1;
    }
    i++;
  }
  return { type, slots };
}

function matchesOwner(value: unknown, owner: number): boolean {
  return value === KNOWN_MATCH || (listsReferences(value) && mentions(value, owner));
}

function matchesSet(value: unknown, setId?: number): boolean {
  return value === KNOWN_MATCH || (setId === undefined ? hasReference(value) : mentions(value, setId));
}

/** Which link slot `row` writes on `by`, respecting positional precedence along the timeline. */
function writtenSlot(
  row: Mutation, by: number, owner: number, positional: Set<number>, hasPositional: (slot: number) => boolean,
): number | undefined {
  if (row.type === 'UPDATE_POSITIONAL_ATTRIBUTE') {
    const slot = row.attributeName === `@${RELATED_OBJECTS}` ? RELATED_OBJECTS
      : row.attributeName === `@${DEFINITION}` ? DEFINITION : undefined;
    if (slot === undefined || (by === owner && slot !== HAS_PROPERTY_SETS)) return undefined;
    positional.add(slot);
    return slot;
  }
  if (row.type !== 'UPDATE_ATTRIBUTE') return undefined;
  const slot = by === owner
    ? (row.attributeName === 'HasPropertySets' ? HAS_PROPERTY_SETS : undefined)
    : row.attributeName === 'RelatedObjects' ? RELATED_OBJECTS
      : row.attributeName === 'RelatingPropertyDefinition' ? DEFINITION : undefined;
  if (slot === undefined) return undefined;
  if (hasPositional(slot)) {
    const displaced = row.displacedAttribute;
    if (!displaced || !('index' in displaced) || displaced.index !== slot) return undefined;
    positional.delete(slot);
  }
  return slot;
}

/** Immutable source state of an attaching `IfcRelDefinesByProperties`, seeded by the property reader. */
export interface SourceRelationEndpoints {
  readonly type: string;
  readonly ownerId: number;
  readonly owner: boolean;
  readonly set: boolean;
}

/** Source endpoints seeded on an `attachedBy` list by the parser's property reader, if present. */
export function sourceEndpointFor(
  sources: readonly number[], by: number, owner: number,
): SourceRelationEndpoints | undefined {
  if (!('sourceEndpoints' in sources) || !(sources.sourceEndpoints instanceof Map)) return undefined;
  const entry: unknown = sources.sourceEndpoints.get(by);
  if (!entry || typeof entry !== 'object') return undefined;
  if (!('type' in entry) || typeof entry.type !== 'string') return undefined;
  if (!('ownerId' in entry) || typeof entry.ownerId !== 'number' || entry.ownerId !== owner) return undefined;
  if (!('owner' in entry) || typeof entry.owner !== 'boolean') return undefined;
  if (!('set' in entry) || typeof entry.set !== 'boolean') return undefined;
  return { type: entry.type, ownerId: entry.ownerId, owner: entry.owner, set: entry.set };
}

/** Whether `row` is a write that could create or modify a property-set link for `owner`. */
export function mayAttach(row: Mutation, owner: number): boolean {
  if (row.type === 'CREATE_ENTITY') return row.entityId !== owner;
  if (row.type === 'UPDATE_POSITIONAL_ATTRIBUTE') {
    return row.entityId === owner ? row.attributeName === `@${HAS_PROPERTY_SETS}`
      : row.attributeName === `@${RELATED_OBJECTS}` || row.attributeName === `@${DEFINITION}`;
  }
  if (row.type === 'UPDATE_ATTRIBUTE') {
    return row.entityId === owner ? row.attributeName === 'HasPropertySets'
      : row.attributeName === 'RelatedObjects' || row.attributeName === 'RelatingPropertyDefinition';
  }
  return false;
}

/**
 * Earliest journal position after `sinceAt` where `by`'s current active attachment
 * of `setId` (or any set when `setId === undefined` on a blind view) to `owner`
 * took effect with both endpoints matching at the same point in the timeline.
 */
export function attachedAt(
  ctx: PropertyOverlayContext, by: number, owner: number, setId: number | undefined, sinceAt: number,
  sourceEndpoint?: SourceRelationEndpoints,
): number | undefined {
  const history = ctx.mutationHistory;
  if (!history) return undefined;
  const rows = historyForEntity(history, by).filter(row => !row.undone);
  if (!rows.length) return undefined;
  const positional = new Set<number>(), recordedPositional = new Set<number>();
  for (const row of rows) {
    if (row.type !== 'UPDATE_POSITIONAL_ATTRIBUTE') continue;
    if (row.attributeName === `@${RELATED_OBJECTS}`) recordedPositional.add(RELATED_OBJECTS);
    else if (row.attributeName === `@${DEFINITION}`) recordedPositional.add(DEFINITION);
  }
  const hasPositional = (slot: number) => positional.has(slot)
    || (!recordedPositional.has(slot) && ctx.positionalAttrMutations?.get(by)?.has(slot) === true);

  if (by === owner) {
    if (setId === undefined) {
      const layout = ctx.attributeLayout?.(owner);
      if (layout !== undefined && layout[HAS_PROPERTY_SETS] !== 'HasPropertySets') return undefined;
    }
    let at: number | undefined;
    for (const row of rows) {
      const pos = historyPosition(history, row.id);
      if (row.type === 'DELETE_ENTITY') { if (pos > sinceAt) at = undefined; continue; }
      const slot = writtenSlot(row, by, owner, positional, hasPositional);
      if (slot !== HAS_PROPERTY_SETS || pos <= sinceAt) continue;
      if (listsReferences(row.newValue) && (setId === undefined || mentions(row.newValue, setId))) {
        if (at === undefined) at = pos;
      } else {
        at = undefined;
      }
    }
    return at;
  }

  const created = ctx.newEntities?.peek(by);
  const hasCreate = created?.creationId !== undefined && rows.some(row => row.type === 'CREATE_ENTITY' && row.id === created.creationId);
  let exists: boolean, type: string | undefined, slot4: unknown, slot5: unknown;
  if (created) {
    exists = !hasCreate;
    type = exists ? created.type.toUpperCase() : undefined;
    slot4 = exists ? created.attributes[RELATED_OBJECTS] : undefined;
    slot5 = exists ? created.attributes[DEFINITION] : undefined;
  } else {
    exists = true;
    const seeded = sourceEndpoint && sourceEndpoint.ownerId === owner ? sourceEndpoint : undefined;
    const source = seeded ? undefined : readSourceRecord(ctx.attributeSource, by);
    if (seeded) {
      type = seeded.type;
      slot4 = seeded.owner ? KNOWN_MATCH : null;
      slot5 = seeded.set ? KNOWN_MATCH : null;
    } else if (source) {
      type = source.type;
      slot4 = source.slots[RELATED_OBJECTS];
      slot5 = source.slots[DEFINITION];
    } else if (setId !== undefined) {
      // Without source bytes, a slot never edited in the journal must already have matched in source.
      const first4 = rows.find(row => (row.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && row.attributeName === `@${RELATED_OBJECTS}`)
        || (row.type === 'UPDATE_ATTRIBUTE' && row.attributeName === 'RelatedObjects'));
      const first5 = rows.find(row => (row.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && row.attributeName === `@${DEFINITION}`)
        || (row.type === 'UPDATE_ATTRIBUTE' && row.attributeName === 'RelatingPropertyDefinition'));
      type = RELATION_TYPE;
      slot4 = !first4 ? KNOWN_MATCH : (first4.type === 'UPDATE_ATTRIBUTE' && typeof first4.oldValue === 'string' ? first4.oldValue : null);
      slot5 = !first5 ? KNOWN_MATCH : (first5.type === 'UPDATE_ATTRIBUTE' && typeof first5.oldValue === 'string' ? first5.oldValue : null);
    } else {
      const layout = ctx.attributeLayout?.(by);
      if (layout !== undefined && (layout[RELATED_OBJECTS] !== 'RelatedObjects' || layout[DEFINITION] !== 'RelatingPropertyDefinition')) return undefined;
      type = undefined;
      slot4 = UNKNOWN;
      slot5 = UNKNOWN;
    }
  }

  let at: number | undefined;
  for (const row of rows) {
    const pos = historyPosition(history, row.id);
    let changed = false;
    if (row.type === 'CREATE_ENTITY') {
      if (created && created.creationId === row.id) {
        exists = true;
        type = created.type.toUpperCase();
        slot4 = created.attributes[RELATED_OBJECTS];
        slot5 = created.attributes[DEFINITION];
        changed = true;
      }
    } else if (row.type === 'DELETE_ENTITY') {
      exists = false;
      type = '';
      slot4 = null;
      slot5 = null;
    } else if (row.type === 'UPDATE_ENTITY_TYPE') {
      type = (row.entityType ?? (typeof row.newValue === 'string' ? row.newValue : '')).toUpperCase();
    } else {
      const slot = writtenSlot(row, by, owner, positional, hasPositional);
      if (slot === RELATED_OBJECTS) { slot4 = row.newValue; changed = true; }
      else if (slot === DEFINITION) { slot5 = row.newValue; changed = true; }
    }
    if (pos <= sinceAt) continue;
    const ownerOk = slot4 === UNKNOWN ? setId === undefined : matchesOwner(slot4, owner);
    const setOk = slot5 === UNKNOWN ? setId === undefined : matchesSet(slot5, setId);
    const active = exists && (type === undefined || type === RELATION_TYPE) && ownerOk && setOk;
    if (!active) at = undefined;
    else if (changed && at === undefined) at = pos;
  }
  return at;
}
