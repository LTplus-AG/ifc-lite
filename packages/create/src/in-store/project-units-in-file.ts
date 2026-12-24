/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The units the projects of one file declare for what its shapes are written
 * in (#14566, #14634).
 *
 * IFC allows only one `IfcProject`, but a merge keeps models in different
 * units apart as several. The geometry engine draws each object in the units
 * of its own project; the editing tools convert with the first project's only,
 * so they need to know which projects that is wrong for.
 */

import { extractProjectUnits, type IfcDataStore, type ProjectUnits } from '@ifc-lite/parser';

/** The two units a shape depends on. */
export type DrawnUnitKind = 'length' | 'angle';

/** A project's unit: `undefined` declares none, `null` declares one that cannot be read. */
export type ProjectUnit = { symbol: string; siScale: number } | null | undefined;
export type ProjectDrawnUnits = Record<DrawnUnitKind, ProjectUnit>;

/** What a file whose first project declares no unit is read in. */
export const UNDECLARED_UNITS: Record<DrawnUnitKind, NonNullable<ProjectUnit>> = {
  length: { symbol: 'm', siScale: 1 }, angle: { symbol: 'rad', siScale: 1 },
};

const KINDS = {
  // Tight enough to tell a US survey foot from a foot (2e-6 apart).
  length: { measure: 'LENGTHMEASURE', unitType: 'LENGTHUNIT', tolerance: 1e-6 },
  // Files round the degree, some to 1.745E-2.
  angle: { measure: 'PLANEANGLEMEASURE', unitType: 'PLANEANGLEUNIT', tolerance: 1e-3 },
} as const;

export function sameUnit(kind: DrawnUnitKind, a: ProjectUnit, b: ProjectUnit): boolean {
  return a && b ? Math.abs(a.siScale - b.siScale) <= KINDS[kind].tolerance * Math.max(a.siScale, b.siScale) : a === b;
}

function drawnUnit(units: ProjectUnits, kind: DrawnUnitKind): ProjectUnit {
  const { measure, unitType } = KINDS[kind];
  const declared = units.resolvedForUnitType(unitType);
  if (declared) return declared;
  // The measure falls back to SI only for an undeclared unit, never for an unreadable one.
  return units.unitForMeasure(measure) === null ? null : undefined;
}

type UnitStore = Pick<IfcDataStore, 'source' | 'entityIndex'>;

/** The file's projects in file order. Empty for one project, and for a store that kept no source to read units from. */
export function projectUnitsInFile(store: UnitStore | null | undefined): { id: number; units: ProjectDrawnUnits }[] {
  // @raw-entity-enumeration-ok the file's own IfcProjects decide which units the engine drew it in
  const projectIds = store?.entityIndex?.byType.get('IFCPROJECT') ?? [];
  if (!store || projectIds.length < 2 || !store.source?.length) return [];
  // The engine takes the first project in the file, whatever order the index lists them in.
  // @raw-entity-enumeration-ok the position of a parsed IfcProject in the file
  const at = (id: number) => store.entityIndex.byId.get(id)?.byteOffset ?? 0;
  return [...projectIds].sort((a, b) => at(a) - at(b)).map((id) => {
    const units = extractProjectUnits(store.source, store.entityIndex, id);
    return { id, units: { length: drawnUnit(units, 'length'), angle: drawnUnit(units, 'angle') } };
  });
}

const cache = new WeakMap<UnitStore, ReadonlySet<number>>();

/**
 * The projects with a length or angle unit other than the first project's. A
 * project that declares none says nothing about its values, so it is left out.
 */
export function projectsInOtherUnits(store: UnitStore): ReadonlySet<number> {
  let others = cache.get(store);
  if (!others) {
    const [first, ...later] = projectUnitsInFile(store);
    const differs = (units: ProjectDrawnUnits, kind: DrawnUnitKind) => units[kind] !== undefined
      && !sameUnit(kind, first!.units[kind] === undefined ? UNDECLARED_UNITS[kind] : first!.units[kind], units[kind]);
    others = new Set(later.filter(({ units }) => differs(units, 'length') || differs(units, 'angle')).map(({ id }) => id));
    cache.set(store, others);
  }
  return others;
}
