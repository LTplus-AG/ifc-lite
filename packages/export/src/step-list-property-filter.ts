/* SPDX-License-Identifier: MPL-2.0 */
import { PropertyValueType, type Property, type PropertySet } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcSchemaVersion } from './schema-converter.js';
import { copySetIdentity, setRecordId } from './step-overlay-property-base.js';
import { isEditedMember, type LiveMember } from './step-pset-live-members.js';
import { overlayMemberName, type SourceMember } from './step-pset-copy-on-write.js';
import { reusedMember } from './step-renamed-members.js';
import { warningDetail, type ExportWarningDetail } from './export-warning-details.js';

/** Reason `value` cannot be written as an `IfcPropertyListValue` in `target`, or `null` when valid. */
export function invalidPropertyListReason(value: unknown, target: IfcSchemaVersion): string | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return `non-list ${typeof value} value is not a valid list`;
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

/** Whether the file's own record is a list without members. Read from the record: a list of one empty text also displays as no value. */
function sourceListIsEmpty(live: ReadonlyMap<string, readonly LiveMember[]>, setName: string, propName: string): boolean {
  const members = (live.get(setName) ?? []).filter(m => !m.removed && m.name === propName);
  return members.length > 0 && members.every(({ record }) => {
    const list = record.attributes[2];
    return record.type.toUpperCase() === 'IFCPROPERTYLISTVALUE' && (list === null || list === undefined || (Array.isArray(list) && list.length === 0));
  });
}

/** Leave out invalid list edits in the plain case (unique set name, unrenamed); warn and keep existing output otherwise. */
export function writableListPropertySets(
  view: MutablePropertyView, entityId: number, sets: ReadonlyArray<PropertySet & { readonly renamedFrom?: string }>, sourceOf: () => PropertySet[],
  sourceOfferCounts: ReadonlyMap<string, number>, live: ReadonlyMap<string, readonly LiveMember[]>,
  hasRenames: boolean, target: IfcSchemaVersion, report?: (warning: ExportWarningDetail) => void,
): { sets: PropertySet[]; rejected: Map<string, Set<string>>; untouched: Set<string> } {
  const rejected = new Map<string, Set<string>>(), untouched = new Set<string>();
  const badEdit = (setName: string, prop: Property) => {
    const reason = prop.type === PropertyValueType.List ? invalidPropertyListReason(prop.value, target) : null;
    if (reason === null) return null;
    const mut = typeof view.getPropertyMutation === 'function' ? view.getPropertyMutation(entityId, setName, prop.name) : undefined;
    if (typeof view.getPropertyMutation === 'function' && mut?.operation !== 'SET') return null;
    return { reason, renamed: mut?.renamedFrom !== undefined };
  };
  if (!sets.some(s => s.properties.some(p => badEdit(s.name, p) !== null))) return { sets: [...sets], rejected, untouched };
  const setCounts = new Map<string, number>(), byName = new Map<string, PropertySet[]>();
  for (const s of sets) setCounts.set(s.name, (setCounts.get(s.name) ?? 0) + 1);
  for (const s of sourceOf()) (byName.get(s.name) ?? byName.set(s.name, []).get(s.name)!).push(s);
  const changed = new Set<string>(), keptNames = new Set<string>(), out: PropertySet[] = [];
  for (const set of sets) {
    const multiSet = (setCounts.get(set.name) ?? 0) > 1 || (sourceOfferCounts.get(set.name) ?? 0) > 1 || (byName.get(set.name)?.length ?? 0) > 1;
    const setId = setRecordId(set), masked = view.isPropertySetDeleted?.(entityId, set.name, setId) === true;
    const original = !masked && !multiSet ? byName.get(set.name)?.[0] : undefined;
    const before = new Map<string, Property[]>();
    for (const p of original?.properties ?? []) (before.get(p.name) ?? before.set(p.name, []).get(p.name)!).push(p);
    const nextProps: Property[] = [], badNames = new Set<string>();
    let otherEdit = false;
    for (const prop of set.properties) {
      const old = before.get(prop.name)?.shift(), bad = badEdit(set.name, prop);
      if (bad === null) {
        otherEdit ||= typeof view.getPropertyMutation === 'function' && view.getPropertyMutation(entityId, set.name, prop.name) !== undefined;
        nextProps.push(prop);
        continue;
      }
      const rare = multiSet ? `the element has multiple sets named '${set.name}'`
        : bad.renamed || set.renamedFrom !== undefined ? 'the property or set was renamed or moved'
        : old && target === 'IFC2X3' && sourceListIsEmpty(live, set.name, prop.name) ? 'the list in the file is empty, which IFC2X3 does not allow' : null;
      if (rare !== null) {
        report?.(warningDetail('propertyListFallback', { id: entityId, set: set.name, name: prop.name, reason: bad.reason, cause: rare }));
        otherEdit = true;
        nextProps.push(prop);
        continue;
      }
      badNames.add(prop.name);
      report?.(warningDetail('propertyListEditLeftOut', { id: entityId, set: set.name, name: prop.name, reason: bad.reason }));
      if (old) nextProps.push(old);
    }
    if (badNames.size === 0) { changed.add(set.name); keptNames.add(set.name); out.push(set); continue; }
    rejected.set(set.name, badNames);
    const nativeEdited = live.get(set.name)?.some(m => m.removed || isEditedMember(view, m.id)) === true;
    const same = original !== undefined && set.globalId === original.globalId && !otherEdit && !hasRenames && !masked && !nativeEdited && ![...before.values()].some(r => r.length > 0);
    if (!same) changed.add(set.name);
    if (nextProps.length > 0) { keptNames.add(set.name); out.push(copySetIdentity(set, { ...set, properties: nextProps })); }
  }
  for (const name of rejected.keys()) {
    const inSource = sourceOfferCounts.has(name);
    if ((!changed.has(name) && inSource) || (!inSource && !keptNames.has(name))) untouched.add(name);
  }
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
