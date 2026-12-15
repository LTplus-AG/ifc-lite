/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Visibility classification for a visible-only STEP export: which entities
 * seed the reference closure (`roots`) and which hidden products it must not
 * walk into (`hiddenProductIds`), with hidden status carried from a building
 * element to its openings. The closure walk itself is
 * `collectReferencedEntityIds` in `./reference-collector.ts`, which
 * re-exports this module's entry point.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { EffectiveEntityIndex } from './effective-index.js';
import { INFRASTRUCTURE_TYPES, getProductTypes } from './entity-type-sets.js';
import { extractRefsFromBytes } from './reference-byte-scan.js';
import { stepArgumentListOpenInBytes } from './step-record-frame.js';

/**
 * Spatial structure entity types — always included as roots.
 * Covers IFC4 and IFC4X3 (bridges, roads, railways, marine facilities).
 * Derived from all subtypes of IfcSpatialElement in the IFC schema,
 * excluding IfcSpace (which users can toggle visibility on).
 */
const SPATIAL_STRUCTURE_TYPES = new Set([
  'IFCPROJECT',
  // IFC4 spatial structure
  'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY',
  // IFC4X3 spatial structure (subtypes of IfcFacility / IfcSpatialElement)
  'IFCBRIDGE', 'IFCBRIDGEPART',
  'IFCFACILITY', 'IFCFACILITYPART', 'IFCFACILITYPARTCOMMON',
  'IFCMARINEFACILITY', 'IFCMARINEPART',
  'IFCRAILWAY', 'IFCRAILWAYPART',
  'IFCROAD', 'IFCROADPART',
  // Abstract spatial types (rarely instantiated but handle gracefully)
  'IFCSPATIALELEMENT', 'IFCSPATIALSTRUCTUREELEMENT', 'IFCSPATIALZONE',
  'IFCEXTERNALSPATIALELEMENT', 'IFCEXTERNALSPATIALSTRUCTUREELEMENT',
]);

// ---------------------------------------------------------------------------
// Visibility classification
// ---------------------------------------------------------------------------

/**
 * Compute the root entity set and hidden product IDs for a visible-only export.
 *
 * Returns:
 * - `roots`: Entity IDs that form the seed set for the reference closure.
 *   Includes infrastructure, spatial structure, relationship entities, and
 *   visible product entities.
 * - `hiddenProductIds`: Product entity IDs that are hidden/not isolated.
 *   These should be passed as `excludeIds` to `collectReferencedEntityIds`
 *   to prevent the closure from walking into hidden products' geometry.
 *
 * Also propagates hidden status from building elements to their openings
 * via IfcRelVoidsElement, so orphaned openings are excluded.
 *
 * Pass `index` (an `EffectiveEntityIndex`) to classify the model the session
 * will actually save: overlay-created entities become roots by the same type
 * rules as parsed ones, tombstoned entities are gone, and a retyped entity is
 * classified by its NEW class. Without it, classification runs over the source
 * buffer alone and a created wall can never be a root — it is not in the index,
 * and nothing in the source references it, so `visibleOnly` dropped it from the
 * file with no error and no warning (#2012).
 */
export function getVisibleEntityIds(
  dataStore: IfcDataStore,
  hiddenIds: Set<number>,
  isolatedIds: Set<number> | null,
  index?: EffectiveEntityIndex,
): { roots: Set<number>; hiddenProductIds: Set<number> } {
  const roots = new Set<number>();
  const hiddenProductIds = new Set<number>();
  // @raw-entity-enumeration-ok Step export supplies its effective index; this fallback serves baked MergeExporter inputs
  const entries: Iterable<[number, { type: string }]> = index ?? dataStore.entityIndex.byId;
  for (const [expressId, entityRef] of entries) {
    const typeUpper = index
      ? index.effectiveType(expressId, entityRef.type)
      : entityRef.type.toUpperCase();

    // Always include infrastructure entities (units, contexts, owner history)
    if (INFRASTRUCTURE_TYPES.has(typeUpper)) {
      roots.add(expressId);
      continue;
    }

    // Always include spatial structure (project, site, building, storey, facility)
    if (SPATIAL_STRUCTURE_TYPES.has(typeUpper)) {
      roots.add(expressId);
      continue;
    }

    // Always include relationship entities as roots.
    // Relationships reference products (not vice versa), so they must be roots
    // for properties, materials, and type definitions to be reachable.
    if (typeUpper.startsWith('IFCREL')) {
      roots.add(expressId);
      continue;
    }

    // For product/element entities: check visibility
    if (getProductTypes().has(typeUpper)) {
      const isHidden = hiddenIds.has(expressId);
      const isNotIsolated = isolatedIds !== null && !isolatedIds.has(expressId);

      if (isHidden || isNotIsolated) {
        hiddenProductIds.add(expressId);
      } else {
        roots.add(expressId);
      }
      continue;
    }

    // Fallback: if the entity ID is explicitly hidden by the viewer, block it
    // even if its type isn't in PRODUCT_TYPES (catches future schema additions)
    if (hiddenIds.has(expressId)) {
      hiddenProductIds.add(expressId);
      continue;
    }

    // Fallback: if isolation is active and this entity IS isolated, it must be
    // a product the user wants to see — make it a root
    if (isolatedIds !== null && isolatedIds.has(expressId)) {
      roots.add(expressId);
      continue;
    }

    // All other entity types (geometry, properties, materials, type objects, etc.)
    // are NOT roots. They will only be included if transitively referenced by
    // a root entity during the closure walk. This ensures hidden products'
    // exclusively-referenced geometry is excluded.
  }

  // Propagate hidden status to openings whose parent element is hidden.
  // IfcRelVoidsElement(_, _, _, _, #RelatingElement, #RelatedOpening) — if
  // the relating element is hidden, the opening must be excluded too.
  propagateOpeningExclusions(dataStore, roots, hiddenProductIds, index);

  return { roots, hiddenProductIds };
}

