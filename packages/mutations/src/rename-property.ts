/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Property } from '@ifc-lite/data';
import { isBaseSetMasked } from './deleted-set-records.js';
import {
  createPropertySetOverlay, deletePropertySetOverlay, readPropertiesForEntity,
  readPropertyMutation, readPropertyValue, removePropertyOverlay, writePropertyOverlay, type PropertyOverlayContext,
} from './property-overlay-ops.js';
import { withLaterSets } from './later-sets.js';
import { hasUnidentifiableHiddenSibling, memberId, survivingBaseMember } from './rename-member-visibility.js';
import { hiddenIdsForSet } from './same-name-set-claims.js';
import type { PropertyPath, PropertyMutation } from './types.js';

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
  return { status: 'present', source, property: members[0], base, find } as const;
}

/** Called only on a compound draft. Read the effective row before changing either side. */
export function renamePropertyOverlay(
  given: PropertyOverlayContext, id: number, from: PropertyPath, to: PropertyPath, operation: string,
): void {
  if ((from.propName === undefined) !== (to.propName === undefined)) {
    throw new Error('Supply a property name on both sides or neither');
  }
  const ctx = withLaterSets(given, id); // The whole set moves by its name, also in the overlay of the file.
  const resolved = resolvePropertyPath(ctx, id, from);
  if (resolved.status === 'missing-property-set') throw new Error(`Property set "${from.psetName}" not found on #${id}`);
  if (resolved.status === 'missing-property') throw new Error(`Property "${from.propName}" not found in "${from.psetName}" on #${id}`);
  const { source, property, base, find } = resolved;
  const renamedPath = { from: { ...from }, to: { ...to }, operation };
  const target = find(to.psetName);
  const baseSets = base.filter(set => set.name === source.name && !set.predefined && !isBaseSetMasked(ctx.deletedPsets, ctx.deletedPsetRecords, id, set));
  const sourceHiddenIds = baseSets.length
    ? hiddenIdsForSet(id, source.name, ctx.propertyKeysByEntity, ctx.propertyMutations)
    : undefined;
  const origin = (property: Property): PropertyMutation['renamedFrom'] => {
    const prior = readPropertyMutation(ctx.propertyMutations, id, source.name, property.name);
    if (prior?.renamedFrom) return prior.renamedFrom;
    const propId = memberId(property);
    const member = ((propId !== undefined
      ? baseSets.flatMap(set => set.properties).find(p => memberId(p) === propId)
      : undefined) ?? survivingBaseMember(baseSets, property.name, prior, sourceHiddenIds)) as (Property & { expressId?: number }) | undefined;
    if (!member) return undefined;
    const edited = prior?.operation === 'SET';
    return {
      psetName: source.name, property,
      ...(member.expressId !== undefined && { sourceId: member.expressId }),
      ...(edited && { edited: true, unitChanged: prior.unit !== undefined }),
    };
  };
  const detachedFor = (name: string) => [...ctx.detachedSets.get(id)?.values() ?? []].filter(d => d.kind === 'property' && d.name === name).map(d => d.globalId);
  if (from.propName === undefined || to.propName === undefined) {
    if (target) throw new Error(`Property set "${to.psetName}" already exists on #${id}`);
    const origins = new Map(source.properties.map(p => [p.name, origin(p)]));
    if (origins.size !== source.properties.length) throw new Error(`Duplicate property names in "${source.name}" on #${id}`);
    // Without a reader the file may have a set of this name. An export then asks where the new one came from (#14977).
    const blind = ctx.hasPropertyBase() || ctx.deletedPsets.has(`${id}:${source.name}`) ? undefined : source.name;
    const blindOrigins = new Map<string, { from: readonly [string, string]; detached?: readonly string[] }>();
    for (const p of source.properties) {
      const prior = readPropertyMutation(ctx.propertyMutations, id, source.name, p.name);
      if (prior?.blindFrom) blindOrigins.set(p.name, { from: prior.blindFrom, detached: prior.blindDetached });
    }
    const detachedAtRename = source.blindRename || source.blindCreated ? source.blindDetached : detachedFor(source.name);
    deletePropertySetOverlay(given, id, source.name).renamedPath = renamedPath;
    createPropertySetOverlay(given, id, to.psetName, source.properties, {
      name: source.renamedFrom ?? baseSets[0]?.name ?? blind, origins, maskBase: base.some(set => set.name === to.psetName),
      blind: !ctx.hasPropertyBase() || source.blindRename === true, blindOrigins, detachedAtRename,
    }).renamedPath = renamedPath;
    return;
  }
  if (target?.properties.some(p => p.name === to.propName)) {
    throw new Error(`Property "${to.propName}" already exists in "${target.name}" on #${id}`);
  }
  const sourcePrior = readPropertyMutation(ctx.propertyMutations, id, source.name, property.name);
  if (hasUnidentifiableHiddenSibling(baseSets, property.name, sourcePrior, sourceHiddenIds)) {
    throw new Error(`Cannot rename "${source.name}.${property.name}" on #${id}: surviving base property has no expressId to distinguish it from a previously removed sibling`);
  }
  ctx.refusePredefinedSet(id, source.name, 'delete from', property.name);
  if (readPropertyValue(ctx, id, source.name, property.name) === undefined) {
    throw new Error(`Cannot rename "${source.name}.${property.name}" on #${id}: source property cannot be removed`);
  }
  const rowAt = (set: string, name: string) =>
    structuredClone(readPropertyMutation(ctx.propertyMutations, id, set, name)) ?? null;
  const before = { source: rowAt(source.name, property.name), target: rowAt(to.psetName, to.propName) };
  const original = origin(property);
  // Write first so a one-member in-session set keeps its identity when
  // renaming in place. Replacing a previously deleted set needs a new row.
  const blindFrom = sourcePrior?.blindFrom ?? (!ctx.hasPropertyBase() && !original && !ctx.deletedPsets.has(`${id}:${source.name}`) ? [source.name, property.name] as const : undefined);
  const blindDetached = sourcePrior?.blindFrom ? sourcePrior.blindDetached : (blindFrom ? (source.blindRename || source.blindCreated ? source.blindDetached : detachedFor(source.name)) : undefined);
  const blindProp = !ctx.hasPropertyBase() || sourcePrior?.blindRename === true || blindFrom !== undefined;
  if (!target && ctx.deletedPsets.has(`${id}:${to.psetName}`)) {
    createPropertySetOverlay(ctx, id, to.psetName, [{ ...property, name: to.propName }], {
      origins: new Map([[to.propName, original]]), ...(blindFrom && { blindOrigins: new Map([[to.propName, { from: blindFrom, detached: blindDetached }]]) }),
    }).renamedPath = renamedPath;
  } else {
    const write = writePropertyOverlay(ctx, id, to.psetName, to.propName, property.value, property.type,
      property.unit, false, property.dataType, original, true, blindProp, blindFrom, blindDetached);
    Object.assign(write, { renamedPath, rows: { before: before.target, after: rowAt(to.psetName, to.propName) } });
  }
  const vacated = source.name !== to.psetName && source.properties.length === 1;
  const removal = removePropertyOverlay(
    ctx, id, source.name, property.name, false, vacated ? 'vacated' : 'member',
    source.name === to.psetName ? to.propName : undefined,
  );
  if (!removal) {
    throw new Error(`Cannot rename "${source.name}.${property.name}" on #${id}: failed to record source removal`);
  }
  Object.assign(removal, { renamedPath, rows: { before: before.source, after: rowAt(source.name, property.name) } });
}
