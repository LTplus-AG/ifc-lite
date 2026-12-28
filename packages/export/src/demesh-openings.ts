/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A simplified mesh contains the source cuts. Check both the void relationship
 * and the opening it names before discarding the records of a baked cut.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { EntityExtractor, IfcDataStore } from '@ifc-lite/parser';
import { effectiveSingleRef } from './effective-index-refs.js';
import { schemaAttributeNames } from './schema-attribute-names.js';

const VOIDS = 'IfcRelVoidsElement';

/**
 * Classify the source `IfcRelVoidsElement` `relId` (`attributes` are its
 * source values) against the products whose geometry was replaced.
 *
 * Returns `undefined` when the relationship must be left alone, otherwise the
 * candidate opening to check (`null` when it names none). A relationship
 * kept because of a pending edit is reported in `warnings`.
 */
export function openingCandidate(
  view: MutablePropertyView | null,
  relId: number,
  attributes: readonly unknown[] | undefined,
  replacedHosts: { has(id: number): boolean },
  schema: string | undefined,
  warnings: string[],
): number | null | undefined {
  const sourceHost = sourceRef(attributes?.[4]);
  const sourceOpening = sourceRef(attributes?.[5]);
  const sourceHostReplaced = sourceHost !== undefined && replacedHosts.has(sourceHost);
  if (!view) return sourceHostReplaced ? sourceOpening ?? null : undefined;

  if (view.isDeleted?.(relId)) {
    // Deleting only the relationship keeps the opening. When both are deleted,
    // the opening's remaining geometry is still the sweep's to collect.
    return sourceHostReplaced && sourceOpening !== undefined && view.isDeleted(sourceOpening)
      ? sourceOpening
      : undefined;
  }
  const retype = view.getEntityTypeMutation?.(relId)?.newType;
  if (retype && retype.toUpperCase() !== VOIDS.toUpperCase()) return undefined;

  const host = effectiveSingleRef(view, relId, VOIDS, 'RelatingBuildingElement', sourceHost, undefined, schema);
  const opening = effectiveSingleRef(view, relId, VOIDS, 'RelatedOpeningElement', sourceOpening, undefined, schema);
  if (host === sourceHost && opening === sourceOpening) return sourceHostReplaced ? sourceOpening ?? null : undefined;

  if (sourceHostReplaced) {
    warnings.push(
      `${VOIDS} #${relId} has a pending edit and was kept; the simplified shape of #${sourceHost} `
      + 'may still contain the cut from before that edit',
    );
  }
  if (host !== undefined && opening !== undefined && replacedHosts.has(host)) {
    warnings.push(
      `${VOIDS} #${relId} has a pending edit and was kept; opening #${opening} still cuts the simplified shape of #${host}`,
    );
  }
  return undefined;
}

function sourceRef(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

interface OpeningSource {
  byId: IfcDataStore['entityIndex']['byId'];
  extractor: EntityExtractor;
  protectedTypes: ReadonlySet<string>;
  schema: string | undefined;
}

const PLACEMENTS = new Set(['IFCLOCALPLACEMENT', 'IFCGRIDPLACEMENT', 'IFCLINEARPLACEMENT']);

/** Only movement below the common frame changes the cut. A placement on a
 * different branch still moves the opening even if it belongs to another host.
 * The source chain describes the baked cut. Editing a link itself is already
 * recorded on its owner, so no walk of newly authored parents is needed. */
function relativePlacementEdited(
  source: OpeningSource, relId: number, opening: number, edited: ReadonlySet<number>,
): boolean {
  function readRef(id: number, slot: number): number | undefined {
    const ref = source.byId.get(id);
    return ref ? sourceRef(source.extractor.extractAttribute(ref, slot)) : undefined;
  }
  function* chain(product: number): Generator<number> {
    const seen = new Set<number>();
    let id = readRef(product, 5); // IfcProduct.ObjectPlacement
    while (id !== undefined && !seen.has(id)) {
      const type = source.byId.get(id)?.type.toUpperCase();
      if (!type || !PLACEMENTS.has(type)) break;
      seen.add(id);
      yield id;
      const slot = schemaAttributeNames(type, source.schema).indexOf('PlacementRelTo');
      if (slot < 0) break;
      id = readRef(id, slot);
    }
  }
  const host = readRef(relId, 4);
  const common = host === undefined ? new Set<number>() : new Set(chain(host));
  for (const id of chain(opening)) {
    if (common.has(id)) break;
    if (edited.has(id)) return true;
  }
  return false;
}

/**
 * Walk edits back to their openings through the sweep's reverse index. A
 * changed profile or placement can affect several openings. Visit each id
 * once, even with cycles or shared geometry. Retaining the relationship keeps
 * the opening and its dependencies live through the ordinary sweep.
 */
export function voidsToStrip(
  candidates: ReadonlyMap<number, number | null>,
  view: MutablePropertyView | null,
  referrers: ReadonlyMap<number, ReadonlySet<number>>,
  warnings: string[],
  source: OpeningSource,
): Set<number> {
  const strip = new Set(candidates.keys());
  if (!view || !strip.size) return strip;

  const affected = new Set<number>();
  const placements = new Set<number>();
  function mark(id: number): void {
    if (!referrers.has(id)) return;
    const type = source.byId.get(id)?.type.toUpperCase();
    if (!type || source.protectedTypes.has(type)) return;
    // Stop at the placement itself. Its children may share the host's motion.
    if (PLACEMENTS.has(type)) placements.add(id);
    else affected.add(id);
  }
  for (const id of view.getEditedEntityIds()) mark(id);
  // Set iteration visits newly added ancestors until no new id is found.
  for (const id of affected) {
    for (const parent of referrers.get(id) ?? []) mark(parent);
  }
  for (const [relId, opening] of candidates) {
    if (opening === null || view.isDeleted(relId) || view.isDeleted(opening)) continue;
    if (!affected.has(opening)) {
      if (!placements.size || !relativePlacementEdited(source, relId, opening, placements)) continue;
    }
    strip.delete(relId);
    warnings.push(
      `Kept ${VOIDS} #${relId} because opening #${opening} has pending edits. `
      + 'The simplified shape may still contain the original cut.',
    );
  }
  return strip;
}