/**
 * Propagate hidden status from building elements to their openings.
 *
 * Uses byte-level scanning on IfcRelVoidsElement entities (via byType index)
 * to extract the last two #ID refs (RelatingBuildingElement, RelatedOpening).
 *
 * An overlay-created relation cannot use that last-two-of-the-bytes trick
 * (there are no bytes), nor can it safely use the last two of `refsOf` --
 * `refsOf` is a UNION of the creation payload and every queued mutation ref
 * (see its own doc), so once the relation is edited after creation a
 * mutation ref lands after BOTH creation-payload refs, and "last two" no
 * longer lines up with (RelatingBuildingElement, RelatedOpeningElement)
 * (#2347). For those, resolve each end BY ATTRIBUTE NAME via
 * `effectiveAttributeRef`, which reads the current override for that named
 * slot instead of a positional guess out of the union.
 */
function propagateOpeningExclusions(
  dataStore: IfcDataStore,
  roots: Set<number>,
  hiddenProductIds: Set<number>,
  index?: EffectiveEntityIndex,
): void {
  const source = dataStore.source;
  // Deliberately NOT an early return on an empty source. The overlay-authored
  // branch below reads no bytes at all -- it serves refs straight from the
  // creation payload -- so bailing here would drop opening-exclusion
  // propagation for relations that exist only in an overlay. The guard this
  // replaced (`if (!source) return`) never fired in practice, because even a
  // zero-length Uint8Array is truthy; keeping the byte check scoped to the byte
  // scan is what preserves that behaviour. See #2339.
  // @raw-entity-enumeration-ok Step export supplies effective relationship buckets; MergeExporter reparses edits before this fallback
  const relVoidsIds = (index?.byType ?? dataStore.entityIndex.byType).get('IFCRELVOIDSELEMENT') ?? [];
  if (relVoidsIds.length === 0) return;
  const refs: number[] = [];

  for (const relId of relVoidsIds) {
    // @raw-entity-enumeration-ok selected ids come from the effective bucket or a baked merge input above
    const entityRef = index ? index.get(relId) : dataStore.entityIndex.byId.get(relId);
    if (!entityRef) continue;

    let relatingElementId: number | undefined;
    let relatedOpeningId: number | undefined;

    const authored = index?.refsOf(relId);
    if (authored && index && typeof index.effectiveAttributeRef === 'function') {
      relatingElementId = index.effectiveAttributeRef(relId, 'RelatingBuildingElement');
      relatedOpeningId = index.effectiveAttributeRef(relId, 'RelatedOpeningElement');
    } else if (authored) {
      // Fallback for an index that only answers `refsOf` (e.g. a
      // create-only test double). Exact as long as the relation was never
      // edited after creation -- the same last-two rule the byte scan uses.
      refs.length = 0;
      refs.push(...authored);
      if (refs.length >= 2) {
        relatingElementId = refs[refs.length - 2];
        relatedOpeningId = refs[refs.length - 1];
      }
    } else {
      // Only the byte scan needs bytes.
      if (source.byteLength === 0) continue;
      // Hand the byte scan an already-narrowed record, as the closure walk
      // does. `slice` is a `subarray` on a contiguous source, so this is the
      // same zero-copy read, and the scan below indexes the span from 0.
      const span = source.slice(entityRef.byteOffset, entityRef.byteOffset + entityRef.byteLength);
      // Skip the leading #ID=TYPE( (a head comment may hold a `(`, #13707).
      const parenPos = stepArgumentListOpenInBytes(span);
      if (parenPos === -1) continue;
      refs.length = 0;
      extractRefsFromBytes(span, parenPos, span.length - parenPos, refs);
      if (refs.length >= 2) {
        relatingElementId = refs[refs.length - 2];
        relatedOpeningId = refs[refs.length - 1];
      }
    }

    if (relatingElementId === undefined || relatedOpeningId === undefined) continue;

    if (hiddenProductIds.has(relatingElementId)) {
      hiddenProductIds.add(relatedOpeningId);
      roots.delete(relId);
      roots.delete(relatedOpeningId);
    }
  }
}
