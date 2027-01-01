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

import { GEOREF_PSET_NAMES, georefPsetKey, georefPsetsInUse, type GeorefPsetKey } from '@ifc-lite/parser';
import { getCompleteEntityIndex } from './entity-iteration.js';
import { reportWarning } from './export-warning-details.js';
import { listItems } from './schema-converter-structural-axes.js';
import { slotRef, slotUnset, stepString } from './schema-converter-structural-source.js';
import { readStepSlots, replaceStepArgument } from './step-argument-parser.js';
import type { ExportPass, StepExportOptions } from './step-exporter.js';
import { currentSetLine } from './step-native-set-record.js';
import { contextProject, finalLine, lengthUnit, lengthUnitProject, projectLengthUnit, propertySetProject } from './step-georef-set-units.js';
import { entityLineText, getPropertySetName, type PropertySetContext } from './step-property-set-readers.js';
import { escapeStepString, toStepReal } from './step-serialization.js';
import { parseStepNumber } from './step-slot-grammar.js';
import { decodeRange } from './source-ref-bounds.js';

const CONVERSIONS = ['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED'] as const;
const OFFSETS = ['Eastings', 'Northings', 'OrthogonalHeight'] as const;
/** The attributes of IfcMapConversion(Scaled) after its three offsets. */
const RATIOS = ['XAxisAbscissa', 'XAxisOrdinate', 'Scale', 'FactorX', 'FactorY', 'FactorZ'] as const;
const CRS_TEXTS = ['Name', 'Description', 'GeodeticDatum', 'VerticalDatum', 'MapProjection', 'MapZone'] as const;
const CRS_DETAILS: readonly [string, 'description' | 'geodeticDatum' | 'verticalDatum' | 'mapProjection' | 'mapZone', number][] = [
  ['Description', 'description', 1],
  ['GeodeticDatum', 'geodeticDatum', 2],
  ['VerticalDatum', 'verticalDatum', 3],
  ['MapProjection', 'mapProjection', 4],
  ['MapZone', 'mapZone', 5],
];

/** Property name -> its NominalValue token, `$` when the record has no value for it. */
type Wanted = Map<string, string>;
/** `type` and `slots` are null for a member record that cannot be read. */
interface Member { id: number; type: string | null; slots: readonly string[] | null; name: string | null }
interface SetRecord { id: number; key: GeorefPsetKey; line: string; members: Member[] }

type GeorefSetsWarningCode =
  | 'georefSetsSessionEdited'
  | 'georefSetsDifferentKind'
  | 'georefSetsNoUnit'
  | 'georefSetsNotRewritable'
  | 'georefSetsOtherCopies'
  | 'georefSetsExplicitUnit'
  | 'georefSetsDeltaOnly';

