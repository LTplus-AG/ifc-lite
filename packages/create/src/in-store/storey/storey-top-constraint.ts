/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Set what an element's top is attached to, and fit it there now (#9296):
 * the one write behind `bim.store.setTopConstraint` and the inspector's top
 * field, for walls, columns, beams, members and curtain walls.
 *
 * - `storeyAbove`: relative ("home storey + 1"); the top reaches the next
 *   storey above the element's own, or, with none yet, is recorded
 *   `NextStoreyAbove` and keeps its height until one is added;
 * - `storey`: explicit ("Up to level: X"); the top reaches that storey,
 *   which must be above the element's own;
 * - `slab`: the top reaches the slab's underside;
 * - `fixed`: no attachment; the height stays as it is.
 *
 * `topConstraintForNewElement` is the authoring default of `bim.store`'s
 * builders: an element drawn so its top lands on the storey above (within
 * 1 mm) is drawn attached to it, as the Model workspace's "To storey above"
 * draws it. Anything else is fixed unless the caller asks.
 */

import { ROOF_ATTACHMENT } from '../edit/wall-base-solid.js';
import { PropertyValueType } from '@ifc-lite/data';
import type { StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { placementInAncestor, refId } from '../host-geometry-frame.js';
import { storeyFloorWorld } from './storey-floor-frame.js';
import { scaleWallQuantities, snapshotWallQuantities, wallQuantityBaseline, wallGeometry } from './wall-height-quantities.js';
import { getModelLengthUnitScale } from '../edit/length-unit-scale.js';
import { AnchorEntityReader } from '../resolve-anchor.js';
import { effectiveStoreyElevation } from '../room-storey-elevation.js';
import { PLACEHOLDER_Z_EPS, isPlaceholderFallbackStorey, resolveStoreyPlacementHeights } from './storey-placement-order.js';
import { attachedKind, attachedTopWorldOrigin, levelTopFaceAbove, readAttachedTop, writeAttachedTop, MIN_ATTACHED_EXTENT } from './storey-attached.js';
import { clearTopAttachment, homeStoreyOf, readTopAttachment, writeTopAttachment, NEXT_STOREY_ABOVE } from './storey-attachment.js';
import { clearWallRoofClip, clipWallToRoof, roofUndersideWorld } from '../wall-roof-clip.js';
import { slabUndersideWorld } from './storey-attachment-target.js';
import { readStoreyInventory, storeyNeighbour, type StoreyInventory } from './storey-model.js';

export type TopConstraint =
  | { readonly kind: 'storeyAbove' }
  | { readonly kind: 'storey'; readonly storeyId: number }
  | { readonly kind: 'slab'; readonly slabId: number }
  | { readonly kind: 'roof'; readonly roofId: number }
  | { readonly kind: 'fixed' };

/** An element's top lands on a storey when the two agree to this, metres. */
const LANDS = 0.001;
const SLAB_TYPES = new Set(['IFCSLAB', 'IFCSLABSTANDARDCASE', 'IFCSLABELEMENTEDCASE']);

/** World Z of the element's top, metres, or null when its body or placement cannot be read. */
function topWorld(inventory: StoreyInventory, editor: StoreEditor, elementId: number): { from: number; world: number } | null {
  const kind = attachedKind(inventory.reader.entity(elementId)?.type);
  if (!kind) return null;
  const target = { dataStore: inventory.store, view: inventory.view, editor };
  const from = readAttachedTop(target, elementId, kind);
  const origin = attachedTopWorldOrigin(target, elementId, kind);
  return from === null || origin === null || !Number.isFinite(origin) ? null : { from, world: origin + from };
}

/** Set an element's top constraint and fit it, atomically. Throws (writing nothing) with the reason it cannot. */
export function setTopConstraintInStore(store: IfcDataStore, editor: StoreEditor, elementId: number, constraint: TopConstraint): { remesh: number[] } {
  return setTopConstraintInternal(store, editor, elementId, constraint, false);
}

function setTopConstraintInternal(
  store: IfcDataStore, editor: StoreEditor, elementId: number, constraint: TopConstraint, newlyCreated: boolean,
): { remesh: number[] } {
  return editor.runAtomic((draft) => {
    const view = draft.getMutationView();
    const inventory = readStoreyInventory(store, view, { lazyRelationships: true });
    const kind = attachedKind(inventory.reader.entity(elementId)?.type);
    if (!kind) throw new Error(`#${elementId} is not a wall, column, beam, member or curtain wall, so its top cannot be attached`);
    if (constraint.kind === 'fixed') {
      clearTopAttachment(view, elementId);
      return { remesh: [] };
    }
    const homeId = homeStoreyOf(inventory, elementId);
    const home = inventory.storeys.find((storey) => storey.expressId === homeId);
    if (!home) throw new Error(`#${elementId} is on no storey, so its top cannot follow one`);
    const wasClipped = kind === 'wall' && view.getPropertyValue(elementId, ROOF_ATTACHMENT, 'Clipped') === true;
    let reach: number;
    if (constraint.kind === 'slab' || constraint.kind === 'roof') {
      const id = constraint.kind === 'slab' ? constraint.slabId : constraint.roofId;
      if (constraint.kind === 'roof' && kind !== 'wall') throw new Error('Only wall tops can attach to a roof');
      const type = inventory.reader.entity(id)?.type.toUpperCase();
      if (!type || !(constraint.kind === 'roof' ? type === 'IFCROOF' : SLAB_TYPES.has(type))) throw new Error(`#${id} is not a ${constraint.kind}`);
      if (homeStoreyOf(inventory, id) === null) throw new Error(`The slab #${id} is on no storey, so it cannot be followed`);
      const target = { dataStore: store, view, editor: draft };
      const underside = constraint.kind === 'roof' ? roofUndersideWorld(target, id) ?? slabUndersideWorld(target, id) : slabUndersideWorld(target, id);
      if (underside === null) throw new Error(`The slab #${id} is not a flat extrusion, so its underside cannot be read`);
      writeTopAttachment(view, elementId, String(inventory.reader.entity(id)?.attributes[0]), 'explicit');
      reach = underside;
    } else {
      const storey = constraint.kind === 'storeyAbove'
        ? storeyNeighbour(inventory, home.expressId, 1)
        : inventory.storeys.find((candidate) => candidate.expressId === constraint.storeyId);
      if (constraint.kind === 'storey' && (!storey || storey.parentId !== home.parentId
        || !Number.isFinite(home.placementElevation) || !Number.isFinite(storey.placementElevation)
        || storey.placementElevation <= home.placementElevation)) {
        throw new Error(`#${constraint.storeyId} is not a storey above ${home.Name}`);
      }
      if (!storey) {
        writeTopAttachment(view, elementId, NEXT_STOREY_ABOVE, 'relative');
        if (!wasClipped) return { remesh: [] };
        // A pending level still replaces the old roof cut. Keep the current
        // envelope height, then use the same planar/quantity path below.
        const current = topWorld(inventory, draft, elementId);
        if (!current) throw new Error(`#${elementId} has a body this editor cannot resize, so its top cannot be fitted`);
        reach = current.world;
      } else {
        const desiredBinding = constraint.kind === 'storeyAbove' ? 'relative' : 'explicit';
        if (isPlaceholderFallbackStorey(storey)) {
          const sharedZ = storeyFloorWorld(inventory, home);
          const currentTop = topWorld(inventory, draft, elementId);
          if (!currentTop) throw new Error(`#${elementId} has a body this editor cannot resize, so its top cannot be fitted`);
          const origin = currentTop.world - currentTop.from;
          const offPlaceholder = (kind === 'linear' && !newlyCreated) || (kind !== 'linear' && Math.abs(origin - sharedZ) > PLACEHOLDER_Z_EPS);
          if (offPlaceholder) {
            const existing = readTopAttachment(inventory, elementId);
            if (!wasClipped && existing?.kind === 'storey'
              && existing.targetStoreyId === storey.expressId && existing.binding === desiredBinding) {
              return { remesh: [] };
            }
            throw new Error(
              kind === 'linear'
                ? `#${elementId} is on ${home.Name}'s shared placeholder placement, so its height to ${storey.Name} cannot be measured reliably`
                : `#${elementId} sits at ${origin.toFixed(3)} m rather than ${home.Name}'s shared placeholder placement (${sharedZ.toFixed(3)} m), so its height to ${storey.Name} cannot be measured reliably`,
            );
          }
          reach = sharedZ + (storey.elevation - home.elevation);
        } else {
          reach = storeyFloorWorld(inventory, storey);
        }
        writeTopAttachment(view, elementId, storey.GlobalId, desiredBinding);
      }
    }
    const top = topWorld(inventory, draft, elementId);
    if (!top) throw new Error(`#${elementId} has a body this editor cannot resize, so its top cannot be fitted`);
    const to = top.from + reach - top.world;
    if (kind !== 'linear' && to < MIN_ATTACHED_EXTENT) throw new Error(`#${elementId} would end ${to.toFixed(3)} m tall: what it is attached to is not above its base`);
    if (Math.abs(to - top.from) < 1e-9 && constraint.kind !== 'roof' && !wasClipped) return { remesh: [] };
    const target = { dataStore: store, view, editor: draft };
    const roofQuantities = kind === 'wall' && (constraint.kind === 'roof' || wasClipped) ? {
      geometry: wallGeometry(store, view, draft, elementId), quantities: snapshotWallQuantities(store, view, elementId),
    } : null;
    const quantityFrom = roofQuantities ? wallQuantityBaseline(store, view, elementId, top.from, roofQuantities.quantities) : top.from;
    if (wasClipped && constraint.kind !== 'roof') clearWallRoofClip(target, elementId);
    const outcome = writeAttachedTop(target, elementId, kind, top.from, to, roofQuantities ? { deferWallQuantities: true } : undefined);
    if (!outcome.ok) throw new Error(`#${elementId} cannot reach what it is attached to: ${outcome.reason}`);
    if (constraint.kind === 'roof' && roofQuantities) {
      clipWallToRoof(target, elementId, constraint.roofId);
      if (view.getPropertyValue(elementId, ROOF_ATTACHMENT, 'Clipped') === true) {
        view.setProperty(elementId, ROOF_ATTACHMENT, 'PrismQuantityHeight', quantityFrom, PropertyValueType.Real);
      }
    }
    if (roofQuantities) {
      const prism = roofQuantities.geometry ? { ...roofQuantities.geometry, height: quantityFrom } : undefined;
      scaleWallQuantities(store, view, elementId, to / quantityFrom, prism, roofQuantities.quantities);
    }
    return { remesh: constraint.kind === 'roof' || wasClipped ? [...new Set([elementId, ...outcome.remesh])] : outcome.remesh };
  });
}

/**
 * The storey directly above `storeyId` in its building, read from the
 * storeys and their aggregation alone: the authoring default runs once per
 * drawn element, so it must not read the whole model's relationships.
 */
function storeyAboveOf(
  store: IfcDataStore, draft: StoreEditor, storeyId: number,
): { GlobalId: string; floor: number; placeholderOrigin?: number } | null {
  const view = draft.getMutationView();
  const reader = new AnchorEntityReader(store, view);
  const storeys = new Set(reader.ids('IFCBUILDINGSTOREY'));
  const parentOf = new Map<number, number>();
  for (const relId of reader.ids('IFCRELAGGREGATES')) {
    const rel = reader.entity(relId);
    const parent = rel ? refId(rel.attributes[4]) : null;
    const children = Array.isArray(rel?.attributes[5]) ? rel!.attributes[5] as unknown[] : [];
    if (parent === null) continue;
    for (const child of children) { const id = refId(child); if (id !== null && storeys.has(id)) parentOf.set(id, parent); }
  }
  const parent = parentOf.get(storeyId);
  if (parent === undefined) return null;
  const siblingRows = [...storeys]
    .filter((id) => parentOf.get(id) === parent)
    .map((id) => ({ expressId: id, elevation: effectiveStoreyElevation(store, view, id), parentId: parent }));
  const { entries } = resolveStoreyPlacementHeights(store, view, siblingRows, reader);
  const own = entries.find((entry) => entry.expressId === storeyId);
  if (!own) return null;
  let best: (typeof entries)[number] | null = null;
  for (const entry of entries) {
    if (entry.expressId === storeyId) continue;
    if (entry.placementElevation > own.placementElevation
      && (!best || entry.placementElevation < best.placementElevation
        || (entry.placementElevation === best.placementElevation && entry.expressId < best.expressId))) {
      best = entry;
    }
  }
  if (!best) return null;
  const guid = reader.entity(best.expressId)?.attributes[0];
  let floor: number;
  let placeholderOrigin: number | undefined;
  if (best.collapsedPlaceholderZ && own.rawPlacement !== null) {
    floor = own.rawPlacement + (best.elevation - own.elevation);
    placeholderOrigin = own.rawPlacement;
  } else if (best.rawPlacement !== null) {
    floor = best.rawPlacement;
  } else {
    // Match `storeyFloorWorld` for a tilted placement where `storeyPlanFrame` returns null.
    const placement = reader.storeyPlacementId(best.expressId);
    const frame = placement === null ? null : placementInAncestor(reader, placement, null);
    floor = frame ? frame.o[2] * safeScale(store) : best.elevation;
  }
  return typeof guid === 'string' ? { GlobalId: guid, floor, placeholderOrigin } : null;
}

const safeScale = (store: IfcDataStore) => {
  const scale = getModelLengthUnitScale(store);
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
};

/**
 * Record the authoring default on an element just drawn on `storeyId`
 * (inside the caller's transaction): `auto` attaches it relatively when its
 * top lands on the storey above; an explicit constraint is applied as given.
 * Returns the products to re-mesh.
 */
export function applyNewElementTop(
  store: IfcDataStore, draft: StoreEditor, elementId: number, constraint: TopConstraint | 'auto', storeyId: number,
): number[] {
  if (constraint !== 'auto') return constraint.kind === 'fixed' ? [] : setTopConstraintInternal(store, draft, elementId, constraint, true).remesh;
  const kind = attachedKind(draft.getEntityType(elementId));
  const above = kind ? storeyAboveOf(store, draft, storeyId) : null;
  if (!kind || !above) return [];
  const target = { dataStore: store, view: draft.getMutationView(), editor: draft };
  const from = readAttachedTop(target, elementId, kind);
  const origin = from === null ? null : attachedTopWorldOrigin(target, elementId, kind);
  if (origin === null) return [];
  if (above.placeholderOrigin !== undefined && Math.abs(origin - above.placeholderOrigin) > PLACEHOLDER_Z_EPS) return [];
  // A level beam reaches the floor above with its top face, and is lifted whole to stay there.
  if (from !== null && Math.abs(origin + from + levelTopFaceAbove(target, elementId, kind) - above.floor) <= LANDS) {
    writeTopAttachment(draft.getMutationView(), elementId, above.GlobalId, 'relative');
  }
  return [];
}
