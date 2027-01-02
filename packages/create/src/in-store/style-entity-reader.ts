/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getAttributeXsdTypes, recordSchemaOf } from '@ifc-lite/data';
import { effectiveCreatedRecord, effectiveSourceRecord } from '@ifc-lite/export/step-records';
import { iterateEffectiveEntityIds, type MutablePropertyView, type StoreEditor } from '@ifc-lite/mutations';
import { EntityExtractor, getAttributeNamesForSchema, namedMetadataValue, positionalMetadataValue, resolveEffectiveEntityRecord, createSchemaEntityNameSnapshot, getSchemaRegistryForVersion, type IfcDataStore } from '@ifc-lite/parser';

export interface StyleEntity {
  type: string;
  attributes: readonly unknown[];
}

/** Source refs are numeric; authored refs use `#123` strings. */
export function asRef(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value !== 'string') return null;
  // Match serializeStepValue's reference grammar without escaping ordinary text.
  const token = value.trim();
  if (!/^#\d+$/.test(token)) return null;
  const id = Number(token.slice(1));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function refList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const item of value) {
    const id = asRef(item);
    if (id !== null) out.push(id);
  }
  return out;
}

function isOverlayScanError(error: unknown): boolean {
  return error instanceof Error && (error as { code?: unknown }).code === 'STEP_OVERLAY_INVALID_ARGS';
}

// Mirrors serializeNamedAttribute's REAL-slot check: only applies when the
// effective type declares a REAL-typed attribute with this name in this schema.
function isRealSlot(
  type: string | undefined,
  attrName: string,
  version: 'IFC2X3' | 'IFC4' | 'IFC4X3',
  snapshot: ReturnType<typeof createSchemaEntityNameSnapshot>,
): boolean {
  if (!type) return false;
  if (getAttributeNamesForSchema(type, version, snapshot).indexOf(attrName) < 0) return false;
  const xsd = getAttributeXsdTypes(version, type, attrName);
  return Boolean(xsd?.includes('xs:double') && !xsd.includes('xs:integer'));
}

function isRejectedRealEdit(
  type: string | undefined,
  attrName: string,
  value: string,
  version: 'IFC2X3' | 'IFC4' | 'IFC4X3',
  snapshot: ReturnType<typeof createSchemaEntityNameSnapshot>,
): boolean {
  if (!isRealSlot(type, attrName, version, snapshot)) return false;
  const trimmed = value.trim();
  return trimmed !== '' && !Number.isFinite(Number(trimmed));
}

function hasMutablePositionalValue(positional: ReadonlyMap<number, unknown> | null | undefined): boolean {
  if (!positional) return false;
  for (const value of positional.values()) {
    if (typeof value === 'object' && value !== null) return true;
  }
  return false;
}

// Before resolveEffectiveEntityRecord unwraps literal markers, distinguish a
// cleared slot from stepString('$'). Parsed strings are already text (#14669).
export function copyPositionalValue(value: unknown): unknown {
  return typeof value === 'string' && value.trim() === '$' ? null : value;
}

