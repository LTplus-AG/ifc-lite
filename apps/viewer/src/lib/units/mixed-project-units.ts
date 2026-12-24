/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tells the user when one file holds projects in different units (#14566).
 *
 * The geometry engine has one length and one angle scale per file and takes
 * both from the first `IfcProject`. IFC allows only one project, but a merge
 * keeps models in different units apart as several, so everything outside the
 * first project is then drawn at the wrong size or with the wrong arcs.
 */

import { extractProjectUnits, type IfcDataStore, type ProjectUnits } from '@ifc-lite/parser';
import type { TranslationKey, TranslationParameters } from '../../i18n/index.js';

/** The two units the drawing depends on. */
export type DrawnUnitKind = 'length' | 'angle';

/** A project's unit: `undefined` declares none, `null` declares one that cannot be read. */
export type ProjectUnit = { symbol: string; siScale: number } | null | undefined;
export type ProjectDrawnUnits = Record<DrawnUnitKind, ProjectUnit>;

export interface MixedProjectUnits {
  kind: DrawnUnitKind;
  /** Each different unit once, the first project's first: the drawn one, unless it is unreadable (`null`). */
  units: (string | null)[];
}

const KINDS = {
  // Tight enough to tell a US survey foot from a foot (2e-6 apart).
  length: { measure: 'LENGTHMEASURE', unitType: 'LENGTHUNIT', si: 'm', tolerance: 1e-6 },
  // Files round the degree, some to 1.745E-2.
  angle: { measure: 'PLANEANGLEMEASURE', unitType: 'PLANEANGLEUNIT', si: 'rad', tolerance: 1e-3 },
} as const;

const sameUnit = (a: ProjectUnit, b: ProjectUnit, tolerance: number): boolean =>
  a && b ? Math.abs(a.siScale - b.siScale) <= tolerance * Math.max(a.siScale, b.siScale) : a === b;

/**
 * The kinds of unit in which any project differs from the first one, whose
 * units the whole file is drawn in. `undeclared` is what the reader draws in
 * when the first project declares no unit. A later project that declares none
 * says nothing about its values, so it does not count.
 */
export function findMixedProjectUnits(
  projects: readonly ProjectDrawnUnits[],
  undeclared: Record<DrawnUnitKind, NonNullable<ProjectUnit>> = {
    length: { symbol: 'm', siScale: 1 }, angle: { symbol: 'rad', siScale: 1 },
  },
): MixedProjectUnits[] {
  if (projects.length < 2) return [];
  return (['length', 'angle'] as const).flatMap((kind) => {
    const first = projects[0]![kind];
    const { tolerance, si } = KINDS[kind];
    const distinct: ProjectUnit[] = [first === undefined ? undeclared[kind] : first];
    for (const project of projects.slice(1)) {
      const unit = project[kind];
      if (unit !== undefined && !distinct.some((seen) => sameUnit(seen, unit, tolerance))) distinct.push(unit);
    }
    if (distinct.length < 2) return [];
    // A foot and a US survey foot share a symbol: only the factor tells them apart.
    const label = (unit: ProjectUnit) => !unit ? null
      : distinct.filter((other) => other?.symbol === unit.symbol).length > 1
        ? `${unit.symbol} (${Number(unit.siScale.toPrecision(7))} ${si})` : unit.symbol;
    return [{ kind, units: distinct.map(label) }];
  });
}

function drawnUnit(units: ProjectUnits, kind: DrawnUnitKind): ProjectUnit {
  const { measure, unitType } = KINDS[kind];
  const declared = units.resolvedForUnitType(unitType);
  if (declared) return declared;
  // The measure falls back to SI only for an undeclared unit, never for an unreadable one.
  return units.unitForMeasure(measure) === null ? null : undefined;
}

/** A parsed store's mixed units. Empty for one project, and for a store that kept no source to read units from. */
export function mixedProjectUnitsOf(store: Pick<IfcDataStore, 'source' | 'entityIndex'> | null | undefined): MixedProjectUnits[] {
  // @raw-entity-enumeration-ok the file's own IfcProjects decide which units the engine drew it in
  const projectIds = store?.entityIndex?.byType.get('IFCPROJECT') ?? [];
  if (!store || projectIds.length < 2 || !store.source?.length) return [];
  // The engine takes the first project in the file, whatever order the index lists them in.
  // @raw-entity-enumeration-ok the position of a parsed IfcProject in the file
  const at = (id: number) => store.entityIndex.byId.get(id)?.byteOffset ?? 0;
  return findMixedProjectUnits([...projectIds].sort((a, b) => at(a) - at(b)).map((id) => {
    const units = extractProjectUnits(store.source, store.entityIndex, id);
    return { length: drawnUnit(units, 'length'), angle: drawnUnit(units, 'angle') };
  }));
}

/** One message per kind of unit, for the load notice and the load report alike. */
export function mixedProjectUnitMessages(
  t: (key: TranslationKey, params?: TranslationParameters) => string,
  name: string,
  mixed: readonly MixedProjectUnits[] | undefined,
): string[] {
  return (mixed ?? []).map(({ kind, units }) => {
    const labels = units.map((unit) => unit ?? t('loadReportPanel.unreadableUnit'));
    const params = { name, units: labels.join(', ') };
    // The engine falls back to a unit of its own then, so no unit is named as the drawn one.
    if (units[0] === null) return t('loadReportPanel.mixedUnitsFirstUnreadable', params);
    return t(kind === 'length' ? 'loadReportPanel.mixedLengthUnits' : 'loadReportPanel.mixedAngleUnits',
      { ...params, first: labels[0]! });
  });
}
