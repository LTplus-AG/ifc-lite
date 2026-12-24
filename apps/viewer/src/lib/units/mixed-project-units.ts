/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tells the user when one file holds projects in different units (#14566).
 *
 * IFC allows only one project, but a merge keeps models in different units
 * apart as several. The geometry engine draws each object in the units of its
 * own project (#14634). Read-only streaming still draws the whole file in the
 * first project's, and some readers and the editing tools know no other either.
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
  /** Each different unit once, the first project's first. `null` = unreadable. */
  units: (string | null)[];
  /** Read-only streaming: everything is drawn in the first project's unit. */
  streamed?: true;
}

/**
 * The kinds of unit in which any project differs from the first one.
 * `undeclared` is what the reader draws in when the first project declares no
 * unit. A later project that declares none says nothing about its values, so
 * it does not count.
 */
export function findMixedProjectUnits(
  projects: readonly ProjectDrawnUnits[],
  undeclared: Record<DrawnUnitKind, NonNullable<ProjectUnit>> = UNDECLARED_UNITS,
): MixedProjectUnits[] {
  if (projects.length < 2) return [];
  return (['length', 'angle'] as const).flatMap((kind) => {
    const first = projects[0]![kind];
    const distinct: ProjectUnit[] = [first === undefined ? undeclared[kind] : first];
    for (const project of projects.slice(1)) {
      const unit = project[kind];
      if (unit !== undefined && !distinct.some((seen) => sameUnit(kind, seen, unit))) distinct.push(unit);
    }
    if (distinct.length < 2) return [];
    // A foot and a US survey foot share a symbol: only the factor tells them apart.
    const label = (unit: ProjectUnit) => !unit ? null
      : distinct.filter((other) => other?.symbol === unit.symbol).length > 1
        ? `${unit.symbol} (${Number(unit.siScale.toPrecision(7))} ${SI[kind]})` : unit.symbol;
    return [{ kind, units: distinct.map(label) }];
  });
}

/** A parsed store's mixed units. Empty for one project, and for a store that kept no source to read units from. */
export function mixedProjectUnitsOf(store: Pick<IfcDataStore, 'source' | 'entityIndex'> | null | undefined): MixedProjectUnits[] {
  return findMixedProjectUnits(projectUnitsInFile(store).map(({ units }) => units));
}

/** One sentence pair per kind of unit, for the load notice and the load report alike. */
export function mixedProjectUnitMessages(
  t: (key: TranslationKey, params?: TranslationParameters) => string,
  name: string,
  mixed: readonly MixedProjectUnits[] | undefined,
): string[] {
  return (mixed ?? []).map(({ kind, units, streamed }) => {
    const labels = units.map((unit) => unit ?? t('loadReportPanel.unreadableUnit'));
    const key = streamed
      ? (kind === 'length' ? 'loadReportPanel.streamedMixedLengthUnits' : 'loadReportPanel.streamedMixedAngleUnits')
      : (kind === 'length' ? 'loadReportPanel.mixedLengthUnits' : 'loadReportPanel.mixedAngleUnits');
    return t(key, { name, units: labels.join(', '), first: labels[0]! });
  });
}
