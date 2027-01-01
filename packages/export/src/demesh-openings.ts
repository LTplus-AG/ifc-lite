/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A simplified mesh contains the source cuts. Check both the void relationship
 * and the opening it names before discarding the records of a baked cut.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { EntityExtractor, IfcDataStore, IfcSourceBytes } from '@ifc-lite/parser';
import { authoredEntityRefs, effectiveSingleRef } from './effective-index-refs.js';
import type { DemeshApplyReport, DemeshEditorLike } from './demesh-writer.js';
import { collectReferencedEntityIds } from './reference-collector.js';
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

export interface OpeningSource {
  byId: IfcDataStore['entityIndex']['byId'];
  extractor: EntityExtractor;
  protectedTypes: ReadonlySet<string>;
  schema: string | undefined;
  /** What the caller had edited before the writer touched the view: its own changes to openings are not edits. */
  edited: ReadonlySet<number>;
}

/**
 * Everything an `IfcRelVoidsElement` names as its opening, in the file or
 * through a pending edit. The type does not matter: `IfcOpeningStandardCase`
 * and `IfcVoidingFeature` cut too.
 */
export function openingIds(
  byId: IfcDataStore['entityIndex']['byId'], extractor: EntityExtractor, view: MutablePropertyView | null, schema: string | undefined,
): Set<number> {
  const refs: number[] = [];
  // @raw-entity-enumeration-ok the source relationships name the source openings; edited and new ones are added to them
  for (const [id, ref] of byId) {
    if (ref.type.toUpperCase() !== VOIDS.toUpperCase()) continue;
    const opening = sourceRef(extractor.extractAttribute(ref, 5));
    const effective = view ? effectiveSingleRef(view, id, VOIDS, 'RelatedOpeningElement', opening, undefined, schema) : opening;
    for (const found of [opening, effective]) if (found !== undefined) refs.push(found);
  }
  for (const { type, attributes } of view?.getNewEntities() ?? []) {
    if (type.toUpperCase() === VOIDS.toUpperCase()) refs.push(...authoredEntityRefs(attributes[5]));
  }
  return new Set(refs);
}

/** IfcProduct.Representation. */
const REPRESENTATION = 6;

function sourceShape(source: OpeningSource, product: number): number | undefined {
  const ref = source.byId.get(product);
  return ref ? sourceRef(source.extractor.extractAttribute(ref, REPRESENTATION)) : undefined;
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
  for (const id of source.edited) mark(id);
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

/**
 * Whether the caller edited the opening `id` itself or anything its source
 * shape is made of. A simplified shape predates that edit, so it must not
 * replace it. Placements are not part of the shape.
 */
export function openingShapeEdited(
  id: number, bytes: Uint8Array | IfcSourceBytes, source: OpeningSource, openings: ReadonlySet<number>,
): boolean {
  if (!openings.has(id)) return false;
  if (source.edited.has(id)) return true;
  const shape = sourceShape(source, id);
  if (shape === undefined) return false;
  for (const part of collectReferencedEntityIds(new Set([shape]), bytes, source.byId)) {
    const type = source.byId.get(part)?.type.toUpperCase();
    if (type && source.edited.has(part) && !source.protectedTypes.has(type)) return true;
  }
  return false;
}

/**
 * The openings in `strip` that cut nothing else, each with its relationships.
 * Their own shape is released to the sweep: the simplified host replaces it.
 */
export function releaseBakedOpenings(
  candidates: ReadonlyMap<number, number | null>,
  strip: ReadonlySet<number>,
  referrers: ReadonlyMap<number, Set<number>>,
  typeOf: (id: number) => string | undefined,
  source: OpeningSource,
  view: MutablePropertyView | null,
): Map<number, number[]> {
  const baked = new Map<number, number[]>();
  for (const [relId, opening] of candidates) {
    if (opening === null || view?.isDeleted(opening) || !source.byId.has(opening) || !strip.has(relId)) continue;
    const cuts = [...referrers.get(opening) ?? []]
      .filter((id) => typeOf(id)?.toUpperCase() === VOIDS.toUpperCase() && !view?.isDeleted(id));
    if (cuts.some((id) => !strip.has(id))) continue;
    baked.set(opening, [...baked.get(opening) ?? [], relId]);
    const shape = sourceShape(source, opening);
    if (shape !== undefined) referrers.get(shape)?.delete(opening);
  }
  return baked;
}

/**
 * Settle the released openings after the sweep. One that something else still
 * refers to (a window, a property set) stays with its relationship, so the
 * window keeps its wall, but without a shape, so nothing is cut twice. What
 * the writer authored for an opening goes either way, so it is no longer
 * reported as replaced. Returns how many stayed.
 */
export function emptyRemainingOpenings(
  baked: ReadonlyMap<number, readonly number[]>,
  deleted: Set<number>,
  editor: DemeshEditorLike,
  authored: ReadonlyMap<number, readonly number[]>,
  report: DemeshApplyReport,
): number {
  let stayed = 0;
  for (const [opening, relationships] of baked) {
    for (const id of authored.get(opening) ?? []) editor.removeEntity(id);
    if (deleted.has(opening)) continue;
    for (const id of relationships) deleted.delete(id);
    editor.setPositionalAttribute(opening, REPRESENTATION, null);
    stayed++;
  }
  report.replaced = report.replaced.filter((id) => !baked.has(id));
  return stayed;
}
