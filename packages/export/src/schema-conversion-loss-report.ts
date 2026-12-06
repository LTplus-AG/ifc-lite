/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Preview schema conversion without writing the export. Classify each source
 * type once, then look up the kept IDs for types with potential losses (#4206).
 */

import { isStructuralStiffnessConversion, isStructuralAssignmentConversion } from './schema-converter-structural.js';
import { NO_ROUND_TRIP, structuralRoundTrip } from './schema-converter-structural-diagnostics.js';
import { varyingTarget } from './schema-converter-structural-varying.js';
import { varyingLossEntries } from './schema-conversion-loss-varying.js';
import { DocumentLinks } from './schema-converter-document-links.js';
import { GEOREF_PSET_SOURCE_TYPES, GeorefPsets } from './schema-converter-georef-psets.js';
import { SourceRecords } from './schema-converter-structural-source.js';
import { describeEntry } from './schema-conversion-loss-description.js';
import { IFC5_MATERIAL_LAYOUT_MISSING, materialPropertiesNotWritten, omitsIfc5MaterialProperties } from './schema-converter-material-referent.js';
import { spaceBoundariesNotWritten, spaceBoundaryLoss } from './schema-converter-space-boundary.js';
import { EMPTY_SOURCE_BYTES, type IfcDataStore } from '@ifc-lite/parser';
import {
  convertEntityType,
  attrNameTable,
  shouldSkipEntity,
  type IfcSchemaVersion,
} from './schema-converter.js';
import { BY_NAME_ATTR_REMAP_TYPES } from './schema-converter-attr-remap.js';
import { isStrictAttrPrefix, replacedSlot } from './schema-converter-renames.js';
import { previewTypedPropertyNames } from './schema-converter-typed-properties.js';
import { getCompleteEntityIndex } from './entity-iteration.js';
import { attrMapFor, attrsDroppedByMap, dropsSetMembers } from './schema-converter-attr-maps.js';
import { droppedUpgradeSlotNames, needsUpgradeSlotMap } from './schema-converter-ifc4x3-upgrade.js';
import { previewUpgradeDependents } from './schema-converter-unrooted-upgrade.js';
import { holdsValue } from './step-comment-skip.js';
import { ORPHAN_DATE, orphanDateRecords } from './schema-calendar-dates.js';
import { isRootedEntityType, missingTypeRoute } from './schema-untranslatable.js';
import { previewIndexedCurves } from './schema-converter-indexed-curves.js';

/** How one entity TYPE's data survives a schema conversion. */
export type EntityConversionKind =
  /** Same type name, nothing lost: the attribute list is unchanged, padded,
   *  or reconciled by an attribute map (#10763). */
  | 'identity'
  /** Different type name, every source attribute has a same-named or
   *  explicitly mapped semantic home in the target. */
  | 'renamed'
  /** Reconciled with SOME loss. Usually at least one source attribute has no
   *  home in the target schema's shape for this type (see
   *  `droppedAttributes`) — but a same-named type whose attribute lists are
   *  reordered rather than appended/removed, with no attribute map
   *  (`schema-converter-attr-maps.ts`, #10763), is also `lossy` with an EMPTY
   *  `droppedAttributes`: every name still exists in the target, but
   *  `convertRecord` leaves the positional values untouched under the new
   *  shape, so they land in the wrong slots rather than disappearing. */
  | 'lossy'
  /** No representation at all in the target schema. The type IS an IfcRoot
   *  subtype, so every instance becomes a generic IFCPROXY: its own semantic
   *  type is lost, and its GlobalId and Name can carry forward. */
  | 'proxied'
  /** No representation at all, and NOT an IfcRoot subtype (a resource type or
   *  representation item referenced positionally by other entities). Cannot
   *  become a proxy (an IfcProduct is not a valid substitute) and cannot be
   *  dropped (referencing entities would dangle) — converting a record of
   *  this type throws. */
  | 'blocked';

export interface EntityConversionInfo {
  targetType: string;
  kind: EntityConversionKind;
  /** Source attributes the conversion discards. A generic proxy keeps GlobalId
   *  and Name. An alignment proxy keeps OwnerHistory through Representation.
   *  A blocked conversion cannot write any attribute. */
  droppedAttributes: readonly string[];
}

/**
 * Classify what converting entities of `entityType` from `fromSchema` to
 * `toSchema` will do, mirroring `schema-converter.ts`'s `convertRecord`
 * decision tree exactly (same helpers, same order) without needing a STEP
 * line to run it on.
 */
export function classifyEntityTypeConversion(
  entityType: string,
  fromSchema: IfcSchemaVersion,
  toSchema: IfcSchemaVersion,
): EntityConversionInfo {
  const upper = entityType.toUpperCase();
  if (fromSchema === toSchema) return { targetType: upper, kind: 'identity', droppedAttributes: [] };
  const newType = convertEntityType(upper, fromSchema, toSchema);
  if (omitsIfc5MaterialProperties(upper, fromSchema, toSchema)) return { targetType: newType, kind: 'lossy', droppedAttributes: [] };
  const srcAttrs = attrNameTable(fromSchema)?.get(upper);
  // #9668: stiffness fields survive by semantic position and unit, despite
  // renamed Linear/Translational attributes and SELECT wrappers.
  if (isStructuralStiffnessConversion(upper, fromSchema, toSchema))
    // IFC2X3 cannot retain the stiffness SELECT member: boolean false and a zero
    // measure both become 0, preserving stiffness but losing that distinction.
    return { targetType: upper, kind: toSchema === 'IFC2X3' ? 'lossy' : 'renamed', droppedAttributes: [] };
  // #9668: the two linked objects survive in IFC4's analytical assignment,
  // under differently named roles, but their original relationship kind is lost.
  if (isStructuralAssignmentConversion(upper, fromSchema, toSchema))
    return { targetType: newType, kind: 'lossy', droppedAttributes: [] };
  if (shouldSkipEntity(newType, toSchema)) {
    // `productProxy` keeps attributes 1 to 6 (IfcProduct's, OwnerHistory
    // through Representation, #7683) and mints the GlobalId, so what is lost
    // is the source GlobalId and everything past the seventh attribute.
    // `srcAttrs` is undefined only for a source schema with no generated
    // table (IFC5); there is nothing to name in that case.
    return {
      targetType: 'IFCPROXY',
      kind: 'proxied',
      droppedAttributes: (srcAttrs ?? []).filter((_, i) => i === 0 || i >= 7),
    };
  }

  const targetTable = attrNameTable(toSchema);
  const tgtAttrs = targetTable?.get(newType);

  // `convertRecord`'s own route for a type the target lacks (#10902).
  const route = missingTypeRoute(upper, fromSchema, toSchema, srcAttrs !== undefined, !targetTable || tgtAttrs !== undefined);
  if (route === 'unrepresented') {
    const dropped = srcAttrs ?? [];
    return isRootedEntityType(upper)
      ? { targetType: 'IFCPROXY', kind: 'proxied', droppedAttributes: dropped.filter((name) => name !== 'GlobalId' && name !== 'Name') }
      : { targetType: newType, kind: 'blocked', droppedAttributes: dropped };
  }
  // A type the target does not declare loses all of its attributes (D59, #10970, #10971).
  if ((route === 'verbatim' || route === 'omitted') && srcAttrs) return { targetType: newType, kind: 'lossy', droppedAttributes: srcAttrs };

  if (!srcAttrs || !tgtAttrs) {
    // Unknown to one of the tables (IFC5 has none) — the per-line converter
    // passes such lines through unexamined; nothing to report either way.
    return { targetType: newType, kind: upper === newType ? 'identity' : 'renamed', droppedAttributes: [] };
  }

  if (upper !== newType && needsUpgradeSlotMap(upper, fromSchema, toSchema)) {
    return { targetType: newType, kind: 'lossy', droppedAttributes: droppedUpgradeSlotNames(upper, srcAttrs, tgtAttrs) };
  }

  if (srcAttrs.length === tgtAttrs.length && srcAttrs.every((name, i) => name === tgtAttrs[i])) {
    // Neither list is a STRICT prefix of the other when they are equal
    // (`isStrictAttrPrefix` requires shorter.length < longer.length) — the
    // same case `convertRecord` leaves untouched because `finalAttrs` never
    // gets reassigned there. Matches, not a rename or a loss.
    return { targetType: newType, kind: upper === newType ? 'identity' : 'renamed', droppedAttributes: [] };
  }

  const mapped = attrMapFor(upper, newType, fromSchema, toSchema);
  if (mapped) {
    // #10763: what the reviewed map carries survives; every other source attribute is dropped.
    const dropped = attrsDroppedByMap(mapped.map, mapped.up, srcAttrs, tgtAttrs);
    return { targetType: newType, kind: dropped.length > 0 ? 'lossy' : upper === newType ? 'identity' : 'renamed', droppedAttributes: dropped };
  }
  // #10758: the converter writes `$` where a schema replaced an attribute in place.
  const replaced = replacedSlot(upper, srcAttrs, tgtAttrs);
  const replacedName = replaced === undefined ? [] : [srcAttrs[replaced]];
  // A pad drops nothing past the source's own length, so one branch serves both.
  if (isStrictAttrPrefix(tgtAttrs, srcAttrs, upper) || isStrictAttrPrefix(srcAttrs, tgtAttrs, upper)) {
    const dropped = [...replacedName, ...srcAttrs.slice(tgtAttrs.length)];
    return {
      targetType: newType,
      kind: dropped.length > 0 ? 'lossy' : upper === newType ? 'identity' : 'renamed',
      droppedAttributes: dropped,
    };
  }
  if (upper !== newType && BY_NAME_ATTR_REMAP_TYPES.has(upper)) {
    const dropped = srcAttrs.filter((name) => !tgtAttrs.includes(name));
    return { targetType: newType, kind: dropped.length > 0 ? 'lossy' : 'renamed', droppedAttributes: dropped };
  }
  // Neither prefix-related nor in the by-name allowlist: `convertRecord`
  // leaves the attribute list untouched under the new type name — a record
  // whose slots no longer match its own declared type's shape at all.
  return {
    targetType: newType,
    kind: 'lossy',
    droppedAttributes: srcAttrs.filter((name) => !tgtAttrs.includes(name)),
  };
}

/** One distinct type's outcome, with the express ids of every instance the
 *  store holds — the caller supplies these for the report to name. */
export interface ConversionLossEntry extends EntityConversionInfo {
  sourceType: string;
  count: number;
  expressIds: readonly number[];
  /** Record-level losses when instances of this type lose different attributes or are written as different types. */
  recordGroups?: readonly (Pick<ConversionLossEntry, 'expressIds' | 'droppedAttributes' | 'count'> & Partial<Pick<ConversionLossEntry, 'targetType'>>)[];
}

export interface ConversionLossReport {
  fromSchema: IfcSchemaVersion;
  toSchema: IfcSchemaVersion;
  /** Every non-identity, non-plain-`renamed` entry: `lossy`, `proxied` and
   *  `blocked` types the store actually contains at least one instance of.
   *  A type whose records lose different attributes, because an IFC2X3 <-> IFC4
   *  structural carrier brings some of them back for some records, has one
   *  entry with record groups and the union of their lost attributes (#9668). */
  entries: readonly ConversionLossEntry[];
  /** True when a full-fidelity export exists (no `blocked` entries) but at
   *  least one type is `lossy` or `proxied`. */
  hasLoss: boolean;
  /** True when the store contains a type `exportToStep(store, {schema:
   *  toSchema})` cannot write at all — the export will throw. */
  hasBlocking: boolean;
  /** Records rewritten as another type with nothing lost, which `hasLoss` ignores: IfcIndexedPolyCurves written as IfcPolyline (#12611). */
  converted: readonly ConversionLossEntry[];
  /** Human-readable lines, one per entry and converted entry, naming the type, how many
   *  instances, their express ids and which attributes do not survive. */
  describe(): string[];
}

function addDependentOmissions(entries: ConversionLossEntry[], omittedByType: Map<string, number[]>, from: IfcSchemaVersion, to: IfcSchemaVersion): void {
  const existing = new Map(entries.map(entry => [entry.sourceType, entry]));
  for (const [sourceType, expressIds] of omittedByType) {
    const group = { targetType: convertEntityType(sourceType, from, to), expressIds, count: expressIds.length,
      droppedAttributes: attrNameTable(from)?.get(sourceType) ?? [] };
    const entry = existing.get(sourceType);
    if (!entry) {
      entries.push({ ...group, sourceType, kind: 'lossy' });
      continue;
    }
    entry.recordGroups = [...(entry.recordGroups ?? [{ ...entry }]), group];
    entry.expressIds = [...entry.expressIds, ...expressIds];
    entry.count = entry.expressIds.length;
    entry.droppedAttributes = [...new Set([...entry.droppedAttributes, ...group.droppedAttributes])];
  }
}

/** Group records by attributes no carrier restores. Records with no loss need no lossy entry. */
function entryAfterRestoration(
  sourceType: string,
  expressIds: readonly number[],
  info: EntityConversionInfo,
  isRetained: (id: number, attribute: string) => boolean,
): ConversionLossEntry | undefined {
  const groups = new Map<string, { dropped: string[]; ids: number[] }>();
  for (const id of expressIds) {
    const dropped = info.droppedAttributes.filter((attribute) => !isRetained(id, attribute));
    if (info.kind === 'lossy' && !dropped.length) continue;
    const key = dropped.join(',');
    const group = groups.get(key) ?? { dropped, ids: [] };
    group.ids.push(id);
    groups.set(key, group);
  }
  if (!groups.size) return undefined;
  const recordGroups = [...groups.values()].map(({ dropped, ids }) => ({
    droppedAttributes: dropped,
    count: ids.length,
    expressIds: ids,
  }));
  const lost = new Set(recordGroups.flatMap((group) => group.droppedAttributes));
  const omitted = new Set(recordGroups.flatMap((group) => group.expressIds));
  const reportedIds = expressIds.filter((id) => omitted.has(id));
  return {
    ...info,
    droppedAttributes: info.droppedAttributes.filter((attribute) => lost.has(attribute)),
    sourceType,
    count: reportedIds.length,
    expressIds: reportedIds,
    ...(recordGroups.length > 1 ? { recordGroups } : {}),
  };
}

/** `sourcePrePasses: false` when the export that follows runs none of an unedited full `StepExporter` export's source
 *  pre-passes (a `MergedExporter` merge), so the records only they convert preview as refused (#12611). */
export interface ConversionLossOptions { sourcePrePasses?: boolean }

/**
 * Preview conversion losses across the whole source file, even when export would refuse a record.
 * Source bytes distinguish populated slots, narrowed sets and values preserved by structural
 * carriers in an unedited full export (#9668).
 */
export function analyzeConversionLoss(
  store: Pick<IfcDataStore, 'entityIndex'> & Partial<Pick<IfcDataStore, 'source' | 'deferredEntityIndex'>>,
  fromSchema: IfcSchemaVersion,
  toSchema: IfcSchemaVersion,
  options: ConversionLossOptions = {},
): ConversionLossReport {
  const boundaryIds = spaceBoundariesNotWritten(store, fromSchema, toSchema);
  const entries: ConversionLossEntry[] = spaceBoundaryLoss(boundaryIds);
  let converted: readonly ConversionLossEntry[] = [];
  const { entityIndex, deferredEntityIndex, source } = store;
  const bytes = source?.byteLength ? { entityIndex, deferredEntityIndex, source } : undefined;
  const orphans = bytes && orphanDateRecords(bytes, fromSchema, toSchema); // #11199: omitted for their own reason
  const dependent = bytes && new Set([...previewUpgradeDependents(bytes, fromSchema, toSchema, boundaryIds), ...orphans ?? []]);
  if (fromSchema !== toSchema) {
    const index = new SourceRecords({ entityIndex, deferredEntityIndex, source: source ?? EMPTY_SOURCE_BYTES });
    let inventory = index.hasIndexedRecords() ? index : undefined;
    const curves = inventory && options.sourcePrePasses !== false && previewIndexedCurves(inventory, fromSchema, toSchema); // #12611: as the export reads them
    const typed: [string, readonly number[], EntityConversionInfo][] = [];
    const omittedByType = new Map<string, number[]>();
    // An IFC2X3 varying action classifies as identity, but the upgrade can report its CausedBy (`strandedAs`).
    const varying: [string, readonly number[]][] = [];
    // @raw-entity-enumeration-ok this report describes the parsed file's schema-conversion losses
    for (const [sourceType, ids] of entityIndex.byType) {
      if (ids.length === 0) continue;
      const info = classifyEntityTypeConversion(sourceType, fromSchema, toSchema);
      const isLoss = info.kind !== 'identity' && info.kind !== 'renamed';
      const varyingAction = fromSchema === 'IFC2X3' && varyingTarget(sourceType.toUpperCase());
      if (!dependent?.size && !isLoss && !varyingAction) continue;
      let expressIds: readonly number[] = ids;
      try {
        expressIds = inventory?.ids(sourceType) ?? ids;
      } catch (error) {
        console.warn('[analyzeConversionLoss] Could not resolve kept source records', error);
        inventory = undefined;
      }
      if (dependent?.size) {
        const omitted = expressIds.filter(id => dependent.has(id));
        if (omitted.length) {
          omittedByType.set(sourceType.toUpperCase(), omitted);
          expressIds = expressIds.filter(id => !dependent.has(id));
        }
      }
      if (curves) expressIds = expressIds.filter((id) => !curves.handled.has(id));
      if (expressIds.length === 0) continue;
      if (isLoss) typed.push([sourceType.toUpperCase(), expressIds, info]);
      else if (varyingAction) varying.push([sourceType.toUpperCase(), expressIds]);
    }
    // #9668: what an IFC2X3 <-> IFC4 structural carrier writes back on the round trip is not lost.
    // Only IfcStructural* records carry anything, and reading them needs the source bytes.
    // #10846: nor is a document link the export moves to the other record.
    const carrying = (type: string, info: EntityConversionInfo) => /^IFC(STRUCTURAL|DOCUMENT(INFORMATION|REFERENCE)$)/.test(type) && info.droppedAttributes.length > 0;
    const records = source ? inventory : undefined;
    const round = records && source
      ? structuralRoundTrip({ entityIndex, deferredEntityIndex, source }, fromSchema, toSchema,
        [...typed.flatMap(([type, ids, info]) => (carrying(type, info) ? ids : [])), ...varying.flatMap(([, ids]) => ids)])
      : NO_ROUND_TRIP;
    const links = new DocumentLinks();
    try {
      if (records) links.fromSource(records, fromSchema, toSchema);
    } catch (error) {
      // As for the carriers: the schema-only preview stands if the prepass fails.
      console.warn('[analyzeConversionLoss] Could not evaluate document links', error);
    }
    // #12564: an IfcProjectedCRS or IfcMapConversion the export writes as ePSet property sets is carried, not lost.
    const georef = new GeorefPsets();
    try {
      if (records) georef.fromSource(records, fromSchema, toSchema);
    } catch (error) {
      console.warn('[analyzeConversionLoss] Could not evaluate the georeference property sets', error);
    }
    for (const [i, [sourceType, expressIds, info]] of typed.entries()) {
      if (georef.carried.size > 0 && GEOREF_PSET_SOURCE_TYPES.has(sourceType)) typed[i] = [sourceType, expressIds.filter((id) => !georef.carried.has(id)), info];
    }
    const restored = new Map([...round.restored, ...links.restored]);
    const typedUpgrade = fromSchema === 'IFC2X3' && (toSchema === 'IFC4' || toSchema === 'IFC4X3');
    const retainedTyped = records && typedUpgrade
      ? previewTypedPropertyNames(records, getCompleteEntityIndex(store), typed.flatMap(([type, ids, info]) => {
        const reference = info.targetType === 'IFCMATERIALPROPERTIES' ? 'Material'
          : info.targetType === 'IFCPROFILEPROPERTIES' ? 'ProfileDefinition' : undefined;
        const referenceSlot = reference ? attrNameTable(fromSchema)?.get(type)?.indexOf(reference) ?? -1 : -1;
        return referenceSlot >= 0 ? [{ type, ids, referenceSlot }] : [];
      }))
      : undefined;
    for (const [sourceType, expressIds, info] of typed) {
      if (expressIds.length === 0) continue;
      const mapped = records && toSchema === 'IFC2X3' ? attrMapFor(sourceType, info.targetType, fromSchema, toSchema) : undefined;
      // A SET declared for an upgrade can still be dropped entirely on downgrade.
      const setAttribute = mapped?.map.setOfOne?.[1];
      const narrowedSet = setAttribute && !mapped?.map.upOnly.includes(setAttribute) ? setAttribute : undefined;
      const attributes = attrNameTable(fromSchema)?.get(sourceType);
      const slot = narrowedSet ? attributes?.indexOf(narrowedSet) ?? -1 : -1;
      // #11448: a type-wide drop loses only the slots a record populated; `()` and `''` are values (Rust
      // `values_without_a_name`). A type the target lacks loses the whole record, however sparse.
      const checkUnset = records && info.kind === 'lossy' && info.droppedAttributes.length > 0 && info.droppedAttributes.length < (attributes?.length ?? 0);
      const isRetained = (id: number, attribute: string) => {
        if (restored.get(id)?.has(attribute) || retainedTyped?.get(id)?.has(attribute)) return true;
        const own = checkUnset ? records?.slots(id)?.[attributes?.indexOf(attribute) ?? -1] : undefined;
        if (own !== undefined && !holdsValue(own)) return true;
        if (attribute !== narrowedSet) return false;
        const value = records?.slots(id)?.[slot];
        return value !== undefined && !dropsSetMembers(value);
      };
      const entry = carrying(sourceType, info) || slot >= 0 || checkUnset || expressIds.some((id) => retainedTyped?.has(id))
        ? entryAfterRestoration(sourceType, expressIds, info, isRetained)
        : { ...info, sourceType, count: expressIds.length, expressIds };
      if (entry) entries.push(entry);
    }
    // #10846: the classifier sees no IfcDocumentReference loss on an upgrade, but linking one drops its Name for WR1.
    if (links.unnamed.size > 0) {
      const expressIds = [...links.unnamed].sort((a, b) => a - b);
      entries.push({ targetType: 'IFCDOCUMENTREFERENCE', kind: 'lossy', droppedAttributes: ['Name'], sourceType: 'IFCDOCUMENTREFERENCE', count: expressIds.length, expressIds });
    }
    // #10763: an IfcMaterialProperties whose Material names no single IfcMaterial is not written.
    const notWritten = materialPropertiesNotWritten(store, fromSchema, toSchema);
    if (notWritten.ids.length) {
      entries.push({ sourceType: 'IFCMATERIALPROPERTIES', targetType: 'IFCEXTENDEDMATERIALPROPERTIES', kind: 'lossy', droppedAttributes: [...notWritten.attributes], count: notWritten.ids.length, expressIds: notWritten.ids });
    }
    entries.push(...varyingLossEntries(varying, round));
    if (omittedByType.size) addDependentOmissions(entries, omittedByType, fromSchema, toSchema);
    if (curves) { entries.push(...curves.entries); converted = curves.converted; }
    entries.sort((a, b) => a.sourceType.localeCompare(b.sourceType));
  }
  const describe = (entry: ConversionLossEntry) => {
    if (dependent?.has(entry.expressIds[0])) return describeEntry(entry, orphans?.has(entry.expressIds[0]) ? ORPHAN_DATE : `a required ${toSchema} attribute lost a reference`);
    if (omitsIfc5MaterialProperties(entry.sourceType, fromSchema, toSchema)) return describeEntry(entry, IFC5_MATERIAL_LAYOUT_MISSING);
    const sourceKnown = attrNameTable(fromSchema)?.has(entry.sourceType) ?? false;
    const target = attrNameTable(toSchema);
    const route = missingTypeRoute(entry.sourceType, fromSchema, toSchema, sourceKnown, !target || target.has(entry.targetType));
    return describeEntry(entry, route === 'omitted' ? `${toSchema} does not declare its type` : undefined);
  };
  return {
    fromSchema,
    toSchema,
    entries,
    hasLoss: entries.length > 0,
    hasBlocking: entries.some((e) => e.kind === 'blocked'),
    converted,
    describe: () => [...entries.flatMap((entry) => entry.recordGroups
      ?.map((group) => describe({ ...entry, ...group })) ?? [describe(entry)]), ...converted.map((entry) => describeEntry(entry))],
  };
}