/** Read one live entity as the next export will write it (#5249). */
export function createStyleEntityReader(
  store: IfcDataStore,
  editor: StoreEditor,
  // Copy operations need authored reference strings and typed markers intact.
  mode: 'authored' | 'exported' | 'copy' = 'authored',
): (id: number) => StyleEntity | null {
  const decodePositional = mode === 'exported' ? positionalMetadataValue
    : mode === 'copy' ? copyPositionalValue : (value: unknown) => value;
  const view = editor.getMutationView();
  // A model rebuilt from a shared room is IFC5 itself; its records are in the schema of the shared file.
  const schema = recordSchemaOf(store);
  const version = schema === 'IFC2X3' ? 'IFC2X3' : schema === 'IFC4X3' || schema === 'IFC5' ? 'IFC4X3' : 'IFC4';
  const snapshot = createSchemaEntityNameSnapshot(getSchemaRegistryForVersion(version));
  const extractor = store.source.byteLength > 0 ? new EntityExtractor(store.source) : null;
  const encoder = new TextEncoder();
  let cacheRevision: number | undefined;
  const sourceRecords = new Map<number, ReturnType<typeof effectiveSourceRecord>>();
  const readSourceRecord = (
    id: number,
    ref: { byteOffset: number; byteLength: number; type: string },
    cacheable: boolean,
  ) => {
    // A partial view without a revision cannot prove an earlier read is current.
    const revision = typeof view.getMutationRevision === 'function' ? view.getMutationRevision() : undefined;
    const useCache = cacheable && revision !== undefined;
    if (revision !== cacheRevision) {
      sourceRecords.clear();
      cacheRevision = revision;
    }
    if (useCache) {
      const cached = sourceRecords.get(id);
      if (cached) return cached;
    }
    const evaluated = effectiveSourceRecord(
      view,
      id,
      store.source.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength),
      ref.type,
      version,
    );
    if (useCache) sourceRecords.set(id, evaluated);
    return evaluated;
  };
  return (id) => {
    // Only a copy, which leaves its source as it is, reads the records of a room model: they have no STEP bytes to edit.
    const shared = mode === 'copy' && !editor.hasEntity(id) && !view.isDeleted(id) ? store.sharedFile?.records.get(id) : undefined;
    if (!shared && !editor.hasEntity(id)) return null;
    const created = view.readNewEntity?.(id) ?? view.getNewEntity(id);
    // @raw-entity-enumeration-ok point lookup for one effective candidate's source attributes
    const ref = created ? undefined : (
      store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id)
    );
    const retypeMutation = view.getEntityTypeMutation(id);
    const retype = retypeMutation?.newType;
    let named = view.getAttributeMutationsForEntity(id);
    const positional = view.getPositionalMutationsForEntity(id);
    const type = retype ?? created?.type ?? ref?.type ?? shared?.type;
    // A bare authored 1 can be a factor, while a parsed 1 can be a reference.
    // Let the writer qualify SELECTs before decoding the rendering for recolouring.
    const rendering = mode === 'exported' && type?.toUpperCase() === 'IFCSURFACESTYLERENDERING';
    const hasCreatedRealEdit = Boolean(
      created && named.some(edit => isRealSlot(type, edit.name, version, snapshot)),
    );
    const hasPendingSourceEdit = Boolean(
      ref && extractor && (retype !== undefined || named.length > 0 || (positional && positional.size > 0)),
    );
    if (rendering || hasCreatedRealEdit || hasPendingSourceEdit) {
      let record: { text: string; notWritten: string[] } | null = null;
      if (ref) {
        const sourceRecord = readSourceRecord(id, ref, !hasMutablePositionalValue(positional));
        if (sourceRecord.unreadable ?? false) return extractor ? extractor.extractEntity(ref) : null;
        record = sourceRecord;
      } else {
        try {
          record = effectiveCreatedRecord(view, id, version);
        } catch (error) {
          const rejectedReal = named.some(edit => isRejectedRealEdit(type, edit.name, edit.value, version, snapshot));
          if (rendering || rejectedReal || !isOverlayScanError(error)) throw error;
          // swallow-ok: authored reads and non-rendering records whose authored args fail to scan resolve via metadata when named REAL edits are writer-valid
          record = null;
        }
      }
      if (rendering || (ref && mode === 'exported')) {
        if (!record) throw new Error(`Cannot read created ${type ?? 'entity'} #${id} as exported STEP`);
        const bytes = encoder.encode(record.text);
        return new EntityExtractor(bytes).extractEntity({
          expressId: id, type: type ?? '', byteOffset: 0, byteLength: bytes.byteLength, lineNumber: 0,
        });
      }
      // A rejected REAL edit keeps the original token.
      const declined = new Set(record?.notWritten.map(reason => reason.split(' = ')[0]));
      named = named.filter(edit => !declined.has(edit.name));
    }
    const source = ref && extractor ? extractor.extractEntity(ref) : null;
    const authored = created ?? shared;
    const entity = authored ? { type: authored.type, attributes: authored.attributes.map(decodePositional) } : source;
    if (!entity) return null;
    return resolveEffectiveEntityRecord(entity, {
      retype,
      predefinedType: retypeMutation?.predefinedType,
      named: named
        .map(({ name, value }) => [name, namedMetadataValue(value, retype ?? entity.type, name, version)] as const),
      positional: [...(positional ?? [])]
        .map(([index, value]) => [index, decodePositional(value)] as const),
    }, version, snapshot);
  };
}

