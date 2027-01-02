/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ROOF_ATTACHMENT } from '../edit/wall-base-solid.js';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { extractProjectUnits, extractQuantitiesOnDemand, ProjectUnits, quantitySiScale, type IfcDataStore } from '@ifc-lite/parser';
import type { Quantity, QuantitySet, QuantityType } from '@ifc-lite/data';
import { quantityUnitScales } from '../base-quantities-units.js';
import { getModelLengthUnitScale } from '../edit/length-unit-scale.js';
import { readWallMetres } from '../wall-size-edit.js';

export const WALL_QTO = 'Qto_WallBaseQuantities';

/** Snapshot before changing the body: a registered quantity base may derive from live geometry. */
export function snapshotWallQuantities(store: IfcDataStore, view: MutablePropertyView, wallId: number): QuantitySet | null {
  const base = view.hasQuantityBase() ? undefined : (id: number) => extractQuantitiesOnDemand(store, id);
  const qto = view.getQuantitiesForEntity(wallId, base).find(set => set.name === WALL_QTO);
  // An edited member can carry just its unit name in the overlay. Resolve the
  // unchanged saved unit through the parser again, never by guessing its label.
  // A set of the file that was deleted this session says nothing about the one that replaced it (#14883).
  let saved: ReturnType<typeof extractQuantitiesOnDemand> | undefined;
  return qto ? { ...qto, quantities: qto.quantities.map(quantity => {
    if (explicitScale(quantity) !== undefined) return { ...quantity };
    // The set was read from the file here if the view has no reader, so the edit is wanted also where a set created again replaced it (#14735).
    const override = view.getQuantityMutation(wallId, WALL_QTO, quantity.name, { includeReplaced: true });
    if (override?.unitRemoved) return { ...quantity };
    saved ??= savedWallQuantitySets(store, view, wallId);
    const original = saved[0]?.quantities.find(q => q.name === quantity.name);
    return original && (override?.unit === undefined || override.unit === original.explicitUnit)
      ? { ...original, ...quantity, explicitUnitSiScale: original.explicitUnitSiScale,
        explicitUnitUnresolved: original.explicitUnitUnresolved } : { ...quantity };
  }) } : null;
}

/** The file's wall quantity sets the session still has: not one deleted by name, nor one detached by its GlobalId. */
function savedWallQuantitySets(store: IfcDataStore, view: MutablePropertyView, wallId: number): ReturnType<typeof extractQuantitiesOnDemand> {
  const deleted = view.getEffectiveChanges(wallId)
    .filter(change => change.entityId === wallId && change.kind === 'qset-deleted' && change.setName === WALL_QTO);
  return extractQuantitiesOnDemand(store, view.resolveBaseEntityId(wallId)).filter(set => set.name === WALL_QTO
    && !deleted.some(change => change.setGlobalId === undefined || change.setGlobalId === set.globalId));
}

/**
 * Keep an existing Qto_WallBaseQuantities true to a height change by factor
 * `k`. A wall is a prism along its height, so Height and the gross side area
 * and volume scale by `k`; the net values lose the same openings before and
 * after, so they change by exactly the gross change. Unit-free, since every
 * value keeps the unit it was written in. A wall without the set gets none.
 * A view with no quantity base of its own reads the source quantities here,
 * so a set that exists only in the file is kept true too. Without a gross
 * value, the set's Length, Height and Width give the gross prism, else the
 * wall's own `geometry` (metres, read before the resize).
 *
 * Where a unit cannot be read, a gross and a net value in that same unit still
 * keep their difference. A net value in another unit than its gross one, or
 * without one in a wall whose size cannot be read, cannot be worked out then,
 * and is taken out rather than left wrong (#14926).
 */