/** Bring the file's georeferencing property sets in line with the records `applyGeoreferencingMutations` just wrote or edited. */
export function updateGeoreferencingPropertySets(
  pass: ExportPass,
  georefMutations: NonNullable<StepExportOptions['georefMutations']>,
  ctx: PropertySetContext,
  deltaOnly = false,
): void {
  const { mapConversion, projectedCRS } = georefMutations;
  if (deltaOnly) {
    if (!pass.newGeorefLines.length) return;
  } else if (!pass.newGeorefLines.length && !Object.keys(mapConversion ?? {}).length && !Object.keys(projectedCRS ?? {}).length) {
    return;
  }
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
    const members = line === null ? null : readMembers(pass, ctx, line);
    // Direct record edits bypass setProperty. Check the current membership after
    // deletions and reattachments, before replacing any of the source atoms.
    if (members?.some(({ id }) => pass.effective.isOverlayCreated(id)
      || pass.effective.hasSourceMutation?.(id) || ctx.mutationView?.getEntityTypeMutation?.(id))) edited.add(name);
    else if (line !== null && members) sets.push({ id, key, line, members });
    else unreadable.add(GEOREF_PSET_NAMES[key]);
  }
  const present = [...new Set(sets.map((set) => GEOREF_PSET_NAMES[set.key]))];
  const leave = (names: readonly string[], code: GeorefSetsWarningCode) => {
    reportWarning(pass, code, { sets: names.join(', ') });
  };
  if (edited.size) return leave([...new Set([...edited, ...present])], 'georefSetsSessionEdited');
  if (deltaOnly) {
    const existing = [...new Set([...present, ...unreadable])];
    if (existing.length) leave(existing, 'georefSetsDeltaOnly');
    return;
  }
  if (unreadable.size) return leave([...new Set([...present, ...unreadable])], 'georefSetsNotRewritable');
  if (!sets.length) return;
  const first = new Map<GeorefPsetKey, SetRecord>();
  for (const set of sets) if (!first.has(set.key)) first.set(set.key, set);
  const used = georefPsetsInUse(Object.fromEntries(first));
  const crsLine = finalLine(pass, ctx, crsId);
  const crs = crsLine === null ? null : readStepSlots(crsLine);
  if (used.operation[0] === 'rigidOperation' || used.crs === 'geographicCRS' || (!used.crs && !used.operation.length) || crs?.type !== 'IFCPROJECTEDCRS') {
    return leave(present, 'georefSetsDifferentKind');
  }

  const unitRef = slotRef(crs.slots[6]);
  const requestedUnit = projectedCRS?.mapUnit;
  if (unitRef === null && requestedUnit !== undefined) return leave(present, 'georefSetsNoUnit');
  const unit = unitRef === null ? null : lengthUnit(pass, ctx, unitRef);
  if (used.crs && unitRef !== null && !unit?.label) return leave(present, 'georefSetsNoUnit');
  const factorsOf = (set?: SetRecord) =>
    setFactors(pass, ctx, slotRef(conversion[0]), set?.id, unitRef === null ? 'project' : unit, used.crs !== undefined);
  if (!used.operation.length && !factorsOf()) return leave(present, 'georefSetsNoUnit');
  // Each operation set in the unit of its own project: two of them need not be in the same one.
  const factors = new Map<SetRecord, SetFactors>();
  for (const set of sets) {
    if (!used.operation.includes(set.key)) continue;
    const own = factorsOf(set);
    if (!own) return leave(present, 'georefSetsNoUnit');
    factors.set(set, own);
  }

  const reference: Wanted = new Map([...CRS_TEXTS.map((name, i) => [name, text(crs.slots[i], name)] as const),
    ['MapUnit', unit?.label && unitRef !== null ? `IFCLABEL('${escapeStepString(unit.label)}')` : '$']]);

  // Preserve optional CRS-set details when the record leaves them unset for the same CRS and the edit did not clear them.
  const finalCrsName = said(reference.get('Name'));
  const sourceCrsLine = pass.newGeorefLines.some((line) => line.startsWith(`#${crsId}=`))
    ? null
    : (pass.isOverlayCreated(crsId) ? currentSetLine(ctx, crsId) : entityLineText(ctx, crsId));
  const sourceCrsName = said(sourceCrsLine === null ? undefined : text(readStepSlots(sourceCrsLine)?.slots[0]));
  const crsEdited = new Set<string>(
    CRS_DETAILS
      .filter(([attr, key, slot]) =>
        projectedCRS?.[key] !== undefined
        || pass.modifiedAttributes.get(crsId)?.has(attr) === true
        || ctx.mutationView?.getPositionalMutationsForEntity?.(crsId)?.has(slot) === true)
      .map(([attr]) => attr),
  );
  const wantedFor = (set: SetRecord): Wanted => {
    if (set.key !== used.crs) {
      return new Map([...conversionValues(conversion, factors.get(set) ?? { offsets: 1, scale: 1 }), ['TargetCRS', text(crs.slots[0])]]);
    }
    const setName = said(set.members.find((m) => m.name === 'Name')?.slots?.[2]);
    const sameCrs = setName !== null ? setName === finalCrsName : sourceCrsName === finalCrsName;
    if (!sameCrs) return reference;
    const kept = new Map(reference);
    for (const [attr] of CRS_DETAILS) if (kept.get(attr) === '$' && !crsEdited.has(attr)) kept.delete(attr);
    return kept;
  };

  // Before anything is rewritten: a value in another form (IfcPropertyListValue, ...) holds more than one value could keep.
  if (sets.some((set) => (set.key === used.crs || used.operation.includes(set.key)) && !canTake(set, wantedFor(set)))) {
    return leave(present, 'georefSetsNotRewritable');
  }

  if (sets.some((set) => {
    if (set.key !== used.crs && !used.operation.includes(set.key)) return false;
    const wanted = wantedFor(set);
    return set.members.some(({ name, slots }) => name !== null && wanted.has(name) && !slotUnset(slots?.[3]));
  })) return leave(present, 'georefSetsExplicitUnit');

  // The set that takes a value neither operation set has yet: the plain one, which readers prefer. A set in another
  // unit does not complete it (`propertySetsShareLengthUnit` in `@ifc-lite/parser`).
  const [home] = used.operation.slice(-1);
  const homeFactors = home && factors.get(first.get(home)!);
  const stated = new Set(used.operation.map((key) => first.get(key)!)
    .filter((set) => factors.get(set)?.offsets === homeFactors?.offsets && factors.get(set)?.scale === homeFactors?.scale)
    .flatMap((set) => set.members.map(({ name }) => name)));
  if (used.crs) stated.add('TargetCRS');
  let others = false;
  const retainedMembers = new Set<number>();
  for (const set of sets) {
    const lead = first.get(set.key)!;
    if (set.key !== used.crs && !used.operation.includes(set.key)) continue;
    if (set !== lead && !sameValues(set, lead)) { others = true; continue; }
    const setWanted = wantedFor(set);
    const rewrittenMembers = set.key === used.crs
      ? rewriteSet(pass, ctx, set, setWanted, [...setWanted.keys()].filter((name) => !set.members.some((m) => m.name === name)))
      : rewriteSet(pass, ctx, set, setWanted, set.key === home ? [...setWanted.keys()].filter((name) => !stated.has(name)) : []);
    for (const id of rewrittenMembers) retainedMembers.add(id);
  }
  // The source pass skips these rewritten containers. Keep the source atoms
  // their replacement lines still name, after every rewrite has nominated its omissions.
  for (const id of retainedMembers) pass.skipPropertySetIds.delete(id);
  if (others) leave(present, 'georefSetsOtherCopies');
}