/** Effective IFC entity class as `StepExporter` will emit it (source or retyped). */
function effectiveExportedType(
  store: IfcDataStore,
  view: MutablePropertyView,
  expressId: number,
  wanted: ReadonlySet<string>,
): string | null {
  if (view.isDeleted(expressId)) return null;
  const ifWanted = (type: string | null | undefined): string | null => {
    const upper = type?.toUpperCase();
    return upper && wanted.has(upper) ? upper : null;
  };
  const retype = view.getEntityTypeMutation(expressId);
  if (view.hasNewEntity(expressId)) return ifWanted(retype?.newType ?? view.getNewEntityType(expressId));
  // @raw-entity-enumeration-ok point lookup of a source entity to resolve its effective type as exported
  const sourceRef = store.entityIndex.byId.get(expressId) ?? store.deferredEntityIndex?.get(expressId);
  if (!sourceRef) {
    const tabularType = store.entities?.getTypeName(expressId);
    if (!tabularType || tabularType === 'Unknown') return null;
    return ifWanted(retype?.newType ?? tabularType);
  }
  if (!retype || store.source.byteLength === 0) return ifWanted(retype?.newType ?? sourceRef.type);
  const sourceType = sourceRef.type.toUpperCase();
  const targetType = retype.newType.toUpperCase();
  const wantSource = wanted.has(sourceType);
  const wantTarget = wanted.has(targetType);
  if (!wantSource && !wantTarget) return null;
  if (wantSource && wantTarget && sourceType === targetType) return sourceType;
  const sourceText = store.source.decodeUtf8(sourceRef.byteOffset, sourceRef.byteOffset + sourceRef.byteLength);
  const unreadable = effectiveSourceRecord(view, expressId, sourceText, sourceRef.type, store.schemaVersion).unreadable ?? false;
  return ifWanted(unreadable ? sourceType : targetType);
}

/**
 * Iterate live entities whose exported IFC class matches `types`.
 * Unlike `iterateEffectiveEntityIds`, this preserves source types for
 * unreadable source records whose pending retype `StepExporter` drops.
 */
export function* iterateExportedEntityIds(
  store: IfcDataStore,
  view: MutablePropertyView,
  types: readonly string[],
  sourceIds?: Iterable<number>,
): IterableIterator<{ expressId: number; type: string }> {
  const wanted = new Set(types.map(type => type.toUpperCase()));
  const checked = new Set<number>();
  const maybeEmit = (expressId: number): { expressId: number; type: string } | null => {
    if (checked.has(expressId)) return null;
    checked.add(expressId);
    const exportedType = effectiveExportedType(store, view, expressId, wanted);
    return exportedType ? { expressId, type: exportedType } : null;
  };
  if (sourceIds !== undefined) {
    for (const expressId of sourceIds) {
      if (expressId === 0 || view.hasNewEntity(expressId)) continue;
      const entry = maybeEmit(expressId);
      if (entry) yield entry;
    }
    for (const { expressId } of iterateEffectiveEntityIds(store, view, types, [])) {
      const entry = maybeEmit(expressId);
      if (entry) yield entry;
    }
    return;
  }
  for (const { expressId } of iterateEffectiveEntityIds(store, view, types)) {
    const entry = maybeEmit(expressId);
    if (entry) yield entry;
  }
  for (const [expressId] of view.getTypeMutations()) {
    if (view.hasNewEntity(expressId)) continue;
    const entry = maybeEmit(expressId);
    if (entry) yield entry;
  }
}

/** One live styled item per target, including authored styles and retypes. */
export function indexExistingStyles(
  store: IfcDataStore,
  editor: StoreEditor,
  read: (id: number) => StyleEntity | null,
): Map<number, number> {
  const styledBy = new Map<number, number>();
  for (const { expressId } of iterateEffectiveEntityIds(store, editor.getMutationView(), ['IFCSTYLEDITEM'])) {
    const target = asRef(read(expressId)?.attributes[0]);
    if (target !== null) styledBy.set(target, expressId);
  }
  return styledBy;
}