export function scaleWallQuantities(
  store: IfcDataStore, view: MutablePropertyView, wallId: number, k: number, geometry?: WallGeometry, before?: QuantitySet | null,
): void {
  if (view.getPropertyValue(wallId, ROOF_ATTACHMENT, 'Clipped') === true) return;
  const qto = before === undefined ? snapshotWallQuantities(store, view, wallId) : before;
  if (!qto || !Number.isFinite(k)) return;
  const value = (name: string) => qto.quantities.find((q) => q.name === name);
  const set = (name: string, next: number) => {
    const quantity = value(name);
    if (quantity && Number.isFinite(next)) view.setQuantity(wallId, WALL_QTO, name, next, quantity.type, quantity.unit);
  };
  const height = value('Height');
  if (height) set('Height', height.value * k);
  // Quantities may carry their own unit (a NetSideArea in mm² beside a GrossSideArea in m²):
  // the arithmetic between them runs in SI, each read through its own scale.
  let units: ProjectUnits | null = null;
  const scaleOf = (q: { name: string; type: QuantityType; value: number } | undefined): number | undefined => {
    if (!q) return undefined;
    units ??= extractProjectUnits(store.source, store.entityIndex);
    const scale = quantitySiScale(q, units);
    return Number.isFinite(scale) && scale > 0 ? scale : undefined;
  };
  const si = (q: { name: string; type: QuantityType; value: number } | undefined): number | undefined => {
    const scale = scaleOf(q);
    return q && scale !== undefined ? q.value * scale : undefined;
  };
  // Without the gross value, the set's own Length × Height (× Width) is the gross prism it stands for.
  const length = si(value('Length')), width = si(value('Width')), h = si(height);
  // A body in a unit that cannot be read is not in metres.
  const metres = geometry && quantityUnitScales(store).lengthKnown ? geometry : undefined;
  // The set's own dimensions first (they are what its other values were measured with), then the wall's geometry.
  const grossFromSet = {
    GrossSideArea: length !== undefined && h !== undefined ? length * h
      : metres ? metres.length * metres.height : undefined,
    GrossVolume: length !== undefined && width !== undefined && h !== undefined ? length * width * h
      : metres ? metres.length * metres.thickness * metres.height : undefined,
  };
  const unread = (names: readonly string[]): boolean => names.some((name) => value(name) !== undefined && scaleOf(value(name)) === undefined);
  for (const [gross, net, size] of [['GrossSideArea', 'NetSideArea', ['Length', 'Height']], ['GrossVolume', 'NetVolume', ['Length', 'Width', 'Height']]] as const) {
    const g = value(gross), n = value(net);
    if (g) set(gross, g.value * k);
    if (!n) continue;
    // Openings are the same before and after, so the net value changes by exactly the gross change.
    const beforeSi = si(g) ?? grossFromSet[gross];
    const netScale = scaleOf(n);
    if (beforeSi !== undefined && netScale !== undefined) set(net, n.value + beforeSi * (k - 1) / netScale);
    // Two values in the project's unit are in one unit, whichever it is.
    else if (g && !hasOwnUnit(g) && !hasOwnUnit(n)) set(net, n.value + g.value * (k - 1));
    // Without a gross value the size of the wall gives it, unless the unit of that size cannot be read.
    else if (netScale === undefined || (g ? scaleOf(g) === undefined : !quantityUnitScales(store).lengthKnown || unread(size))) {
      // A view without the file's quantities cannot take one out. The callers' edit is atomic, so nothing is written then.
      if (!view.deleteQuantity(wallId, WALL_QTO, net)) {
        throw new Error(`${net} of wall #${wallId} cannot follow its new height, because a unit it needs cannot be read`);
      }
      console.warn(`[quantities] ${net} of wall #${wallId} is taken out: its height changed, and a unit it needs cannot be read`);
    } else set(net, n.value * k);
  }
}

/** A wall's prism in metres (SI), for quantity upkeep. */
export interface WallGeometry { readonly length: number; readonly thickness: number; readonly height: number }

/** The wall's length, thickness and height before a resize, or undefined when it cannot be read. */
export function wallGeometry(store: IfcDataStore, view: MutablePropertyView, editor: StoreEditor, wallId: number): WallGeometry | undefined {
  const wall = readWallMetres({ dataStore: store, view, editor }, wallId);
  if (!wall) return undefined;
  const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1], wall.end[2] - wall.start[2]);
  return [length, wall.thickness, wall.height].every((v) => Number.isFinite(v) && v > 0)
    ? { length, thickness: wall.thickness, height: wall.height } : undefined;
}

/** The prism quantities precede a roof cut, whose editable envelope has another height. */
export function wallQuantityBaseline(store: IfcDataStore, view: MutablePropertyView, wallId: number, from: number, before: QuantitySet | null): number {
  if (view.getPropertyValue(wallId, ROOF_ATTACHMENT, 'Clipped') !== true) return from;
  const recorded = view.getPropertyValue(wallId, ROOF_ATTACHMENT, 'PrismQuantityHeight');
  if (typeof recorded === 'number' && Number.isFinite(recorded) && recorded > 0) return recorded;
  // Saved cuts from before this record was added may still provide their
  // pre-cut Height, with its own declared unit.
  const height = before?.quantities.find(q => q.name === 'Height');
  if (!height) return from;
  // In the project's unit it is a length like those of the body, whose unit cancels out even where it cannot be read.
  const scale = hasOwnUnit(height) ? quantitySiScale(height, ProjectUnits.empty()) : getModelLengthUnitScale(store);
  if (Number.isNaN(scale)) throw new Error(`The unit of the Height quantity of wall #${wallId} cannot be read, so its quantities cannot follow its new height`);
  const baseline = height.value * scale;
  return Number.isFinite(baseline) && baseline > 0 ? baseline : from;
}

function explicitScale(quantity: Quantity): number | undefined {
  return 'explicitUnitSiScale' in quantity && typeof quantity.explicitUnitSiScale === 'number'
    ? quantity.explicitUnitSiScale : undefined;
}

const hasOwnUnit = (quantity: Quantity): boolean =>
  explicitScale(quantity) !== undefined || quantity.explicitUnitUnresolved === true;