interface SetFactors { offsets: number; scale: number }

/**
 * What the conversion's offsets and Scale are multiplied by to say the same in the operation set `setId`; null when a
 * unit it takes cannot be read. The CRS set names the map unit (`named`); without one the offsets have to be in the
 * length unit of the set's own project, which may not be the project the conversion belongs to (#14634).
 */
function setFactors(
  pass: ExportPass, ctx: PropertySetContext, sourceCrs: number | null, setId: number | undefined,
  mapUnit: 'project' | { metres: number } | null, named: boolean,
): SetFactors | null {
  const conversionProject = lengthUnitProject(pass, ctx, contextProject(pass, ctx, sourceCrs));
  const setProject = setId === undefined ? conversionProject : lengthUnitProject(pass, ctx, propertySetProject(pass, ctx, setId));
  if (setProject === conversionProject) {
    if (named || mapUnit === 'project') return { offsets: 1, scale: 1 };
    const project = projectLengthUnit(pass, ctx, setProject);
    const factor = mapUnit && project ? mapUnit.metres / project.metres : null;
    return factor === null ? null : { offsets: factor, scale: factor };
  }
  const [from, to] = [projectLengthUnit(pass, ctx, conversionProject), projectLengthUnit(pass, ctx, setProject)];
  if (!mapUnit || !from || !to) return null;
  // The set says the offsets in the same unit as the record, and Scale for its own project's unit.
  if (named && mapUnit !== 'project') return { offsets: 1, scale: to.metres / from.metres };
  const written = mapUnit === 'project' ? from.metres : mapUnit.metres;
  return { offsets: written / to.metres, scale: written / from.metres };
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

/** The properties of a set line, or null when its list is no list of references (a `#id` in a comment is none). */
function readMembers(pass: ExportPass, ctx: PropertySetContext, line: string): Member[] | null {
  const list = readStepSlots(line)?.slots[4];
  const items = slotUnset(list) ? [] : listItems(list);
  if (!items) return null;
  const members: Member[] = [];
  for (const item of items) {
    const id = slotRef(item);
    if (id === null) return null;
    if (pass.effective.isDeleted(id)) continue;
    const source = memberLine(ctx, id);
    const record = source === null ? null : readStepSlots(source);
    members.push({ id, type: record?.type ?? null, slots: record?.slots ?? null, name: record ? stepString(record.slots[0]) : null });
  }
  return members;
}

/** Whether every member can be read, and each one `wanted` names is the single value a rewrite writes. */
const canTake = (set: SetRecord, wanted: Wanted): boolean => set.members.every(({ type, name, slots }) =>
  type !== null && (name === null || !wanted.has(name) || (type === 'IFCPROPERTYSINGLEVALUE' && slots?.length === 4)));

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

/** The conversion's numbers as property values, times {@link setFactors} (1 keeps every token as it is). */
function conversionValues(slots: readonly string[], { offsets, scale }: SetFactors): Wanted {
  const value = (measure: string, slot: string | undefined, by: number, unset = '$') => {
    const number = slot === undefined ? NaN : parseStepNumber(slot);
    if (!Number.isFinite(number)) return unset;
    return `${measure}(${by === 1 ? slot!.trim() : toStepReal(number * by)})`;
  };
  return new Map([
    ...OFFSETS.map((name, i) => [name, value('IFCLENGTHMEASURE', slots[2 + i], offsets)] as const),
    // An absent Scale is 1, which a change of unit makes a number of its own.
    ...RATIOS.map((name, i) => [name, name === 'Scale'
      ? value('IFCREAL', slots[5 + i], scale, scale === 1 ? '$' : `IFCREAL(${toStepReal(scale)})`)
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
function rewriteSet(pass: ExportPass, ctx: PropertySetContext, set: SetRecord, wanted: Wanted, missing: readonly string[]): number[] {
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
  if (line === null) return [];
  // The set's own line leaves the source pass and is written here instead; a replaced property goes with it unless another set lists it.
  pass.skipPropertySetIds.add(set.id);
  for (const id of replaced) pass.skipPropertySetIds.add(id);
  pass.newGeorefLines.push(...lines, line);
  return ids;
}
