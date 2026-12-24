/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tells the user when one file holds projects in different units (#14566).
 *
 * IFC allows only one project, but a merge keeps models in different units
 * apart as several. The geometry engine draws each object in the units of its
 * own project (#14634). Read-only streaming still draws the whole file in one
 * unit, that of the first project it finds near the start or the end, and some
 * readers and the editing tools know the first project's only.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import {
  projectUnitsInFile, sameUnit, UNDECLARED_UNITS, type DrawnUnitKind, type ProjectDrawnUnits, type ProjectUnit,
} from '../../../../../packages/create/src/in-store/project-units-in-file.js';
import type { TranslationKey, TranslationParameters } from '../../i18n/index.js';

export type { ProjectDrawnUnits, ProjectUnit } from '../../../../../packages/create/src/in-store/project-units-in-file.js';

const SI = { length: 'm', angle: 'rad' } as const;

export interface MixedProjectUnits {
  kind: DrawnUnitKind;
  /** Each different unit once, the first project's first; `null` for one that cannot be read. */
  units: (string | null)[];
  /** Read-only streaming: the one unit the whole file is drawn in. */
  drawn?: string;
}

/**
 * The kinds of unit in which the projects, given in file order, differ from
 * each other. `drawnIn` is what a streamed file is drawn in as a whole. A
 * project that declares no unit says nothing about its values, so a later one
 * does not count; the first one counts as drawn, or as metres and radians.
 */
export function findMixedProjectUnits(
  projects: readonly ProjectDrawnUnits[], drawnIn?: Record<DrawnUnitKind, NonNullable<ProjectUnit>>,
): MixedProjectUnits[] {
  if (projects.length < 2) return [];
  return (['length', 'angle'] as const).flatMap((kind) => {
    const declared = projects.map((project) => project[kind]);
    const scale = (drawnIn ?? UNDECLARED_UNITS)[kind];
    // Named as a project names it, if one of them has it.
    const drawn = declared.find((unit) => sameUnit(kind, unit, scale)) ?? scale;
    const distinct: ProjectUnit[] = [];
    for (const unit of [declared[0] === undefined ? drawn : declared[0], ...declared.slice(1)]) {
      if (unit !== undefined && !distinct.some((seen) => sameUnit(kind, seen, unit))) distinct.push(unit);
    }
    if (distinct.length < 2) return [];
    // A foot and a US survey foot share a symbol: only the factor tells them apart.
    const label = (unit: NonNullable<ProjectUnit>) => distinct.filter((other) => other?.symbol === unit.symbol).length > 1
      ? `${unit.symbol} (${Number(unit.siScale.toPrecision(7))} ${SI[kind]})` : unit.symbol;
    return [{ kind, units: distinct.map((unit) => unit ? label(unit) : null), ...(drawnIn && { drawn: label(drawn) }) }];
  });
}

/** A parsed store's mixed units. Empty for one project, and for a store that kept no source to read units from. */
export function mixedProjectUnitsOf(store: Pick<IfcDataStore, 'source' | 'entityIndex'> | null | undefined): MixedProjectUnits[] {
  return findMixedProjectUnits(projectUnitsInFile(store).map(({ units }) => units));
}

/** One message per kind of unit, for the load notice and the load report alike. */
export function mixedProjectUnitMessages(
  t: (key: TranslationKey, params?: TranslationParameters) => string,
  name: string,
  mixed: readonly MixedProjectUnits[] | undefined,
): string[] {
  return (mixed ?? []).map(({ kind, units, drawn }) => {
    const labels = units.map((unit) => unit ?? t('loadReportPanel.unreadableUnit'));
    const params = { name, units: labels.join(', ') };
    if (drawn !== undefined) {
      return t(kind === 'length' ? 'loadReportPanel.streamedMixedLengthUnits' : 'loadReportPanel.streamedMixedAngleUnits',
        { ...params, drawn });
    }
    // The engine assumes a unit for that project then, so there is none to name.
    if (units[0] === null) return t('loadReportPanel.mixedUnitsFirstUnreadable', params);
    return t(kind === 'length' ? 'loadReportPanel.mixedLengthUnits' : 'loadReportPanel.mixedAngleUnits',
      { ...params, first: labels[0]! });
  });
}
