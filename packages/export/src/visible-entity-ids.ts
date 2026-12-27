/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Visibility classification for a visible-only STEP export: which entities
 * seed the reference closure (`roots`) and which hidden products it must not
 * walk into (`hiddenProductIds`). `./host-feature-visibility.ts` carries that
 * status from a building element to its openings. The closure walk itself is
 * `collectReferencedEntityIds` in `./reference-collector.ts`, which
 * re-exports this module's entry point.
 */

import { IFC_ENTITY_NAMES } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { EffectiveEntityIndex } from './effective-index.js';
import { getProductTypes, isUnconditionalRootType } from './entity-type-sets.js';
import { propagateOpeningVisibility } from './host-feature-visibility.js';
import { warningDetail, type ExportWarningDetail } from './export-warning-details.js';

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
 * Also propagates hidden status from building elements to their openings,
 * projections and surface features, so none of them is left behind.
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
): { roots: Set<number>; hiddenProductIds: Set<number>; excludedHostedFeatureIds: Set<number> } {
  const roots = new Set<number>();
  const hiddenProductIds = new Set<number>();
  // @raw-entity-enumeration-ok Step export supplies its effective index; this fallback serves baked MergeExporter inputs
  const entries: Iterable<[number, { type: string }]> = index ?? dataStore.entityIndex.byId;
  for (const [expressId, entityRef] of entries) {
    const typeUpper = index
      ? index.effectiveType(expressId, entityRef.type)
      : entityRef.type.toUpperCase();

    // Always include infrastructure (units, contexts, owner history), spatial
    // structure (project, site, building, storey, facility), and relationships
    // (relationships reference products, not vice versa, so they must be roots
    // for properties, materials, and type definitions to be reachable).
    if (isUnconditionalRootType(typeUpper)) {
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

  // Propagate visibility between host elements and their hosted features
  // (openings, projections and surface features, `./host-feature-relations.ts`):
  // under isolation, a visible host carries its non-hidden features; when a
  // host is hidden, its hosted features are excluded unless another visible
  // host supports them.
  const excludedHostedFeatureIds = propagateOpeningVisibility(
    dataStore, roots, hiddenProductIds, hiddenIds, isolatedIds, index,
  );

  return { roots, hiddenProductIds, excludedHostedFeatureIds };
}

function stepNameText(value: unknown): string {
  if (value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string') return value.literal;
  if (typeof value !== 'string' || value === '$') return '';
  return value.length >= 2 && value.startsWith("'") && value.endsWith("'")
    ? value.slice(1, -1).replaceAll("''", "'") : value;
}

/**
 * Warnings for selected openings, projections and surface features that a
 * visible-only STEP export left out because their host was not in it (#15096).
 */
export function hostedFeatureExcludedWarnings(
  excludedIds: ReadonlySet<number> | undefined,
  dataStore: IfcDataStore,
  index?: EffectiveEntityIndex,
  mutationView?: MutablePropertyView | null,
): ExportWarningDetail[] {
  if (!excludedIds || excludedIds.size === 0) return [];
  return [...excludedIds].sort((a, b) => a - b).map((id) => {
    const rawType = dataStore.entities?.getTypeName?.(id) ?? '';
    const upper = (index?.typeOf(id) ?? rawType).toUpperCase();
    const type = (Object.hasOwn(IFC_ENTITY_NAMES, upper) ? IFC_ENTITY_NAMES[upper] : null)
      || rawType
      || upper
      || 'IfcProduct';
    let rawName = index?.isOverlayCreated(id)
      ? stepNameText(mutationView?.getNewEntity?.(id)?.attributes[2])
      : (dataStore.entities?.getName?.(id) ?? '');
    for (const edit of mutationView?.getAttributeMutationsForEntity?.(id) ?? []) {
      if (edit.name === 'Name') rawName = stepNameText(edit.value);
    }
    const positionals = mutationView?.getPositionalMutationsForEntity?.(id);
    if (positionals?.has(2)) rawName = stepNameText(positionals.get(2));
    const label = rawName ? ` '${rawName}'` : '';
    return warningDetail('featureWithoutHost', { feature: `${type} #${id}${label}` });
  });
}
