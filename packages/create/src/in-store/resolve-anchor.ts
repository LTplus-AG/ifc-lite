/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Resolve a `SpatialAnchor` from a parsed `IfcDataStore` and optional live
 * mutation view.
 *
 * Walks the entity index for the IfcOwnerHistory, the 'Body'
 * IfcGeometricRepresentationSubContext (falling back to the model's
 * 3D IfcGeometricRepresentationContext), and the target storey's
 * IfcLocalPlacement.
 */

import { createSchemaEntityNameSnapshot, EntityExtractor, getSchemaRegistryForVersion, resolveEffectiveEntityRecord, type EffectiveEntityRecord, type IfcDataStore, type SchemaEntityNameSnapshot } from '@ifc-lite/parser';
import { iterateEffectiveEntities, recordSchemaOf, type EffectiveEntityOverlay } from '@ifc-lite/data';
import type { IfcAttributeValue, MutablePropertyView } from '@ifc-lite/mutations';
import type { SpatialAnchor, SpatialAnchorSchema } from './anchor.js';
import { copyPositionalValue } from './style-entity-reader.js';
import { assertElementUnit } from './edit/element-unit-guard.js';
import { projectMeasureScales, readableMeasureScale, writableLengthUnitScale } from './project-measure-scales.js';

export function resolveSpatialAnchor(
  store: IfcDataStore,
  storeyExpressId: number,
  view?: MutablePropertyView | null,
): SpatialAnchor {
  // Everything is authored in the first project's unit, so nothing may go into a project that has another one.
  assertElementUnit(store, view, storeyExpressId);
  // Builder params are metres; the file may not be (e.g. millimetre Revit
  // exports). Resolve the length-unit scale here so builders can emit
  // coordinates in the file's native unit — mirrors the read-side
  // conversion in extract-walls.ts.
  // Keep the metre fallback on a failed lookup, but don't hide it — a wrong
  // scale emits silently mis-sized geometry. `safeLengthUnitScale` warns.
  // A shared model says when its unit is not known, and is refused (#14943).
  const lengthUnitScale = writableLengthUnitScale(store, 'resolveSpatialAnchor');
  const reader = new AnchorEntityReader(store, view);
  // OwnerHistory is OPTIONAL from IFC4 onward — minimal files (including
  // ifc-lite's own exports) legitimately omit it. Builders emit `$` then.
  const ownerHistoryId = reader.firstId('IFCOWNERHISTORY');

  const rootContextId = reader.rootContextId();
  const bodyContextId = reader.contextId('body', rootContextId);
  if (bodyContextId === null) {
    // Shared by an older version, or by an owner whose file has records that could not be read.
    if (store.sharedFile?.fileUnavailable) {
      throw new Error('People who joined cannot add elements on this storey because the shared file’s placement or context records could not be read or exceed the sharing limit. Correct the source file before sharing it again.');
    }
    if (store.sharedFile) {
      throw new Error('This shared model is missing the file records needed to add elements. The person who shared it has to share it again in a new room before you can add elements here.');
    }
    throw new Error('resolveSpatialAnchor: no IfcGeometricRepresentationContext (or Body subcontext) found in store');
  }

  const axisContextId = reader.contextId('axis', rootContextId);
  if (axisContextId === null) {
    throw new Error('resolveSpatialAnchor: no IfcGeometricRepresentationContext (or Axis subcontext) found in store');
  }


  const storeyPlacementId = reader.storeyPlacementId(storeyExpressId);
  if (storeyPlacementId === null) {
    throw new Error(`resolveSpatialAnchor: storey #${storeyExpressId} has no resolvable IfcLocalPlacement`);
  }

  const schema = (recordSchemaOf(store) ?? 'IFC4') as SpatialAnchorSchema;

  // Unlike IFC4+, IfcRoot.OwnerHistory is MANDATORY in IFC2X3. Every builder
  // (addWallToStore, addBeamToStore, ...) blindly emits `$` when
  // ownerHistoryId is null, which is fine for IFC4+ but would silently write
  // a malformed IFC2X3 file (mandatory attribute emitted as `$`) for a store
  // that itself is missing IfcOwnerHistory. Refuse here rather than let that
  // through quietly.
  if (schema === 'IFC2X3' && ownerHistoryId === null) {
    throw new Error(
      'resolveSpatialAnchor: IFC2X3 requires IfcOwnerHistory (IfcRoot.OwnerHistory is mandatory in ' +
        'IFC2X3), but the store has none — cannot author new IFC2X3 elements without one',
    );
  }

  return { ownerHistoryId, bodyContextId, axisContextId, rootContextId, storeyId: storeyExpressId, storeyPlacementId, schema, lengthUnitScale, getMeasureUnitScales: () => projectMeasureScales(store),
    readMeasureUnitScale: measure => readableMeasureScale(store, measure) };
}

/**
 * Read source and overlay entities through the same effective ID boundary.
 * Shared with `resolve-host.ts`, whose host-geometry walk needs the same
 * overlay-aware point lookups.
 */
/** The live Body subcontext (or root 3D context) a style or shape is drawn in, or null when the model has none. */
export function resolveBodyContextId(store: IfcDataStore, view?: MutablePropertyView | null): number | null {
  const reader = new AnchorEntityReader(store, view);
  return reader.contextId('body', reader.rootContextId());
}

