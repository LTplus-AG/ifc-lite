/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Property } from '@ifc-lite/data';
import {
  createPropertySetOverlay, deletePropertySetOverlay, readPropertiesForEntity, readPropertyMutation,
  removePropertyOverlay, writePropertyOverlay, type PropertyOverlayContext,
} from './property-overlay-ops.js';
import { propertyKey, type PropertyPath, type PropertyMutation } from './types.js';

/** Resolve the same effective source for selection and for the atomic edit. */
export function resolvePropertyPath(ctx: PropertyOverlayContext, id: number, path: PropertyPath) {
  // Normal display reads omit empty base sets. They still own their names.
  const base = ctx.getBasePropertiesForEntity(id);
  // An ordinary empty set remains addressable. A vacated one stays absent
  // only while no other members are visible in the current base or overlay.
  const vacated = new Set<string>();
  for (const key of ctx.propertyKeysByEntity.get(id) ?? []) {
    const target = ctx.propertyTargets.get(key);
    if (target && ctx.propertyMutations.get(key)?.renameRemoval === 'vacated') vacated.add(target[0]);
  }
  const sets = readPropertiesForEntity(ctx, id, () => base, true)
    .filter(set => set.properties.length || !vacated.has(set.name));
  const find = (name: string) => {
    const matching = sets.filter(set => set.name === name);
    if (matching.length > 1) throw new Error(`Ambiguous property set "${name}" on #${id}`);
    return matching[0];
  };
  const source = find(path.psetName);
  if (!source) return { status: 'missing-property-set' } as const;
  const members = path.propName === undefined ? [] : source.properties.filter(p => p.name === path.propName);
  if (members.length > 1) throw new Error(`Property "${path.propName}" is ambiguous in "${source.name}" on #${id}`);
  if (path.propName !== undefined && !members.length) return { status: 'missing-property' } as const;
  return { status: 'present', source, property: members[0], base, find, sets } as const;
}

/** Called only on a compound draft. Read the effective row before changing either side. */
export function renamePropertyOverlay(
  ctx: PropertyOverlayContext, id: number, from: PropertyPath, to: PropertyPath, operation: string,
): void {
  if ((from.propName === undefined) !== (to.propName === undefined)) {
    throw new Error('Supply a property name on both sides or neither');
  }
  const resolved = resolvePropertyPath(ctx, id, from);
  if (resolved.status === 'missing-property-set') throw new Error(`Property set "${from.psetName}" not found on #${id}`);
  if (resolved.status === 'missing-property') throw new Error(`Property "${from.propName}" not found in "${from.psetName}" on #${id}`);
  const { source, property, base, find, sets } = resolved;
  // Overlay keys join names with ':', so "A:B"."C" and "A"."B:C" share one key.
  // A destination key held by any other path, the source included, would
  // overwrite or delete that member. Without ':' in a destination name, keys are unique.
  const names = to.propName === undefined ? source.properties.map(p => p.name) : [to.propName];
  if ([to.psetName, ...names].some(name => name.includes(':'))) {
    const destinations = new Map(names.map(name => [propertyKey(id, to.psetName, name), name]));
    // A tombstone still owns its key. Overwriting it would resurrect a deleted base member.
    // Whole-set masks suppress the base independently of member keys.
    // A replacement set in the effective rows still owns its live keys.
    const unmasked = base.filter(set => !ctx.deletedPsets.has(`${id}:${set.name}`));
    for (const set of [...unmasked, ...sets]) {
      for (const member of set.properties) {
        const name = destinations.get(propertyKey(id, set.name, member.name));
        if (name !== undefined && (set.name !== to.psetName || member.name !== name)) {
          throw new Error(`Cannot rename "${from.psetName}" to "${to.psetName}" on #${id}: the paths share a storage key`);
        }
      }
    }
  }
  const renamedPath = { from: { ...from }, to: { ...to }, operation };
  const target = find(to.psetName);
  const baseSet = ctx.deletedPsets.has(`${id}:${source.name}`) ? undefined : base.find(set => set.name === source.name);
  const baseNames = new Set(baseSet?.properties.map(p => p.name));
  const origin = (property: Property): PropertyMutation['renamedFrom'] => {
    const prior = readPropertyMutation(ctx.propertyMutations, ctx.propertyTargets, id, source.name, property.name);
    if (prior?.renamedFrom) return prior.renamedFrom;
    if (!baseNames.has(property.name)) return undefined;
    return prior ? { psetName: source.name, property, edited: true, unitChanged: prior.unit !== undefined }
      : { psetName: source.name, property };
  };
  if (to.propName === undefined) {
    if (target) throw new Error(`Property set "${to.psetName}" already exists on #${id}`);
    const origins = new Map(source.properties.map(p => [p.name, origin(p)]));
    if (origins.size !== source.properties.length) throw new Error(`Duplicate property names in "${source.name}" on #${id}`);
    deletePropertySetOverlay(ctx, id, source.name).renamedPath = renamedPath;
    // A vacated base row would otherwise shadow the replacement's identity.
    if (base.some(set => set.name === to.psetName)) ctx.deletedPsets.add(`${id}:${to.psetName}`);
    createPropertySetOverlay(ctx, id, to.psetName, source.properties, {
      name: source.renamedFrom ?? baseSet?.name, origins,
    }).renamedPath = renamedPath;
    return;
  }
  if (target?.properties.some(p => p.name === to.propName)) {
    throw new Error(`Property "${to.propName}" already exists in "${target.name}" on #${id}`);
  }
  const original = origin(property);
  // Write first so a one-member in-session set keeps its identity when
  // renaming in place. Replacing a previously deleted set needs a new row.
  if (!target && ctx.deletedPsets.has(`${id}:${to.psetName}`)) {
    createPropertySetOverlay(ctx, id, to.psetName, [{ ...property, name: to.propName }], {
      origins: new Map([[to.propName, original]]),
    }).renamedPath = renamedPath;
  } else {
    writePropertyOverlay(ctx, id, to.psetName, to.propName, property.value, property.type,
      property.unit, false, property.dataType, original).renamedPath = renamedPath;
  }
  const vacated = baseSet && source.name !== to.psetName && source.properties.length === 1;
  const removal = removePropertyOverlay(ctx, id, source.name, property.name, false, vacated ? 'vacated' : 'member');
  if (removal) removal.renamedPath = renamedPath;
}
