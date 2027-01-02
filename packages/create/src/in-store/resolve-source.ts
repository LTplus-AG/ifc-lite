/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pull the `SourceAttributes` shape consumed by `duplicateInStore`
 * from a parsed `IfcDataStore`. Resolves the source entity's
 * positional attributes, walks the placement chain to find its
 * cartesian-point location and parent placement, and looks up the
 * containing storey.
 *
 * Lives in @ifc-lite/create alongside the in-store builders so the
 * backend layer can call it without needing parser internals.
 */

import { EntityExtractor, effectiveStoreyId, propertyDefinitionsInModel, relatingValue, type IfcDataStore } from '@ifc-lite/parser';
import { type IfcAttributeValue, type NewEntity, type StoreEditor } from '@ifc-lite/mutations';
import { IfcTypeEnumFromString, isSpatialStructureType, isStoreyLikeSpatialTypeName, recordSchemaOf, resolvedTypeName } from '@ifc-lite/data';
import { asRef, createStyleEntityReader, refList } from './style-entity-reader.js';
import type { SourceAttributes, SourceAssociation, Vec3 } from './duplicate.js';
import { deletedDefinitions } from './deleted-definitions.js';
import { sourceAssociationCandidates, sourceSpatialContext } from './source-relationships.js';
import { assertElementUnit } from './edit/element-unit-guard.js';
import { writableLengthUnitScale } from './project-measure-scales.js';

/**
 * Rel types whose `RelatedObjects` list is replayed against a
 * duplicate so the export carries the same psets / qsets / material /
 * classifications / documents / type binding as the source.
 *
 * `IFCRELCONTAINEDINSPATIALSTRUCTURE` is intentionally excluded — the
 * duplicate flow already emits a fresh one anchored to the source's
 * storey (see `duplicate.ts` step 5).
 */
const ASSOCIATION_REL_TYPES = [
  'IFCRELDEFINESBYPROPERTIES',     // psets + qsets (RelatingPropertyDefinition)
  'IFCRELDEFINESBYTYPE',           // type binding
  'IFCRELASSOCIATESMATERIAL',
  'IFCRELASSOCIATESCLASSIFICATION',
  'IFCRELASSOCIATESDOCUMENT',
] as const;

/** A reference slot as the verbatim `#N` token the editor writes back, or null when omitted. */
function refToken(v: unknown): string | null {
  const id = asRef(v);
  return id === null ? null : `#${id}`;
}

function asNumber(v: IfcAttributeValue | undefined): number | null {
  if (typeof v === 'number') return v;
  return null;
}

/**
 * Effective storeys resolved once for one copy batch (#8452). A copy never
 * changes a source's containment: copies get their own containment, and
 * relationships only gain copied members. So the storey a source had when
 * the batch began answers every later lookup in that batch, instead of each
 * copied element re-resolving the session's spatial overlay two to four
 * times. Scope it to one synchronous batch; never keep it across edits.
 */
export interface DuplicateSourceScope {
  readonly storeys: Map<number, number | null>;
  /** The session's relationships that place an object, by that object: the sources of a batch share their storey's.
   * Optional: without it every source looks them up itself. */
  readonly placing?: Map<number, readonly NewEntity[]>;
}

/** The storey saving this session would give `sourceExpressId`, memoised in `scope`. */
export function duplicateSourceStoreyId(store: IfcDataStore, sourceExpressId: number, editor?: StoreEditor, scope?: DuplicateSourceScope): number | null {
  if (scope?.storeys.has(sourceExpressId)) return scope.storeys.get(sourceExpressId)!;
  // The duplicate must inherit the storey that saving this session would
  // produce, including edited/deleted containment and aggregate ancestors.
  const view = editor?.getMutationView();
  const spatialContext = view?.hasPendingChanges() ? sourceSpatialContext(store, view, sourceExpressId, scope?.placing) : null;
  let storeyId = effectiveStoreyId(store, sourceExpressId, spatialContext) ?? null;
  // A room can know the storey without having its complete project chain. Consult
  // that original assignment only while the source and its route are still live.
  if (storeyId === null && store.sharedFile && spatialContext && !spatialContext.removedParent && !spatialContext.isDeleted(sourceExpressId)) {
    const original = effectiveStoreyId(store, sourceExpressId);
    if (original !== undefined && !spatialContext.isDeleted(original) && isStoreyLikeSpatialTypeName(spatialContext.typeName(original))) {
      storeyId = original;
    }
  }
  scope?.storeys.set(sourceExpressId, storeyId);
  return storeyId;
}

/**
 * Resolve everything `duplicateInStore` needs to clone a source
 * IfcRoot product. Throws when the source isn't an IfcProduct
 * (no ObjectPlacement at index 5).
 */
