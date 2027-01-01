/* SPDX-License-Identifier: MPL-2.0 */
import { PropertyValueType, type Property, type PropertySet } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcSchemaVersion } from './schema-converter.js';
import { copySetIdentity, setRecordId } from './step-overlay-property-base.js';
import { isEditedMember, type LiveMember } from './step-pset-live-members.js';
import { overlayMemberName, type SourceMember } from './step-pset-copy-on-write.js';
import { reusedMember } from './step-renamed-members.js';

/** Reason `value` cannot be written as an `IfcPropertyListValue` in `target`, or `null` when valid. */
export function invalidPropertyListReason(value: unknown, target: IfcSchemaVersion): string | null {
  if (!Array.isArray(value)) return null;
  if (value.length === 0) return target === 'IFC2X3' ? 'empty list is not valid in IFC2X3' : null;
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) return `missing member (sparse gap) at index ${i}`;
    const item: unknown = value[i];
    if (item === null || item === undefined) return `empty member (${String(item)}) at index ${i}`;
    if (Array.isArray(item)) return `nested list at index ${i}`;
    if (typeof item !== 'string' && typeof item !== 'number' && typeof item !== 'boolean') return `unsupported ${typeof item} member at index ${i}`;
  }
  return null;
}

/** Leave out invalid list edits with a warning; keep existing values and omit bad additions. */
export function writableListPropertySets(
  view: MutablePropertyView, entityId: number, sets: PropertySet[], sourceOf: () => PropertySet[],
  sourceNames: ReadonlySet<string>, live: ReadonlyMap<string, readonly LiveMember[]>,
  hasRenames: boolean, target: IfcSchemaVersion, report?: (warning: string) => void,
): { sets: PropertySet[]; rejected: Map<string, Set<string>>; untouched: Set<string> } {
  const rejected = new Map<string, Set<string>>(), untouched = new Set<string>();
  const badReason = (setName: string, prop: Property): string | null => {
    const reason = prop.type === PropertyValueType.List ? invalidPropertyListReason(prop.value, target) : null;
    if (reason === null) return null;
    return typeof view.getPropertyMutation !== 'function' || view.getPropertyMutation(entityId, setName, prop.name)?.operation === 'SET' ? reason : null;
  };
  if (!sets.some(s => s.properties.some(p => badReason(s.name, p) !== null))) return { sets, rejected, untouched };
  const byId = new Map<number, PropertySet>(), byName = new Map<string, PropertySet[]>();
  for (const s of sourceOf()) {
    const id = setRecordId(s);
    if (id !== undefined && !byId.has(id)) byId.set(id, s);
    (byName.get(s.name) ?? byName.set(s.name, []).get(s.name)!).push(s);
  }
  const seen = new Map<string, number>(), changed = new Set<string>(), out: PropertySet[] = [];
  for (const set of sets) {
    const index = seen.get(set.name) ?? 0; seen.set(set.name, index + 1);
    const setId = setRecordId(set), masked = view.isPropertySetDeleted?.(entityId, set.name, setId) === true;
    const original = masked ? undefined : (setId !== undefined ? byId.get(setId) : undefined) ?? byName.get(set.renamedFrom ?? set.name)?.[index];
    const before = new Map<string, Property[]>();
    for (const p of original?.properties ?? []) (before.get(p.name) ?? before.set(p.name, []).get(p.name)!).push(p);
    const nextProps: Property[] = [], badNames = new Set<string>();
    let otherEdit = false;
    for (const prop of set.properties) {
      const old = before.get(prop.name)?.shift(), reason = badReason(set.name, prop);
      if (reason === null) { otherEdit ||= view.getPropertyMutation?.(entityId, set.name, prop.name) !== undefined; nextProps.push(prop); continue; }
      badNames.add(prop.name);
      report?.(`Element #${entityId}, set '${set.name}': Property '${prop.name}': ${reason}; edit left out`);
      if (old) nextProps.push(old);
    }
    if (badNames.size === 0) { changed.add(set.name); out.push(set); continue; }
    rejected.set(set.name, badNames);
    const nativeEdited = live.get(set.name)?.some(m => m.removed || isEditedMember(view, m.id)) === true;
    const same = original !== undefined && set.globalId === original.globalId && !otherEdit && !hasRenames && !masked && !nativeEdited && ![...before.values()].some(r => r.length > 0);
    if (!same) changed.add(set.name);
    if (nextProps.length > 0) out.push(copySetIdentity(set, { ...set, properties: nextProps }));
  }
  for (const name of rejected.keys()) if ((!changed.has(name) && sourceNames.has(name)) || (!sourceNames.has(name) && !out.some(s => s.name === name))) untouched.add(name);
  return { sets: out.filter(s => !untouched.has(s.name)), rejected, untouched };
}

/** Reuse original source records for rejected edits when a set is regenerated for sibling edits. */
export function restoreRejectedSourceMembers(
  view: MutablePropertyView, entityId: number, setName: string, members: readonly LiveMember[],
  rejected: ReadonlySet<string> | undefined, into: Map<string, Array<SourceMember | null>>,
): void {
  if (!rejected?.size) return;
  for (const m of members) {
    if (m.removed) continue;
    const name = overlayMemberName(view, entityId, setName, m);
    if (rejected.has(name)) (into.get(name) ?? into.set(name, []).get(name)!).push(m.reusable === false ? null : reusedMember(view, m, name));
  }
}
