/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a deleted IfcProject leaves behind in another length unit (#16082).
 *
 * The numbers of a file are in the length unit of a project. When a session deletes that project, its elements and its
 * map conversion stay in the file, and readers take them in the unit of a project that is left. Nothing is rescaled, so
 * the save says how far off they are. The Rust twin is `step_log/deleted_project.rs`.
 */

import { RelationshipType } from '@ifc-lite/data';
import {
  contextOwnerProject, georefPsetKey, projectLengthUnitScale, propertySetOwnerProject, resolveOwningIfcProjectId,
} from '@ifc-lite/parser';
import { getProductTypes } from './entity-type-sets.js';
import { reportWarning } from './export-warning-details.js';
import type { ExportPass } from './step-exporter.js';
import {
  contextProject, declaredLengthUnit, finalRecord, isLengthUnitEdited, objectProjects, propertySetProject, sourceRecord,
} from './step-georef-set-units.js';
import { getPropertySetName, type PropertySetContext } from './step-property-set-readers.js';

/** Metres per unit, `null` when it cannot be read, and the project that declares it: the first one for those that declare none. */
interface ReadIn { project: number | undefined; metres: number | null }

const SYMBOLS: ReadonlyArray<readonly [metres: number, symbol: string]> = [
  [1, 'm'], [0.001, 'mm'], [0.01, 'cm'], [0.1, 'dm'], [1000, 'km'], [0.3048, 'ft'], [0.0254, 'in'],
];

const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(a, b);
/** Six significant digits without an exponent, or nine where six would say 1: the two feet differ in the sixth decimal. */
function short(value: number): string {
  const digits = (maximumSignificantDigits: number): string => value.toLocaleString('en-US', { maximumSignificantDigits, useGrouping: false });
  return digits(6) === '1' ? digits(9) : digits(6);
}
const symbolOf = (metres: number): string => SYMBOLS.find(([unit]) => same(unit, metres))?.[1] ?? `${short(metres)} m`;

/** Warns for each deleted project in whose unit elements or a map conversion stay that are now read in another one. */
export function warnAboutDeletedProjects(pass: ExportPass, ctx: PropertySetContext): void {
  const { entityIndex, relationships, source } = ctx.dataStore;
  // @raw-entity-enumeration-ok the projects of the opened file, compared with the live ones below
  const inFile = entityIndex.byType.get('IFCPROJECT') ?? [];
  const live = pass.effective.byType.get('IFCPROJECT') ?? [];
  if (!source?.length || inFile.every((id) => live.includes(id))) return;

  const before = memo((project: number): ReadIn => {
    const own = projectLengthUnitScale(ctx.dataStore, project);
    if (own !== undefined) return { project, metres: own };
    // Without any stated unit, readers take metres.
    return project === inFile[0] ? { project, metres: 1 } : before(inFile[0]);
  });
  const now = memo((project: number | undefined): ReadIn => {
    const declared = declaredLengthUnit(pass, ctx, project);
    if (declared) return { project, metres: declared.metres };
    // A unit this export cannot rewrite may still be one readers can follow, as long as the session left it as it was.
    if (declared === null) return { project, metres: isLengthUnitEdited(pass, ctx, project!) ? null : projectLengthUnitScale(ctx.dataStore, project!) ?? null };
    return project === live[0] ? { project, metres: 1 } : now(live[0]);
  });

  const groups = new Map<string, { deleted: number; from: number | null; to: number | null; elements: number; conversions: number }>();
  const note = (kind: 'elements' | 'conversions', owner: number | undefined, reader: number | undefined): void => {
    const { project, metres: from } = before(owner ?? inFile[0]);
    // Their own project, or the one that gave it its unit.
    const deleted = [owner, project].find((id) => id !== undefined && !live.includes(id));
    if (deleted === undefined) return;
    const to = now(reader ?? live[0]).metres;
    if (from !== null && to !== null && same(from, to)) return;
    const key = `${deleted} ${to === null ? '' : symbolOf(to)}`;
    const group = groups.get(key) ?? { deleted, from, to, elements: 0, conversions: 0 };
    group[kind]++;
    groups.set(key, group);
  };

  const readerOf = objectProjects(pass, ctx, live);
  const products = getProductTypes();
  // @raw-entity-enumeration-ok the elements of the opened file: their numbers are in the unit of its projects
  for (const [type, ids] of entityIndex.byType) {
    if (!products.has(type)) continue;
    for (const id of ids) if (pass.willBeEmitted(id)) note('elements', resolveOwningIfcProjectId(entityIndex, relationships, id), readerOf(id));
  }
  for (const [owner, reader] of conversionsLeft(pass, ctx)) note('conversions', owner, reader);

  // The lines stand in the order of the projects, whatever record of theirs came first.
  const ordered = [...groups].sort(([a, one], [b, other]) => one.deleted - other.deleted || (a < b ? -1 : 1));
  for (const [, { deleted, from, to, elements, conversions }] of ordered) {
    // @raw-entity-enumeration-ok the deleted project is only in the opened file; the line names it as it stands there
    const name = ctx.entityExtractor?.extractEntity(entityIndex.byId.get(deleted)!)?.attributes[2];
    const project = `#${deleted}${typeof name === 'string' && name ? ` "${name}"` : ''}`;
    if (from === null || to === null) {
      if (elements > 0) reportWarning(pass, 'deletedProjectUnknownUnit', { project, total: elements });
      if (conversions > 0) reportWarning(pass, 'deletedProjectMapUnknownUnit', { project });
      continue;
    }
    const units = { project, unit: symbolOf(from), readIn: symbolOf(to), factor: short(to / from) };
    if (elements > 0) reportWarning(pass, 'deletedProjectElements', { ...units, total: elements });
    if (conversions > 0) reportWarning(pass, 'deletedProjectMap', units);
  }
}

/** The project each map conversion of the file was in, and the one it is now read in. Property sets count only without a record. */
function conversionsLeft(pass: ExportPass, ctx: PropertySetContext): Array<[owner: number | undefined, reader: number | undefined]> {
  const { dataStore } = ctx;
  const left = (type: string): number[] => (pass.effective.byType.get(type) ?? []).filter((id) => pass.willBeEmitted(id));
  const records = ['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED'].flatMap(left);
  if (records.length > 0) {
    return records.filter((id) => !pass.isOverlayCreated(id)).map((id) => {
      // @raw-entity-enumeration-ok which context the opened file names, beside the one that is written
      const ref = dataStore.entityIndex.byId.get(id);
      const context = ref && ctx.entityExtractor?.extractEntity(ref)?.attributes[0];
      const written = finalRecord(pass, ctx, id)?.attributes[0];
      return [typeof context === 'number' ? contextOwnerProject(dataStore, context) : undefined, contextProject(pass, ctx, typeof written === 'number' ? written : null)];
    });
  }
  if (pass.newGeorefLines.some((line) => line.includes('=IFCMAPCONVERSION'))) return [];
  const operation = (name: string | null): string | undefined =>
    ['mapConversion', 'mapConversionScaled'].find((key) => key === georefPsetKey(name ?? undefined));
  const sets = left('IFCPROPERTYSET').filter((id) => !pass.isOverlayCreated(id) && operation(getPropertySetName(ctx, id)));
  const kept = sets.filter((id) => !pass.skipPropertySetIds.has(id));
  const replaced = sets.filter((id) => pass.skipPropertySetIds.has(id));
  // A set the session edited is written anew for the object that has it in the file, and its other values are still in
  // the unit of the file. One the session gave to an object has no values from the file.
  const has = (object: number, set: number): boolean =>
    dataStore.relationships.getRelated(object, RelationshipType.DefinesByProperties, 'inverse').includes(set)
    // HasPropertySets of a type
    || [sourceRecord(ctx, object)?.attributes[5]].flat().includes(set);
  const edited = replaced.length === 0 ? [] : pass.newPropertySets.filter(({ entityId, psets }) => replaced.some((set) =>
    psets.some(({ name }) => operation(name) === operation(getPropertySetName(ctx, set))) && has(entityId, set)));
  const live = pass.effective.byType.get('IFCPROJECT') ?? [];
  const readerOf = objectProjects(pass, ctx, live);
  return [
    ...kept.map((id): [number | undefined, number | undefined] => [propertySetOwnerProject(dataStore, id), propertySetProject(pass, ctx, id)]),
    ...edited.map(({ entityId }): [number | undefined, number | undefined] => [
      live.includes(entityId) ? entityId : resolveOwningIfcProjectId(dataStore.entityIndex, dataStore.relationships, entityId), readerOf(entityId),
    ]),
  ];
}

function memo<K, V>(read: (key: K) => V): (key: K) => V {
  const known = new Map<K, V>();
  return (key) => {
    if (!known.has(key)) known.set(key, read(key));
    return known.get(key)!;
  };
}