export function resolveDuplicateSource(
  store: IfcDataStore,
  sourceExpressId: number,
  editor?: StoreEditor,
  scope?: DuplicateSourceScope,
): SourceAttributes {
  if (!store.source) {
    throw new Error('resolveDuplicateSource: data store has no source bytes');
  }
  if (editor?.getMutationView().isDeleted(sourceExpressId)) {
    throw new Error(`resolveDuplicateSource: entity #${sourceExpressId} was deleted`);
  }
  assertElementUnit(store, editor?.getMutationView(), sourceExpressId);
  const extractor = new EntityExtractor(store.source);
  // With a session editor, every record is read as the next export writes it:
  // an element created this session (it has no source bytes) and a moved one
  // (its placement point edited) are duplicated as they are now (#6232 C3).
  const read = editor ? createStyleEntityReader(store, editor, 'copy') : (id: number) => {
    // @raw-entity-enumeration-ok point read of the duplicated source product's own placement chain when no session editor was supplied
    const ref = store.entityIndex.byId.get(id);
    return ref ? extractor.extractEntity(ref) : null;
  };
  const sourceEntity = read(sourceExpressId);
  if (!sourceEntity) {
    throw new Error(`resolveDuplicateSource: entity #${sourceExpressId} not found`);
  }
  const sourceUpper = sourceEntity.type.toUpperCase();
  if (sourceUpper === 'IFCEXTERNALSPATIALELEMENT' || isSpatialStructureType(IfcTypeEnumFromString(sourceUpper))) {
    throw new Error(`resolveDuplicateSource: spatial structure entity #${sourceExpressId} (${sourceEntity.type}) cannot be duplicated`);
  }

  const attrs = [...sourceEntity.attributes] as IfcAttributeValue[];
  // OwnerHistory is optional in IFC4, so null is a valid round-trip
  // value here. The duplicate flow re-emits null on the new entity.
  const ownerHistoryId = asRef(attrs[1]);
  const placementId = asRef(attrs[5]);
  const representationId = asRef(attrs[6]);
  // A parsed `#N` is a bare number, which the editor would write back as an
  // INTEGER, not a reference: carry the product's reference slots as `#N`.
  attrs[1] = ownerHistoryId === null ? null : `#${ownerHistoryId}`;
  attrs[6] = representationId === null ? null : `#${representationId}`;

  if (placementId === null) {
    throw new Error(
      `resolveDuplicateSource: #${sourceExpressId} has no ObjectPlacement — only IfcProduct can be duplicated`,
    );
  }
  attrs[5] = `#${placementId}`;

  const placementEntity = read(placementId);
  if (!placementEntity) {
    throw new Error(`resolveDuplicateSource: could not read placement #${placementId}`);
  }

  // An IfcGridPlacement has no local point, parent or axes to read: a product
  // pointing straight at one is placed by the grid (`copy-placement.ts`, #9199).
  const onGrid = placementEntity.type.toUpperCase() === 'IFCGRIDPLACEMENT';
  const parentPlacementId = onGrid ? null : asRef(placementEntity.attributes[0]);   // PlacementRelTo
  let axisRef: string | null = null;
  let refDirectionRef: string | null = null;
  let sourceLocation: Vec3 = [0, 0, 0];
  if (!onGrid) {
    const axisPlacementId = asRef(placementEntity.attributes[1]);     // RelativePlacement
    if (axisPlacementId === null) {
      throw new Error(
        `resolveDuplicateSource: placement #${placementId} has no RelativePlacement`,
      );
    }

    const axisEntity = read(axisPlacementId);
    if (!axisEntity) {
      throw new Error(`resolveDuplicateSource: could not read axis #${axisPlacementId}`);
    }

    const locationId = asRef(axisEntity.attributes[0]);  // Location → IfcCartesianPoint
    axisRef = refToken(axisEntity.attributes[1]);     // Axis (optional)
    refDirectionRef = refToken(axisEntity.attributes[2]); // RefDirection (optional)

    if (locationId !== null) {
      const coords = read(locationId)?.attributes[0];
      if (Array.isArray(coords)) {
        sourceLocation = [
          asNumber(coords[0] as IfcAttributeValue) ?? 0,
          asNumber(coords[1] as IfcAttributeValue) ?? 0,
          asNumber(coords[2] as IfcAttributeValue) ?? 0,
        ];
      }
    }
  }

  const storeyId = duplicateSourceStoreyId(store, sourceExpressId, editor, scope);

  // Association rels that reference the source — replayed against
  // the duplicate by `duplicateInStore` so the exported STEP carries
  // the same psets / qsets / material / classifications / documents
  // / type binding.
  const associations = collectSourceAssociations(store, extractor, sourceExpressId, editor);

  // Metres per native unit (0.001 for a millimetre file) — lets the
  // duplicate flow convert its metre offset onto the native-unit
  // sourceLocation. Falls back to 1 (metres) on extraction failure, except
  // in a shared model that says its unit is not known.
  const lengthUnitScale = writableLengthUnitScale(store, 'resolveDuplicateSource');

  // Canonical PascalCase, or the raw STEP type as parsed (#4933).
  const type = resolvedTypeName(store.entities, sourceExpressId) ?? sourceEntity.type;
  if (!type) {
    throw new Error(
      `resolveDuplicateSource: #${sourceExpressId} has no resolvable IFC type — cannot duplicate`,
    );
  }

  const schema = recordSchemaOf(store);
  return {
    type,
    attributes: attrs,
    placementExpressId: placementId,
    parentPlacementId,
    ...(onGrid ? { onGridPlacement: true } : {}),
    sourceLocation,
    representationId,
    ownerHistoryId,
    axisRef,
    refDirectionRef,
    storeyId,
    lengthUnitScale,
    associations,
    ...(schema ? { schema } : {}),
  };
}