export interface AnchorOverlayView extends EffectiveEntityOverlay {
  readNewEntity?(expressId: number): { expressId: number; type: string; attributes: IfcAttributeValue[] } | null;
  getNewEntity(expressId: number): { expressId: number; type: string; attributes: IfcAttributeValue[] } | null;
  getEntityTypeMutation(expressId: number): { readonly newType: string } | null | undefined;
  getAttributeMutationsForEntity(entityId: number): Array<{ name: string; value: string }>;
  getPositionalMutationsForEntity(expressId: number): ReadonlyMap<number, IfcAttributeValue> | null;
}

export class AnchorEntityReader {
  private readonly extractor: EntityExtractor | null;

  constructor(
    private readonly store: IfcDataStore | null,
    private readonly view: AnchorOverlayView | null | undefined,
    private schemaNames?: SchemaEntityNameSnapshot,
  ) {
    this.extractor = store && store.source.byteLength > 0 ? new EntityExtractor(store.source) : null;
  }

  *ids(type: string): IterableIterator<number> {
    const seen = new Set<number>();
    for (const { expressId } of iterateEffectiveEntities(this.store ?? { entityIndex: { byType: new Map(), byId: new Map() } }, this.view, [type])) {
      seen.add(expressId);
      yield expressId;
    }
    const shared = this.store?.sharedFile?.records;
    if (!shared) return;
    const target = type.toUpperCase();
    for (const [expressId, record] of shared) {
      if (seen.has(expressId) || this.view?.isDeleted(expressId)) continue;
      const effectiveType = (this.view?.getEntityTypeMutation(expressId)?.newType ?? record.type).toUpperCase();
      if (effectiveType === target) yield expressId;
    }
  }

  firstId(type: string): number | null {
    return this.ids(type).next().value ?? null;
  }

  /** Prefer the named subcontext, then the root 3D context. */
  contextId(identifier: 'body' | 'axis', rootContextId: number | null): number | null {
    for (const id of this.ids('IFCGEOMETRICREPRESENTATIONSUBCONTEXT')) {
      const value = this.entity(id)?.attributes[1];
      if (typeof value === 'string' && value.toLowerCase() === identifier) return id;
    }

    return rootContextId;
  }

  /** The model's root 3D context, never a subcontext. */
  rootContextId(): number | null {
    let fallback: number | null = null;
    for (const id of this.ids('IFCGEOMETRICREPRESENTATIONCONTEXT')) {
      const entity = this.entity(id);
      if (!entity) continue;
      fallback ??= id;
      if (entity.attributes[2] === 3) return id;
    }
    return fallback;
  }

  /** The effective storey's live IfcLocalPlacement, including overlay refs. */
  storeyPlacementId(storeyId: number): number | null {
    const storey = this.entity(storeyId);
    if (storey?.type.toUpperCase() !== 'IFCBUILDINGSTOREY') return null;
    const index = storey.names.indexOf('ObjectPlacement');
    const raw = storey.attributes[index >= 0 ? index : 5];
    const placementId = typeof raw === 'number' && Number.isInteger(raw) && raw > 0
      ? raw
      : typeof raw === 'string' && /^#[1-9][0-9]*$/.test(raw)
        ? Number(raw.slice(1))
        : null;
    if (placementId === null) return null;
    return this.entity(placementId)?.type.toUpperCase() === 'IFCLOCALPLACEMENT'
      ? placementId
      : null;
  }

  /** Whether the file's schema declares `type`. {@link entity} also reads a type it does not, with the names of another schema. */
  declares(type: string): boolean {
    return this.names().resolve(type) !== undefined;
  }

  private names(): SchemaEntityNameSnapshot {
    const schema = this.store ? recordSchemaOf(this.store) : undefined;
    return this.schemaNames ??= createSchemaEntityNameSnapshot(getSchemaRegistryForVersion(schema === 'IFC2X3' ? schema : schema === 'IFC4X3' || schema === 'IFC5' ? 'IFC4X3' : 'IFC4'));
  }

  /** For records that will be written again, preserve the distinction between
   * an omitted attribute and literal text before markers are unwrapped. */
  entity(id: number, mode?: 'copy'): EffectiveEntityRecord | null {
    if (this.view?.isDeleted(id)) return null;
    const created = this.view?.readNewEntity?.(id) ?? this.view?.getNewEntity(id);
    // @raw-entity-enumeration-ok point lookup after effective enumeration; source bytes are needed only for this candidate's attributes
    const ref = created ? undefined : this.store?.entityIndex.byId.get(id);
    const source = ref && this.extractor ? this.extractor.extractEntity(ref) : this.store?.sharedFile?.records.get(id);
    const entity = created && mode === 'copy'
      ? { type: created.type, attributes: created.attributes.map(copyPositionalValue) }
      : created ?? source;
    if (!entity) return null;
    const positional = this.view?.getPositionalMutationsForEntity(id) ?? [];
    return resolveEffectiveEntityRecord(entity, {
      retype: this.view?.getEntityTypeMutation(id)?.newType,
      named: this.view?.getAttributeMutationsForEntity(id)
        .map(({ name, value }) => [name, mode === 'copy' && value === '$' ? null : value] as const) ?? [],
      positional: mode === 'copy'
        ? [...positional].map(([index, value]) => [index, copyPositionalValue(value)] as const)
        : positional,
    }, this.store ? recordSchemaOf(this.store) : undefined, this.names());
  }
}
