/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { CompactEntityIndex, getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import { type MutablePropertyView } from '@ifc-lite/mutations';
import { schemaAttributeNames } from './schema-attribute-names.js';
import { getRealTypedSlots, serializeAttributeSlot } from './attribute-real-slots.js';
import { collectRefsInByteRange } from './reference-collector.js';
import { getCompleteEntityIndex, type CompleteEntityIndex, type ExportEntityRef } from './entity-iteration.js';
import { effectiveCreatedRecord, effectiveSourceRecord } from './effective-source-record.js';
import { retypeArgTokens } from './retype.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { serializeNamedAttribute, serializePositionalOverride } from './step-attribute-serializers.js';

/** One exact STEP class, or a test for the uppercase class name. */
type ClassScope = string | ((sourceClass: string) => boolean);

/** Index lookup by id loses earlier duplicates. Keep every occurrence of a
 * matching id, in the same order as the complete scan, even across indexes. */
function* classRecords(index: CompleteEntityIndex, scope: ClassScope): Iterable<[number, ExportEntityRef]> {
  const wanted = typeof scope === 'string' ? (type: string) => type === scope : scope;
  if (index instanceof CompactEntityIndex) {
    const { expressIds, typeIndices, typeStrings, byteOffsets, byteLengths } = index.getColumns();
    const matches = typeStrings.map(name => wanted(name.toUpperCase()));
    for (let i = 0; i < expressIds.length; i++) {
      if (!matches[typeIndices[i]]) continue;
      const id = expressIds[i];
      // Compact columns are sorted by express id. Emit the whole run once.
      while (i > 0 && expressIds[i - 1] === id) i--;
      do {
        yield [id, { type: typeStrings[typeIndices[i]], byteOffset: byteOffsets[i], byteLength: byteLengths[i] }];
        i++;
      } while (i < expressIds.length && expressIds[i] === id);
      i--;
    }
    return;
  }
  const ids = new Set<number>(), matches = new Map<string, boolean>();
  for (const [id, { type }] of index) {
    let match = matches.get(type);
    if (match === undefined) matches.set(type, match = wanted(type.toUpperCase()));
    if (match) ids.add(id);
  }
  for (const entry of index) if (ids.has(entry[0])) yield entry;
}

type Inverse = Map<number, number[]>;
type ClassTest = Exclude<ClassScope, string>;
const sourceReferences = new WeakMap<IfcDataStore, {
  source: IfcDataStore['source'];
  primary: IfcDataStore['entityIndex']['byId'];
  deferred: IfcDataStore['deferredEntityIndex'];
  size: number;
  scans: Map<string | undefined, Inverse>;
  /** Weak: a test written inline for one call must not keep its scan for as long as the model is open. */
  testScans: WeakMap<ClassTest, Inverse>;
}>();

function sourceInverse(store: IfcDataStore, sourceClass?: ClassScope): Inverse {
  const index = getCompleteEntityIndex(store);
  const scope = typeof sourceClass === 'string' ? sourceClass.toUpperCase() : sourceClass;
  let cache = sourceReferences.get(store);
  // @raw-entity-enumeration-ok identity only, actual enumeration uses the complete index
  const primary = store.entityIndex.byId;
  if (!cache || cache.source !== store.source || cache.primary !== primary
    || cache.deferred !== store.deferredEntityIndex || cache.size !== index.size) {
    cache = { source: store.source, primary, deferred: store.deferredEntityIndex, size: index.size, scans: new Map(), testScans: new WeakMap() };
    sourceReferences.set(store, cache);
  }
  const cached = typeof scope === 'function' ? cache.testScans.get(scope) : cache.scans.get(scope);
  if (cached) return cached;
  const inverse: Inverse = new Map();
  for (const [id, record] of scope === undefined ? index : classRecords(index, scope)) {
    for (const ref of new Set(collectRefsInByteRange(store.source, record.byteOffset, record.byteLength))) {
      if (ref === id) continue;
      const parents = inverse.get(ref) ?? [];
      parents.push(id); inverse.set(ref, parents);
    }
  }
  if (typeof scope === 'function') cache.testScans.set(scope, inverse);
  else cache.scans.set(scope, inverse);
  return inverse;
}

type Referencers = (id: number) => readonly number[];
/** `stores.map(sourceReferencers)` passes an index and the array after the model. */
const classOnly = (sourceClass: ClassScope | undefined): ClassScope | undefined => (
  typeof sourceClass === 'string' || typeof sourceClass === 'function' ? sourceClass : undefined);

/** Source-only reverse references, for ids of one exact STEP class or of the classes a test accepts.
 * The test receives the uppercase class name and must always give the same answer for it: its scan is cached by the
 * function for as long as that function lives. Pass the same function again, as a new one scans again. */
export function sourceReferencers(store: IfcDataStore, sourceClass: string | ((sourceClass: string) => boolean) | undefined): Referencers;
/** Source-only reverse references. This form stays last, for `bind`, `Parameters` and `map` callbacks take the last one. */
export function sourceReferencers(store: IfcDataStore): Referencers;
export function sourceReferencers(store: IfcDataStore, sourceClass?: ClassScope): Referencers {
  const inverse = sourceInverse(store, classOnly(sourceClass));
  return (id) => [...(inverse.get(id) ?? [])];
}

/**
 * The live reverse-reference lookup: which entities reference `id` once the
 * overlay is applied (created records, edited source records and tombstones).
 * The immutable source inverse is cached per model; authored and edited
 * creations are read by indexed reference candidate on demand.
 * Build one lookup per synchronous planning request. The optional exact class,
 * or test for class names as in `sourceReferencers`, restricts only the source
 * scan. Always check live types for overlay candidates. Omit it when a class it
 * leaves out could hold the reference, or when a retype could add a source parent.
 */
export function effectiveReferencers(store: IfcDataStore, view: MutablePropertyView, sourceClass: string | ((sourceClass: string) => boolean) | undefined): Referencers;
/** Every source class. This form stays last, for `bind`, `Parameters` and `map` callbacks take the last one. */
export function effectiveReferencers(store: IfcDataStore, view: MutablePropertyView): Referencers;
export function effectiveReferencers(store: IfcDataStore, view: MutablePropertyView, sourceClass?: ClassScope): Referencers {
  const scanned = classOnly(sourceClass);
  let baseline: Map<number, number[]> | undefined;
  const encoder = new TextEncoder();
  const cached = new Map<number, readonly number[]>();
  let legacyEdited: number[] | undefined;
  let legacyCreated: ReturnType<MutablePropertyView['getNewEntities']> | undefined;
  return (id) => {
    const found = cached.get(id);
    if (found) return found;
    // Newly allocated ids can only be referenced by creations or slot edits.
    const sourceParents = view.hasNewEntity(id) ? undefined : (baseline ??= sourceInverse(store, scanned)).get(id);
    const parents: number[] = [], original = new Set(sourceParents);
    const overrideCandidates = view.getAttributeOverrideReferenceCandidates?.(id);
    const overrideSet = overrideCandidates ? new Set(overrideCandidates) : undefined;
    const candidates = new Set([
      ...original, ...(overrideCandidates
        ?? (legacyEdited ??= view.getEffectiveChanges().map(change => change.entityId))),
      ...Array.from(view.getNewEntitiesReferencing?.(id)
        ?? (legacyCreated ??= view.readNewEntities?.() ?? view.getNewEntities()), entity => entity.expressId),
    ]);
    // Candidate indices may over-count. Only the exact exporter grammar decides
    // whether a queued slot edit actually writes a reference (including REAL
    // rejection, quoted SELECT/string values and deferred source atoms).
    for (const expressId of candidates) {
      if (expressId === id || view.isDeleted(expressId)) continue;
      let created: ReturnType<typeof effectiveCreatedRecord>;
      try {
        created = effectiveCreatedRecord(view, expressId, store.schemaVersion);
      } catch {
        // swallow-ok: an unwritable created record cannot be scanned; inspect authored attributes and overrides directly
        if (fallbackCreatedReferences(view, expressId, id, store.schemaVersion, overrideSet?.has(expressId) ?? false, encoder)) {
          parents.push(expressId);
        }
        continue;
      }
      let text: string;
      if (created) text = created.text;
      else {
        if (!view.getPositionalMutationsForEntity(expressId)?.size && !view.getAttributeMutationsForEntity(expressId).length && !view.getEntityTypeMutation(expressId)) {
          if (original.has(expressId)) parents.push(expressId);
          continue;
        }
        // @raw-entity-enumeration-ok point lookup of a candidate's immutable bytes, including deferred atoms
        const source = store.entityIndex.byId.get(expressId) ?? store.deferredEntityIndex?.get(expressId);
        if (!source) continue;
        text = effectiveSourceRecord(view, expressId, store.source.decodeUtf8(source.byteOffset, source.byteOffset + source.byteLength), source.type, store.schemaVersion).text;
      }
      const bytes = encoder.encode(text);
      if (collectRefsInByteRange(bytes, 0, bytes.length).includes(id)) parents.push(expressId);
    }
    cached.set(id, parents);
    return parents;
  };
}

function fallbackCreatedReferences(
  view: MutablePropertyView,
  expressId: number,
  id: number,
  schemaVersion: string | undefined,
  fromOverrideIndex: boolean,
  encoder: TextEncoder,
): boolean {
  const row = view.readNewEntity?.(expressId) ?? view.getNewEntity(expressId);
  if (!row) return fromOverrideIndex;
  const hasPositional = typeof view.getPositionalMutationsForEntity === 'function';
  const hasNamed = typeof view.getAttributeMutationsForEntity === 'function';
  const positional = hasPositional ? view.getPositionalMutationsForEntity(expressId) : null;
  const named = hasNamed ? view.getAttributeMutationsForEntity(expressId) : null;
  const undecided = !hasPositional || !hasNamed;
  const schema = (schemaVersion as IfcSchemaVersion | undefined) || 'IFC4';
  const retype = view.getEntityTypeMutation?.(expressId) ?? null;
  const effectiveType = retype?.newType ?? row.type;
  const realSlots = getRealTypedSlots(effectiveType, schema);
  const attrNames = schemaAttributeNames(effectiveType, schema);
  const coveredSlots = new Set<number>();
  let failedTokens: Map<string, unknown> | undefined;
  const rawTokens = row.attributes.map((value, i) => {
    try {
      return serializeAttributeSlot(row.type, i, value, schema);
    } catch {
      // swallow-ok: an unwritable authored slot carries no usable current token; keep its raw value for ref fallback
      const marker = `\0failed:${i}`;
      (failedTokens ??= new Map()).set(marker, value);
      return marker;
    }
  });
  const tokens = retype
    ? retypeArgTokens(rawTokens, row.type, effectiveType, retype.predefinedType, schema).tokens
    : rawTokens;
  const needsPad = Boolean(named?.some(({ name }) => attrNames.indexOf(name) >= tokens.length))
    || (positional ? [...positional.keys()].some(index => index >= tokens.length && index < attrNames.length) : false);
  const effectiveLength = needsPad ? Math.max(tokens.length, attrNames.length) : tokens.length;
  const authoredToken = (targetIndex: number): string => {
    const token = tokens[targetIndex];
    return token === undefined || failedTokens?.has(token) ? '$' : token;
  };
  const tokenMentionsId = (token: string): boolean => {
    const bytes = encoder.encode(token);
    return collectRefsInByteRange(bytes, 0, bytes.length).includes(id);
  };
  // An override that cannot serialize conservatively counts as referencing id when its raw value mentions id.
  const mentionsId = (
    index: number,
    serialize: () => string | null,
    value: unknown,
  ): boolean => {
    try {
      const token = serialize();
      if (token === null) return false;
      coveredSlots.add(index);
      return tokenMentionsId(token);
    } catch {
      // swallow-ok: an unwritable override conservatively counts as referencing id when its raw value mentions id
      return rawValueMentionsId(value, id);
    }
  };
  if (positional) {
    for (const [index, value] of positional) {
      if (index < 0 || index >= effectiveLength) continue;
      if (mentionsId(index, () => serializePositionalOverride(effectiveType, index, value, authoredToken(index), realSlots, schema), value)) return true;
    }
  }
  if (named && attrNames.length > 0) {
    for (const { name, value } of named) {
      const index = attrNames.indexOf(name);
      if (index < 0 || coveredSlots.has(index)) continue;
      if (mentionsId(index, () => serializeNamedAttribute(effectiveType, index, value, authoredToken(index), realSlots, schema), value)) return true;
    }
  }
  // Scan the exporter-ordered authored tokens for slots no override decided.
  for (let i = 0; i < tokens.length; i++) {
    if (coveredSlots.has(i)) continue;
    const token = tokens[i];
    const failed = failedTokens?.get(token);
    if (failed !== undefined) {
      if (rawValueMentionsId(failed, id)) return true;
      continue;
    }
    if (tokenMentionsId(token)) return true;
  }
  return undecided && fromOverrideIndex;
}

/** Looser than authoredEntityRefs: also finds `#id` in raw token strings, arrays and object values. */
function rawValueMentionsId(value: unknown, id: number): boolean {
  const visited = new Set<object>();
  const pending: unknown[] = [value];
  while (pending.length) {
    const current = pending.pop();
    if (typeof current === 'string') {
      for (const match of current.matchAll(/#([0-9]+)/g)) {
        if (Number(match[1]) === id) return true;
      }
    } else if (current && typeof current === 'object' && !visited.has(current)) {
      visited.add(current);
      if (Array.isArray(current)) {
        for (const child of current) pending.push(child);
      } else {
        for (const child of Object.values(current)) pending.push(child);
      }
    }
  }
  return false;
}

/** In-place writes may only affect the requested products. A shared geometry
 * or placement leaf is refused before writing rather than moving/resizing a
 * second occurrence. Reverse walks stop at products and are iterative. */
export function editOwnershipRefusal(
  store: IfcDataStore, view: MutablePropertyView, writtenIds: readonly number[], allowedProducts: ReadonlySet<number>,
): string | null {
  if (writtenIds.length === 0) return null;
  const referencers = effectiveReferencers(store, view);
  const queue = [...writtenIds], visited = new Set<number>();
  while (queue.length) {
    const id = queue.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    if (view.isDeleted(id)) continue;
    // @raw-entity-enumeration-ok point class fallback after tombstone, retype and created-record handling
    const type = view.getEntityTypeMutation(id)?.newType ?? view.getNewEntity(id)?.type ?? store.entityIndex.byId.get(id)?.type;
    if (type && getInheritanceChainAcrossSchemas(type).includes('IfcProduct')) {
      if (!allowedProducts.has(id)) return `The edit shares placement or geometry with #${id}; shared occurrences cannot be edited in place`;
      continue;
    }
    queue.push(...referencers(id));
  }
  return null;
}