/**
 * Walk the parsed entity index for every association rel type and
 * gather the ones whose `RelatedObjects` list contains `sourceId`.
 * Returns one `SourceAssociation` per matching rel — duplicate flow
 * emits a fresh rel of the same type pointing at the duplicate.
 */
function collectSourceAssociations(
  store: IfcDataStore,
  extractor: EntityExtractor,
  sourceId: number,
  editor: StoreEditor | undefined,
): SourceAssociation[] {
  const out: SourceAssociation[] = [];
  // The session's effective relationships (#5249): one deleted this session is
  // not replayed onto the duplicate, one created this session (a type binding,
  // a material) is, and a queued edit to a relationship is what gets copied.
  const view = editor?.getMutationView() ?? null;
  const isDeleted = deletedDefinitions(view, sourceId);

  const read = editor
    ? createStyleEntityReader(store, editor, 'copy')
    : (id: number) => {
      // @raw-entity-enumeration-ok point read of one effective candidate's source bytes when no session editor was supplied
      const ref = store.entityIndex.byId.get(id);
      return ref ? extractor.extractEntity(ref) : null;
    };
  for (const { expressId: relId, type } of sourceAssociationCandidates(store, view, sourceId, ASSOCIATION_REL_TYPES)) {
    const entity = read(relId);
    if (!entity) continue;
    // Decoded '#12' text looks like an authored reference. Check the actual
    // tokens only on candidate rows, before copying the association (#14669).
    const members = entity.attributes[4];
    if (!Array.isArray(members) || !members.some(member => asRef(member) === sourceId)) continue;
    const edits = view?.getPositionalMutationsForEntity(relId);
    const created = view?.readNewEntity?.(relId) ?? view?.getNewEntity(relId);
    let relatedIds: number[];
    if (edits?.has(4) || created) {
      // Read before literal markers are unwrapped. Positional edits win.
      relatedIds = refList(edits?.has(4) ? edits.get(4) : created?.attributes[4]);
    } else {
      // @raw-entity-enumeration-ok point lookup of an unedited RelatedObjects slot
      const ref = store.entityIndex.byId.get(relId) ?? store.deferredEntityIndex?.get(relId);
      if (ref) {
        relatedIds = extractor.referencesInList(ref, 4).filter(id => id > 0);
      } else if (store.sharedFile?.records.has(relId)) {
        // A relationship of a room model has no source bytes; duplicateInStore checks it against the editor's room records (#14903).
        relatedIds = refList(members);
      } else {
        continue;
      }
    }
    if (!relatedIds.includes(sourceId)) continue;

    const ownerHistoryId = asRef(entity.attributes[1]);
    // RelatingPropertyDefinition is an IfcPropertySetDefinitionSelect: one
    // reference, a bare set or IFCPROPERTYSETDEFINITIONSET((...)) (#7681).
    // Every other Relating* slot is one reference.
    const relatingExpressIds = type.toUpperCase() === 'IFCRELDEFINESBYPROPERTIES'
      ? propertyDefinitionsInModel(store, entity.attributes[5], view, asRef).filter(id => {
        // Logical deletion does not rewrite the raw relationship until export.
        // A copy inherits the effective source, not its deleted saved sets (#9296).
        const definition = read(id);
        return !definition || !isDeleted(id, definition.type, definition.attributes);
      })
      : [asRef(relatingValue(store, relId, entity.attributes[5], view))].filter((id): id is number => id !== null);
    const relatingExpressId = relatingExpressIds[0];
    // RelatingPropertyDefinition / RelatingType / etc. is required
    // by the schema, so a missing one is a hard skip. OwnerHistory
    // is optional (IFC4) — null is fine and round-trips cleanly.
    if (relatingExpressId === undefined) continue;

    const name = typeof entity.attributes[2] === 'string' ? entity.attributes[2] : null;
    const description = typeof entity.attributes[3] === 'string' ? entity.attributes[3] : null;

    // Canonical PascalCase when the table has it; association rels are
    // usually categorised out of the `EntityTable` entirely, so the
    // effective STEP class the iterator reports is the fallback.
    const canonicalRelType = resolvedTypeName(store.entities, relId) ?? type;
    out.push({
      relType: canonicalRelType,
      ownerHistoryId,
      name,
      description,
      relatingExpressId,
      ...(relatingExpressIds.length > 1 ? { relatingExpressIds } : {}),
      relId,
      relatedIds,
    });
  }
  return out;
}
