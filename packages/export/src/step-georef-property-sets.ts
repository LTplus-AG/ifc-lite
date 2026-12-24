/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `ePSet_MapConversion` / `ePSet_ProjectedCRS` property sets beside a written IfcMapConversion (#14603).
 *
 * A georeferencing edit writes IfcProjectedCRS and IfcMapConversion records. A file that also carries the IFC2X3
 * property sets would then state two positions: the records the new one, the sets the old one, and which of them a
 * reader takes is its own choice. So the sets the file has take the records' values. No set is ever created, a property
 * the convention does not name is left alone, and a property the record leaves unset keeps its place without a value.
 *
 * The offsets stay the record's numbers in the record's map unit, which the CRS set's `MapUnit` label names. Without a
 * CRS set there is nowhere to name it, and the convention then reads the offsets in the project length unit, so they are
 * converted to that. Where the sets cannot say what the records do, or hold a value in a form this cannot rewrite (a
 * list, a table), all of them stay as they are and the export warns.
 *
 * A changed property is a new IfcPropertySingleValue, since a source one may be shared with another set. The set keeps
 * its id, GlobalId and relationships. Twin of rust/export/src/step_log/georef_sets.rs.
 */

import { GEOREF_PSET_NAMES, georefPsetKey, georefPsetsInUse, inferMapUnitScaleFromLabel, normalizeMapUnitName, type GeorefPsetKey, type IfcAttributeValue } from '@ifc-lite/parser';
import { getCompleteEntityIndex } from './entity-iteration.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { listItems } from './schema-converter-structural-axes.js';
import { slotRef, slotUnset, stepString } from './schema-converter-structural-source.js';
import { readStepSlots, replaceStepArgument } from './step-argument-parser.js';
import type { ExportPass, StepExportOptions } from './step-exporter.js';
import { currentSetLine, nativeSetLine } from './step-native-set-record.js';
import { getPropertySetName, type PropertySetContext } from './step-property-set-readers.js';
import { escapeStepString, toStepReal } from './step-serialization.js';
import { parseStepNumber } from './step-slot-grammar.js';
import { decodeRange } from './source-ref-bounds.js';

const CONVERSIONS = ['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED'] as const;
const OFFSETS = ['Eastings', 'Northings', 'OrthogonalHeight'] as const;
/** The attributes of IfcMapConversion(Scaled) after its three offsets. */
const RATIOS = ['XAxisAbscissa', 'XAxisOrdinate', 'Scale', 'FactorX', 'FactorY', 'FactorZ'] as const;
const CRS_TEXTS = ['Name', 'Description', 'GeodeticDatum', 'VerticalDatum', 'MapProjection', 'MapZone'] as const;

/** Property name -> its NominalValue token, `$` when the record has no value for it. */
type Wanted = Map<string, string>;
/** `type` and `slots` are null for a member record that cannot be read. */
interface Member { id: number; type: string | null; slots: readonly string[] | null; name: string | null }
interface SetRecord { id: number; key: GeorefPsetKey; line: string; members: Member[] }

const setsNotUpdated = (names: readonly string[], reason: string): string =>
  `The georeferencing property sets of this file (${names.join(', ')}) were not updated and still state their earlier values beside the written IfcMapConversion: ${reason}`;
const SESSION_EDITED = 'they were edited in this session and are written as edited.';
const NOT_THE_SAME_KIND = 'they describe a rigid operation or a geographic coordinate reference system, which cannot hold a map conversion.';
const NO_UNIT = 'the length unit of the map coordinates cannot be named or read.';
const NOT_REWRITABLE = 'one of their properties cannot be read, or states its value as something other than an IfcPropertySingleValue.';
const OTHER_COPIES = 'another set of the same name states another georeference.';

/** Bring the file's georeferencing property sets in line with the records `applyGeoreferencingMutations` just wrote or edited. */
export function updateGeoreferencingPropertySets(
  pass: ExportPass,
  georefMutations: NonNullable<StepExportOptions['georefMutations']>,
  ctx: PropertySetContext,
): void {
  const conversion = finalConversion(pass, ctx);
  const crsId = conversion && slotRef(conversion[1]);
  if (!conversion || !crsId) return;

  const sets: SetRecord[] = [];
  const edited = new Set<string>();
  const unreadable = new Set<string>();
  for (const { psets } of pass.newPropertySets) for (const set of psets) if (georefPsetKey(set.name)) edited.add(set.name);
  for (const id of pass.effective.byType.get('IFCPROPERTYSET') ?? []) {
    if (pass.skipPropertySetIds.has(id) || (pass.allowedEntityIds !== null && !pass.allowedEntityIds.has(id))) continue;
    const name = getPropertySetName(ctx, id);
    const key = georefPsetKey(name ?? undefined);
    if (name === null || !key) continue;
    if (pass.isOverlayCreated(id)) { edited.add(name); continue; }
    const line = currentSetLine(ctx, id);
    const members = line === null ? null : readMembers(ctx, line);
    if (line !== null && members) sets.push({ id, key, line, members });
    else unreadable.add(GEOREF_PSET_NAMES[key]);
  }
  const present = [...new Set(sets.map((set) => GEOREF_PSET_NAMES[set.key]))];
  const leave = (names: readonly string[], reason: string) => { pass.warnings.push(setsNotUpdated(names, reason)); };
  if (edited.size) return leave([...new Set([...edited, ...present])], SESSION_EDITED);
  if (unreadable.size) return leave([...new Set([...present, ...unreadable])], NOT_REWRITABLE);
  if (!sets.length) return;
  const first = new Map<GeorefPsetKey, SetRecord>();
  for (const set of sets) if (!first.has(set.key)) first.set(set.key, set);
  const used = georefPsetsInUse(Object.fromEntries(first));
  const crsLine = finalLine(pass, ctx, crsId);
  const crs = crsLine === null ? null : readStepSlots(crsLine);
  if (used.operation[0] === 'rigidOperation' || used.crs === 'geographicCRS' || (!used.crs && !used.operation.length) || crs?.type !== 'IFCPROJECTEDCRS') {
    return leave(present, NOT_THE_SAME_KIND);
  }

  const unitRef = slotRef(crs.slots[6]);
  const unit = unitRef === null ? null
    : georefMutations.projectedCRS?.mapUnit !== undefined ? writtenUnit(String(georefMutations.projectedCRS.mapUnit))
      : lengthUnit(ctx, unitRef);
  // The CRS set names the unit; without one the offsets have to be in the project's.
  let factor = 1;
  if (used.crs ? unitRef !== null && !unit?.label : unitRef !== null) {
    const project = used.crs ? null : projectLengthUnit(pass, ctx);
    if (!unit || !project) return leave(present, NO_UNIT);
    factor = unit.metres / project.metres;
  }

  const placement = new Map([...conversionValues(conversion, factor), ...used.crs ? [] : [['TargetCRS', text(crs.slots[0])] as const]]);
  const reference: Wanted = new Map([...CRS_TEXTS.map((name, i) => [name, text(crs.slots[i], name)] as const),
    ['MapUnit', unit?.label && unitRef !== null ? `IFCLABEL('${escapeStepString(unit.label)}')` : '$']]);

  // Before anything is rewritten: a value in another form (IfcPropertyListValue, ...) holds more than one value could keep.
  const naming: Wanted = new Map([...placement, ['TargetCRS', text(crs.slots[0])]]);
  if (sets.some((set) => (set.key === used.crs || used.operation.includes(set.key)) && !canTake(set, set.key === used.crs ? reference : naming))) {
    return leave(present, NOT_REWRITABLE);
  }

  // The set that takes a value neither operation set has yet: the plain one, which readers prefer.
  const [home] = used.operation.slice(-1);
  const stated = new Set(used.operation.flatMap((key) => first.get(key)!.members.map(({ name }) => name)));
  let others = false;
  for (const set of sets) {
    const lead = first.get(set.key)!;
    if (set.key !== used.crs && !used.operation.includes(set.key)) continue;
    if (set !== lead && !sameValues(set, lead)) { others = true; continue; }
    if (set.key === used.crs) rewriteSet(pass, ctx, set, reference, [...reference.keys()].filter((name) => !set.members.some((m) => m.name === name)));
    else rewriteSet(pass, ctx, set, naming, set.key === home ? [...placement.keys()].filter((name) => !stated.has(name)) : []);
  }
  if (others) leave(present, OTHER_COPIES);
}

/** The slots of the map conversion this export writes: the new one, else the edited source one. */
function finalConversion(pass: ExportPass, ctx: PropertySetContext): readonly string[] | null {
  for (const line of pass.newGeorefLines) {
    const record = readStepSlots(line);
    if (record && (CONVERSIONS as readonly string[]).includes(record.type)) return record.slots;
  }
  const [id] = CONVERSIONS.flatMap((type) => pass.effective.byType.get(type) ?? []);
  const line = id === undefined ? null : finalLine(pass, ctx, id);
  return line === null ? null : readStepSlots(line)?.slots ?? null;
}

/** Record `id` as this export writes it, the georeferencing edits included. */
function finalLine(pass: ExportPass, ctx: PropertySetContext, id: number): string | null {
  const written = pass.newGeorefLines.find((line) => line.startsWith(`#${id}=`));
  if (written) return written;
  if (!pass.effective.has(id)) return null;
  return nativeSetLine(ctx, id, pass.sourceSchema as IfcSchemaVersion, pass.modifiedAttributes.get(id));
}

/** The properties of a set line, or null when its list is no list of references (a `#id` in a comment is none). */
function readMembers(ctx: PropertySetContext, line: string): Member[] | null {
  const list = readStepSlots(line)?.slots[4];
  const items = slotUnset(list) ? [] : listItems(list);
  if (!items) return null;
  const members: Member[] = [];
  for (const item of items) {
    const id = slotRef(item);
    if (id === null) return null;
    const source = memberLine(ctx, id);
    const record = source === null ? null : readStepSlots(source);
    members.push({ id, type: record?.type ?? null, slots: record?.slots ?? null, name: record ? stepString(record.slots[0]) : null });
  }
  return members;
}

/** Whether every member can be read, and each one `wanted` names is the single value a rewrite writes. */
const canTake = (set: SetRecord, wanted: Wanted): boolean => set.members.every(({ type, name }) =>
  type !== null && (name === null || !wanted.has(name) || type === 'IFCPROPERTYSINGLEVALUE'));

/** A property record's current text; a large file keeps its property records in the deferred index. */
function memberLine(ctx: PropertySetContext, id: number): string | null {
  const line = currentSetLine(ctx, id);
  if (line !== null) return line;
  const ref = getCompleteEntityIndex(ctx.dataStore).get(id);
  return ref && ctx.isReadableSourceRef(ref) ? decodeRange(ctx.dataStore.source, ref.byteOffset, ref.byteOffset + ref.byteLength) : null;
}

/** A string slot as a property value. */
function text(slot: string | undefined, name = 'Name'): string {
  const value = stepString(slot);
  return value === null || value === '' ? '$' : `${name === 'Description' ? 'IFCTEXT' : 'IFCLABEL'}('${value}')`;
}

/** The conversion's numbers as property values, `factor` project units to the map unit (1 keeps every token as it is). */
function conversionValues(slots: readonly string[], factor: number): Wanted {
  const value = (measure: string, slot: string | undefined, by: number, unset = '$') => {
    const number = slot === undefined ? NaN : parseStepNumber(slot);
    if (!Number.isFinite(number)) return unset;
    return `${measure}(${by === 1 ? slot!.trim() : toStepReal(number * by)})`;
  };
  return new Map([
    ...OFFSETS.map((name, i) => [name, value('IFCLENGTHMEASURE', slots[2 + i], factor)] as const),
    // An absent Scale is 1, which a change of unit makes a number of its own.
    ...RATIOS.map((name, i) => [name, name === 'Scale'
      ? value('IFCREAL', slots[5 + i], factor, factor === 1 ? '$' : `IFCREAL(${toStepReal(factor)})`)
      : value('IFCREAL', slots[5 + i], 1)] as const),
  ]);
}

/** What a NominalValue says, without its measure type: a number, a text, or null for no value. */
function said(token: string | undefined): string | number | null {
  if (token === undefined || slotUnset(token)) return null;
  const inner = /^\s*\w+\s*\((.*)\)\s*$/s.exec(token)?.[1] ?? token;
  const value = stepString(inner);
  if (value !== null) return value === '' ? null : value;
  const number = parseStepNumber(inner);
  return Number.isFinite(number) ? number : inner;
}

const sameValues = (a: SetRecord, b: SetRecord): boolean => a.members.length === b.members.length
  && a.members.every((member, i) => member.name === b.members[i].name && said(member.slots?.[2]) === said(b.members[i].slots?.[2]));

/** Write `set` with the `wanted` values, adding those in `missing`; nothing when it already says them. */
function rewriteSet(pass: ExportPass, ctx: PropertySetContext, set: SetRecord, wanted: Wanted, missing: readonly string[]): void {
  const lines: string[] = [];
  const replaced: number[] = [];
  const property = (name: string, description: string, value: string) => {
    const id = ctx.allocateExpressId();
    lines.push(`#${id}=IFCPROPERTYSINGLEVALUE(${name},${description},${value},$);`);
    return id;
  };
  const ids = set.members.map(({ id, slots, name }) => {
    const value = name === null ? undefined : wanted.get(name);
    if (value === undefined || !slots || said(slots[2]) === said(value)) return id;
    replaced.push(id);
    return property(slots[0], slots[1], value);
  });
  for (const name of missing) {
    const value = wanted.get(name)!;
    if (value !== '$') ids.push(property(`'${name}'`, '$', value));
  }
  const line = lines.length ? replaceStepArgument(set.line, 4, `(${ids.map((id) => `#${id}`).join(',')})`) : null;
  if (line === null) return;
  // The set's own line leaves the source pass and is written here instead; a replaced property goes with it unless another set lists it.
  pass.skipPropertySetIds.add(set.id);
  for (const id of replaced) pass.skipPropertySetIds.add(id);
  pass.newGeorefLines.push(...lines, line);
}

interface LengthUnit { label: string | null; metres: number }

function writtenUnit(name: string): LengthUnit | null {
  const label = normalizeMapUnitName(name);
  const metres = inferMapUnitScaleFromLabel(label);
  return metres === undefined ? null : { label, metres };
}

/** A source length unit in metres, and the `MapUnit` label that says exactly that to the readers, if one does. */
function lengthUnit(ctx: PropertySetContext, id: number): LengthUnit | null {
  const read = (ref: IfcAttributeValue | undefined) => {
    // @raw-entity-enumeration-ok point read of a unit record named by a source record
    const entry = typeof ref === 'number' ? ctx.dataStore.entityIndex.byId.get(ref) : undefined;
    return entry ? ctx.entityExtractor?.extractEntity(entry) ?? null : null;
  };
  const token = (value: IfcAttributeValue | undefined) => (typeof value === 'string' ? value.replace(/\./g, '').toUpperCase() : '');
  const si = (unit: ReturnType<typeof read>): LengthUnit | null => unit?.type.toUpperCase() === 'IFCSIUNIT'
    && token(unit.attributes[1]) === 'LENGTHUNIT' && token(unit.attributes[3]) === 'METRE' ? writtenUnit(`${token(unit.attributes[2])}METRE`) : null;
  const unit = read(id);
  if (unit?.type.toUpperCase() !== 'IFCCONVERSIONBASEDUNIT') return si(unit);
  const measure = read(unit.attributes[3]);
  const base = si(read(measure?.attributes[1]));
  const raw = measure?.attributes[0];
  const value = Array.isArray(raw) ? raw[1] : raw;
  if (token(unit.attributes[1]) !== 'LENGTHUNIT' || !base || typeof value !== 'number' || !(value > 0)) return null;
  const metres = value * base.metres;
  const name = typeof unit.attributes[2] === 'string' ? unit.attributes[2] : '';
  const named = inferMapUnitScaleFromLabel(name);
  return { label: named !== undefined && Math.abs(named - metres) <= 1e-9 * named ? name : null, metres };
}

function projectLengthUnit(pass: ExportPass, ctx: PropertySetContext): LengthUnit | null {
  // @raw-entity-enumeration-ok the effective project set, narrowed to the source records this reader can decode
  const entry = (pass.effective.byType.get('IFCPROJECT') ?? []).map((id) => ctx.dataStore.entityIndex.byId.get(id)).find((ref) => ref);
  const assignment = entry ? ctx.entityExtractor?.extractEntity(entry)?.attributes[8] : undefined;
  // @raw-entity-enumeration-ok point read of that project's IfcUnitAssignment
  const units = typeof assignment === 'number' ? ctx.dataStore.entityIndex.byId.get(assignment) : undefined;
  const list = units ? ctx.entityExtractor?.extractEntity(units)?.attributes[0] : undefined;
  for (const id of Array.isArray(list) ? list : []) {
    const unit = typeof id === 'number' ? lengthUnit(ctx, id) : null;
    if (unit) return unit;
  }
  return null;
}
