/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The STEP-entity generators for property sets and quantity sets: the two
 * loops the property-set/quantity-set collection phase's output
 * (`pass.newPropertySets` / `pass.newQuantitySets`) is fed through. Split
 * out of `step-property-sets.ts` (#3184).
 */

import { serializeValue, ref, getAttributeNamesForSchema, quantityUnitNeed } from '@ifc-lite/parser';
import { PropertyValueType, type Property, type PropertySet, type QuantitySet, type Quantity } from '@ifc-lite/data';
import type { EffectiveEntityIndex } from './effective-index.js';
import type { SourceSetText } from './step-property-set-source-text.js';
import { internalPropertySetIds } from './step-internal-pset-ids.js';
import { derivedSetGlobalIds } from './step-derived-quantities.js';
import { escapeStepString, quantityTypeToIfcType } from './step-serialization.js';
import type { SourceMembers } from './step-pset-copy-on-write.js';
import { renamedMemberLine, type MemberCopy } from './step-renamed-members.js';
import { changedIntegerProperty, type ChangedValue } from './changed-integer-values.js';
import type { QuantitySetMember } from './step-quantity-set-sources.js';
import { declaredNominalValueType, serializeNominalValue } from './declared-property-type.js';
import type { SourceEnumeration } from './step-property-set-enumerations.js';
import { changedCount, quantityValueToken, wholeCountMeasure } from './quantity-count-value.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { unitsInFile, type UnitUse } from './step-unit-reference.js';
import {
  type PropertySetContext,
  resolveOwnerHistoryRef,
} from './step-property-set-readers.js';

/**
 * The token of a string that two members of an enumeration spell with different wrappers. No real token is
 * empty. `uniqueSplit` still counts it as a member, so a value built from it stays ambiguous, but a value
 * written with it is a single value: nothing says which member it names.
 */
export const AMBIGUOUS_ENUM_MEMBER = '';

/**
 * Like `serializeNominalValue`, but when `explicitDataType` was declared on the
 * edit itself (rather than inherited from the source line), a valid member for
 * `type`'s EXPRESS base takes precedence over `Label`/`Identifier`/`Text` while
 * preserving #3715 inherited-source-token rules when `explicitDataType` is absent.
 */
function serializeNominalValueWithOverride(
  value: unknown,
  type: PropertyValueType,
  dataType: string | undefined,
  explicitDataType: string | undefined,
): string {
  const trimmed = explicitDataType?.trim();
  if (trimmed) {
    const baseType = type === PropertyValueType.Label || type === PropertyValueType.Identifier || type === PropertyValueType.Text
      ? PropertyValueType.String
      : type;
    const resolved = declaredNominalValueType(value, baseType, trimmed);
    if (resolved !== null) return serializeNominalValue(value, baseType, resolved);
  }
  return serializeNominalValue(value, type, dataType);
}

/**
 * The tokens an edited enumerated value is written with, or `null` when it
 * must be written as a single value. The value is one member of the
 * enumeration, or the display form of several (`'A, B'`) with every part one.
 * A member may itself contain the separator, so the value is split at its
 * separators in every way that names only members: it is written as members
 * when exactly one way does, and as a single value when none does or several
 * do (`'A, B'` over `A`, `B` and `A, B` is two selections or one).
 */
function enumeratedValueTokens(
  ctx: PropertySetContext,
  effective: EffectiveEntityIndex,
  source: SourceEnumeration | undefined,
  prop: Property,
  canReference: (id: number) => boolean,
): { ref: number; tokens: string[] } | null {
  if (!source || typeof prop.value !== 'string' || !canReference(source.ref)) return null;
  // An explicitly supplied unit must stay on the single-value path unless the source enumeration carries that same unit.
  if (prop.unit) {
    const requestedUnit = unitsInFile(ctx, effective).assignedLength(prop.unit, { measure: undefined, siScale: prop.unitSiScale });
    if (requestedUnit === null || source.unitRef !== requestedUnit || !canReference(requestedUnit)) return null;
  }
  // An explicit named valueType or declared dataType must match every emitted member's wrapper; non-string types fall through.
  const named = prop.type === PropertyValueType.Label ? 'IFCLABEL'
    : prop.type === PropertyValueType.Identifier ? 'IFCIDENTIFIER'
    : prop.type === PropertyValueType.Text ? 'IFCTEXT'
    : prop.type === PropertyValueType.String || prop.type === PropertyValueType.Enum ? undefined
    : null;
  if (named === null) return null;
  const declared = source.declaredDataType !== undefined
    ? (source.declaredDataType ?? undefined)
    : prop.dataType?.trim().toUpperCase() || undefined;
  const tokens = uniqueSplit(source.tokens, prop.value.split(', '));
  if (!tokens || tokens.includes(AMBIGUOUS_ENUM_MEMBER)) return null;
  if (named && tokens.some((token) => !token.startsWith(`${named}(`))) return null;
  if (declared && tokens.some((token) => !token.startsWith(`${declared}(`))) return null;
  return { ref: source.ref, tokens };
}

/** The longest value `uniqueSplit` reads, in characters: a longer one is written as a single value rather than scanned. An `IfcLabel` or `IfcIdentifier` holds at most 255. */
const MAX_SPLIT_VALUE_LENGTH = 4096;

/** The tokens of `segments` joined back into members in the one way that names only members, else `null`. */
function uniqueSplit(members: ReadonlyMap<string, string>, segments: readonly string[]): string[] | null {
  // Splits are counted from the right, to two: more than one is already ambiguous.
  const n = segments.length;
  // The prefix sums make `prefix[to] - prefix[from] - 2` the length of `segments[from..to]` joined by ', ' (the value's own length for the whole of it).
  const prefix = [0];
  for (const segment of segments) prefix.push(prefix[prefix.length - 1] + segment.length + 2);
  if (prefix[n] - 2 > MAX_SPLIT_VALUE_LENGTH) return null;
  // A member spans as many segments as it has separators plus one, and is as long as it is: only spans of a member's width AND length are joined, so a long value of short segments costs no more than its few candidates.
  const widths = [...new Set([...members.keys()].map((key) => key.split(', ').length))].sort((a, b) => a - b);
  const lengths = new Set([...members.keys()].map((key) => key.length));
  const member = (from: number, to: number) => (lengths.has(prefix[to] - prefix[from] - 2) ? members.get(segments.slice(from, to).join(', ')) : undefined);
  const ways = new Array<number>(n + 1).fill(0);
  ways[n] = 1;
  for (let i = n - 1; i >= 0; i--) {
    for (const width of widths) {
      if (i + width > n) break;
      if (member(i, i + width) !== undefined) ways[i] = Math.min(2, ways[i] + ways[i + width]);
    }
  }
  if (ways[0] !== 1) return null;
  const out: string[] = [];
  for (let i = 0; i < n;) {
    const width = widths.find((w) => i + w <= n && member(i, i + w) !== undefined && ways[i + w] > 0)!;
    out.push(member(i, i + width)!);
    i += width;
  }
  return out;
}

/**
 * Generate STEP entities for property sets
 */
export function generatePropertySetEntities(
  ctx: PropertySetContext,
  entityId: number,
  psets: PropertySet[],
  willBeEmitted: (id: number) => boolean,
  effective: EffectiveEntityIndex,
  typeOwnedPsetNames: Set<string> | undefined,
  freshGlobalId: () => string,
  sourceMembers?: SourceMembers,
  canReferenceSourceMember: (id: number, copying?: boolean) => boolean = willBeEmitted,
  sourceUnits?: ReadonlyMap<string, ReadonlyMap<string, readonly (number | null)[]>>,
  keptGlobalId?: (setName: string, part: 'set' | 'rel') => string | undefined,
  sourceText?: ReadonlyMap<string, SourceSetText>,
  sourceEnums?: ReadonlyMap<string, ReadonlyMap<string, SourceEnumeration>>,
  target: IfcSchemaVersion = ctx.dataStore.schemaVersion,
): { lines: string[]; count: number; generatedTypeOwnedPsetIds: Map<string, number[]>; changedValues: ChangedValue[]; memberCopies: MemberCopy[] } {
  const lines: string[] = [];
  const changedValues: ChangedValue[] = [];
  const memberCopies: MemberCopy[] = [];
  let count = 0;
  const generatedTypeOwnedPsetIds = new Map<string, number[]>();
  const ownerHistoryRef = resolveOwnerHistoryRef(ctx, entityId, willBeEmitted, effective);

  for (const pset of psets) {
    // `HasProperties` is declared `SET [1:?] OF IfcProperty` in every bundled
    // schema (IFC2X3/IFC4/IFC4X3) — not OPTIONAL, so `$` is as wrong as `()`.
    // A caller is entitled to create a pset with zero properties as a
    // placeholder to fill in later (`createPropertySet`/`addPropertySet`
    // document this explicitly, and `change-set-to-ops.ts` has dedicated
    // handling for it) — that is a legitimate mutations-layer state, just one
    // with no valid STEP representation. Writing NEITHER the
    // `IFCPROPERTYSET` NOR its `IFCRELDEFINESBYPROPERTIES` is the only
    // schema-valid choice; skipping before allocating any express id also
    // keeps the id sequence free of gaps for a record that was never emitted
    // (#5199).
    if (pset.properties.length === 0) continue;
    const propertyIds: number[] = [];
    const members = sourceMembers?.get(pset.name);
    const enums = sourceEnums?.get(pset.name);
    const setUnits = sourceUnits?.get(pset.name);
    const occurrences = new Map<string, number>();
    const unitOccurrences = new Map<string, number>();

    // Create IfcPropertySingleValue for each property
    for (const prop of pset.properties) {
      // A property the session did not edit keeps its source atom, and with
      // it its IFC class: a list, enumerated, bounded, table, reference or
      // complex member re-serialized below would come back as flattened
      // single-value text (#5794).
      // Only live members are listed (`liveSetMembers`), so the n-th row of a name reuses its n-th one.
      const rows = members?.get(prop.name);
      const occurrence = occurrences.get(prop.name) ?? 0;
      if (rows) occurrences.set(prop.name, occurrence + 1);
      const units = setUnits?.get(prop.name);
      const unitOccurrence = unitOccurrences.get(prop.name) ?? 0;
      if (units) unitOccurrences.set(prop.name, unitOccurrence + 1);
      const source = rows?.[occurrence];
      const asIs = source?.name === prop.name && !source.losesUnit;
      if (source && canReferenceSourceMember(source.id, !asIs)) {
        if (asIs) {
          propertyIds.push(source.id);
        } else {
          const id = ctx.allocateExpressId();
          const copy = renamedMemberLine(ctx, source.id, id, prop.name);
          for (const unit of copy.lostUnits) unitReference(ctx, unit, effective, { measure: undefined, subject: `${pset.name}.${prop.name}`, entityId });
          lines.push(copy.line);
          memberCopies.push(copy);
          propertyIds.push(id);
          count++;
        }
        continue;
      }
      // An edited enumerated value stays one: the new value is written as the
      // enumeration's own member and the reference is kept. A value outside
      // the enumeration (or an enumeration that is not written) falls through
      // to a single value, which is valid where an out-of-set enumerated value
      // would break `IfcPropertyEnumeratedValue` WR1.
      const sourceEnum = enums?.get(prop.name);
      const enumeratedValue = enumeratedValueTokens(ctx, effective, sourceEnum, prop, canReferenceSourceMember);
      if (enumeratedValue) {
        const enumId = ctx.allocateExpressId();
        count++;
        lines.push(`#${enumId}=IFCPROPERTYENUMERATEDVALUE('${escapeStepString(prop.name)}',$,(${enumeratedValue.tokens.join(',')}),#${enumeratedValue.ref});`);
        propertyIds.push(enumId);
        continue;
      }
      const propId = ctx.allocateExpressId();
      count++;

      // `prop.dataType`, not `prop.type` alone: regenerating the set rewrites
      // every property in it, and the shape-derived primitive would re-declare
      // the ones nobody edited (`IFCTEXT` → `IFCLABEL`, `IFCLENGTHMEASURE` →
      // `IFCREAL`). See `declared-property-type.ts` for when the source token
      // is trusted (#2482).
      const explicitDataType = sourceEnum?.declaredDataType !== undefined
        ? (sourceEnum.declaredDataType ?? undefined)
        : ctx.mutationView?.getPropertyMutation?.(entityId, pset.name, prop.name)?.dataType?.trim() || undefined;
      const valueStr = wholeCountMeasure(serializeNominalValueWithOverride(prop.value, prop.type, prop.dataType, explicitDataType), target);
      const changed = changedIntegerProperty(ctx.dataStore, entityId, propId, pset.name, prop, valueStr);
      if (changed !== null) changedValues.push(changed);
      // A unit the edit did not name stays the source member's own `Unit`
      // reference, also one no name resolves to. `sourceUnits` only holds members whose edit named no
      // unit, so reuse does not depend on the overlay carrying a unit symbol.
      // Each occurrence of a repeated name keeps its own unit, in set order,
      // tracked independently of `sourceMembers`.
      const sourceUnitId = units?.[unitOccurrence] ?? undefined;
      const unitId = sourceUnitId !== undefined && canReferenceSourceMember(sourceUnitId)
        ? sourceUnitId
        : prop.unit ? unitReference(ctx, prop.unit, effective, {
          measure: /^\(?(\w+)\(/.exec(valueStr)?.[1] ?? prop.dataType, subject: `${pset.name}.${prop.name}`, entityId,
          siScale: prop.unitSiScale, // only set while the unit is the one the file states
        }) : null;
      const unitStr = unitId !== null ? ref(unitId) : null;

      // A list value is an `IfcPropertyListValue`: `NominalValue` is a single
      // `IfcValue`, and a `(…)` aggregate there is not valid IFC (#5794).
      // Same four slots (Name, Specification, ListValues, Unit); an empty
      // list is `$`, as `ListValues` is OPTIONAL and `LIST [1:?]`.
      const isList = valueStr.startsWith('(');
      const entity = isList ? 'IFCPROPERTYLISTVALUE' : 'IFCPROPERTYSINGLEVALUE';
      const value = isList && valueStr === '()' ? '$' : valueStr;
      // #ID=IFCPROPERTYSINGLEVALUE('Name',$,Value,Unit);
      const line = `#${propId}=${entity}('${escapeStepString(prop.name)}',$,${value},${unitStr ? serializeValue(unitStr) : '$'});`;
      lines.push(line);
      propertyIds.push(propId);
    }

    // Create IfcPropertySet
    const psetId = ctx.allocateExpressId();
    count++;

    const propRefs = propertyIds.map(id => `#${id}`).join(',');
    const stable = internalPropertySetIds(ctx, entityId, pset.name);
    // A set that wholly replaces one from the file keeps its GlobalId (#12616).
    const globalId = stable?.set ?? keptGlobalId?.(pset.name, 'set') ?? freshGlobalId();

    // #ID=IFCPROPERTYSET('GlobalId',#ownerHistory,'Name','Description',(#props));
    const psetLine = `#${psetId}=IFCPROPERTYSET('${globalId}',${ownerHistoryRef},'${escapeStepString(pset.name)}',${sourceText?.get(pset.name)?.description ?? '$'},(${propRefs}));`;
    lines.push(psetLine);

    if (typeOwnedPsetNames?.has(pset.name)) {
      const ids = generatedTypeOwnedPsetIds.get(pset.name);
      if (ids) ids.push(psetId);
      else generatedTypeOwnedPsetIds.set(pset.name, [psetId]);
    } else {
      // Create IfcRelDefinesByProperties to link pset to entity
      const relId = ctx.allocateExpressId();
      count++;

      const relGlobalId = stable?.rel ?? keptGlobalId?.(pset.name, 'rel') ?? freshGlobalId();
      // #ID=IFCRELDEFINESBYPROPERTIES('GlobalId',#ownerHistory,$,$,(#entity),#pset);
      const relLine = `#${relId}=IFCRELDEFINESBYPROPERTIES('${relGlobalId}',${ownerHistoryRef},$,$,(#${entityId}),#${psetId});`;
      lines.push(relLine);
    }
  }

  return { lines, count, generatedTypeOwnedPsetIds, changedValues, memberCopies };
}

/** `ctx.units` while an export runs; a caller without one gets the project's length units only. */
function unitReference(ctx: PropertySetContext, name: string, effective: EffectiveEntityIndex, use: UnitUse): number | null {
  if (ctx.units) return ctx.units.reference(name, use);
  return unitsInFile(ctx, effective).assignedLength(name, use);
}

/** The unit `name` for a quantity of `ifcType`, never one of another dimension. */
export function quantityUnitReference(
  ctx: PropertySetContext, name: string, ifcType: string, effective: EffectiveEntityIndex, use: Omit<UnitUse, 'measure' | 'countOnly' | 'namedOnly'>,
): number | null {
  if (!ctx.units && ifcType !== 'IFCQUANTITYLENGTH') return null;
  return unitReference(ctx, name, effective, { ...use, ...quantityUnitNeed(ifcType, ctx.targetSchema ?? ctx.dataStore.schemaVersion) });
}

/** Canonical scalar quantity serialization shared by ordinary and type-owned writers. */
export function generateQuantityAtom(
  ctx: PropertySetContext, q: Quantity, effective: EffectiveEntityIndex,
  owner: { entityId: number; setName: string } = { entityId: 0, setName: '' },
  keptUnit?: (quantity: Quantity, ifcType: string) => number | undefined,
  target: IfcSchemaVersion = ctx.dataStore.schemaVersion,
): { id: number; line: string } {
  const ifcType = quantityTypeToIfcType(q.type);
  const use = { subject: `${owner.setName}.${q.name}`, entityId: owner.entityId, quantityType: ifcType };
  // The unit of a quantity from the file is its `explicitUnit`; `unit` is one an edit named (#14672).
  const unitName = q.unit ?? q.explicitUnit;
  let unitId = keptUnit?.(q, ifcType) ?? null;
  if (unitId === null && unitName !== undefined) {
    // An edit that repeats the symbol shown for the file's own unit means that unit, whatever its size.
    const siScale = unitName === q.explicitUnit ? q.explicitUnitSiScale : undefined;
    unitId = quantityUnitReference(ctx, unitName, ifcType, effective, { ...use, siScale });
  } else if (unitId === null && q.explicitUnitUnresolved) ctx.units?.reportUnreadable(use);
  const id = ctx.allocateExpressId();
  const unit = unitId !== null ? serializeValue(ref(unitId)) : '$';
  const formula = getAttributeNamesForSchema(ifcType, ctx.dataStore.schemaVersion).includes('Formula') ? ',$' : '';
  const line = `#${id}=${ifcType}('${escapeStepString(q.name)}',$,${unit},${quantityValueToken(q, target)}${formula});`;
  return { id, line };
}

/**
 * Generate STEP entities for quantity sets (IfcElementQuantity)
 */
export function generateQuantitySetEntities(
  ctx: PropertySetContext,
  entityId: number,
  qsets: QuantitySet[],
  willBeEmitted: (id: number) => boolean,
  effective: EffectiveEntityIndex,
  freshGlobalId: () => string,
  typeOwned = false,
  sourceText?: ReadonlyMap<string, SourceSetText>,
  keptGlobalId?: (setName: string, part: 'set' | 'rel') => string | undefined,
  keptUnit?: (quantity: Quantity, ifcType: string) => number | undefined,
  target: IfcSchemaVersion = ctx.dataStore.schemaVersion,
  members?: readonly QuantitySetMember[], canReferenceSourceMember: (id: number) => boolean = willBeEmitted,
): { lines: string[]; count: number; generatedSetIds: number[]; changedValues: ChangedValue[] } {
  const lines: string[] = [];
  const changedValues: ChangedValue[] = [];
  const generatedSetIds: number[] = [];
  let count = 0;
  const ownerHistoryRef = resolveOwnerHistoryRef(ctx, entityId, willBeEmitted, effective);

  for (const qset of qsets) {
    const quantityIds: number[] = [];

    for (const { id, row: q } of members ?? qset.quantities.map((row): QuantitySetMember => ({ row }))) {
      // A quantity nobody edited stays the record of the file, a complex one with all it holds (#15056).
      if (id !== undefined && canReferenceSourceMember(id)) { quantityIds.push(id); continue; }
      if (!q) continue;
      const atom = generateQuantityAtom(ctx, q, effective, { entityId, setName: qset.name }, keptUnit, target);
      const changed = changedCount(ctx.dataStore, entityId, atom.id, qset.name, q, target);
      if (changed !== null) changedValues.push(changed);
      lines.push(atom.line); quantityIds.push(atom.id); count++;
    }

    // `Quantities` is `SET [1:?]`: no empty set, for the reason given at `HasProperties` above (#5199).
    if (quantityIds.length === 0) continue;
    // Create IfcElementQuantity
    const qsetId = ctx.allocateExpressId();
    count++;

    const quantRefs = quantityIds.map(id => `#${id}`).join(',');
    const stable = derivedSetGlobalIds(ctx.mutationView, entityId, qset);
    // A set that wholly replaces one from the file keeps its GlobalId (#12656).
    const globalId = stable?.set ?? keptGlobalId?.(qset.name, 'set') ?? freshGlobalId();

    // #ID=IFCELEMENTQUANTITY('GlobalId',#ownerHistory,'Name','Description','MethodOfMeasurement',(#quants));
    const text = sourceText?.get(qset.name);
    const qsetLine = `#${qsetId}=IFCELEMENTQUANTITY('${globalId}',${ownerHistoryRef},'${escapeStepString(qset.name)}',${text?.description ?? '$'},${text?.method ?? '$'},(${quantRefs}));`;
    lines.push(qsetLine);
    generatedSetIds.push(qsetId);

    if (typeOwned) continue;

    // Create IfcRelDefinesByProperties to link qset to entity
    const relId = ctx.allocateExpressId();
    count++;

    const relGlobalId = stable?.rel ?? keptGlobalId?.(qset.name, 'rel') ?? freshGlobalId();
    const relLine = `#${relId}=IFCRELDEFINESBYPROPERTIES('${relGlobalId}',${ownerHistoryRef},$,$,(#${entityId}),#${qsetId});`;
    lines.push(relLine);
  }

  return { lines, count, generatedSetIds, changedValues };
}
