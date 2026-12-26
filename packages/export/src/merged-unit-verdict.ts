/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether a later model can give up its `IfcUnitAssignment` for the first
 * model's. The Rust twin is `rust/export/src/merged/units.rs`; both are held to
 * `rust/export/tests/fixtures/merged_unit_verdict_vectors.json`.
 */

import { unitScalesEqual } from './merged-context.js';
import type { DeclaredUnit, DeclaredUnits } from './merged-declared-units.js';
import type { ModelMode } from './merged-exporter-types.js';
import type { ValueUnit } from './merged-unit-values.js';

/** The compared project units, in the order warnings name them. */
const COMPARED_UNITS = ['length', 'plane angle', 'area', 'volume'] as const;
export type ComparedUnit = (typeof COMPARED_UNITS)[number];

/** Files round a conversion factor: a degree as 1.745E-2, a cubic inch as 1.639E-05. The nearest units, degree and gon, are 10 % apart. */
const DECLARED_SCALE_TOLERANCE = 1e-3;

/** What an undeclared unit is read as: a coherent SI unit (rad, m², m³, kg). */
const SI: DeclaredUnit = { scale: 1, name: '' };

/** A project's declared units and its length unit in metres. */
export interface UnitSource {
  units: DeclaredUnits;
  length: number;
}

/** Whether two units are one. Two without a readable scale are when both records give the same name. */
function agree(a: DeclaredUnit = SI, b: DeclaredUnit = SI): boolean {
  if (Number.isNaN(a.scale) && Number.isNaN(b.scale)) return a.name !== '' && a.name === b.name;
  return unitScalesEqual(a.scale, b.scale, DECLARED_SCALE_TOLERANCE);
}

/** What an undeclared area or volume unit follows: the square or cube of a project's declared length unit (#14995); unitless projects and other kinds stay SI. */
function effectiveUnit(project: UnitSource, unitType: ValueUnit): DeclaredUnit {
  const declared = project.units.get(unitType);
  if (declared) return declared;
  const length = project.units.get('LENGTHUNIT');
  const readable = (scale: number) => (Number.isFinite(scale) && scale > 0 ? scale : Number.NaN);
  if (length && unitType === 'AREAUNIT') {
    return { scale: readable(length.scale ** 2), name: length.name ? `${length.name}\u00B2` : '' };
  }
  if (length && unitType === 'VOLUMEUNIT') {
    return { scale: readable(length.scale ** 3), name: length.name ? `${length.name}\u00B3` : '' };
  }
  return SI;
}

/**
 * The compared units in which a project of the `later` model differs from `first`. Area and volume are
 * compared only between models of one length unit, since a differing length
 * already decides. The other units count only if the later model `holds` a value
 * in them: without one nothing can be misread, and the first model's own values
 * keep their unit.
 */
export function differingUnits(later: readonly UnitSource[], first: UnitSource, holds: (unitType: ValueUnit) => boolean): ComparedUnit[] {
  const differ = (project: UnitSource, unitType: ValueUnit) =>
    !agree(effectiveUnit(project, unitType), effectiveUnit(first, unitType)) && holds(unitType);
  const sameLength = later.every(project => unitScalesEqual(project.length, first.length));
  const differing: ComparedUnit[] = [];
  if (!sameLength) differing.push('length');
  if (later.some(project => differ(project, 'PLANEANGLEUNIT'))) differing.push('plane angle');
  if (sameLength && later.some(project => differ(project, 'AREAUNIT'))) differing.push('area');
  if (sameLength && later.some(project => differ(project, 'VOLUMEUNIT'))) differing.push('volume');
  return differing;
}

/** Decided by {@link differingUnits}, or no one unit. */
const NOT_DROPPED = new Set(['LENGTHUNIT', 'PLANEANGLEUNIT', 'AREAUNIT', 'VOLUMEUNIT', 'USERDEFINED']);
/** `normalize` converts these with a model's lengths. */
const PROFILE_UNITS = new Set(['MASSPERLENGTHUNIT', 'MOMENTOFINERTIAUNIT', 'SECTIONMODULUSUNIT', 'WARPINGCONSTANTUNIT']);

/**
 * The other unit types in which a merged `later` differs from `first`, sorted.
 * No value in them is converted, so the merge only warns.
 */
export function droppedUnits(later: DeclaredUnits, first: DeclaredUnits, normalized: boolean): string[] {
  return [...new Set([...later.keys(), ...first.keys()])].filter(unitType => {
    if (NOT_DROPPED.has(unitType) || (normalized && PROFILE_UNITS.has(unitType))) return false;
    // A currency or a named unit has no SI unit that a silent model could mean.
    if (!later.has(unitType) && Number.isNaN(first.get(unitType)!.scale)) return false;
    return !agree(later.get(unitType), first.get(unitType));
  }).sort();
}

/** What the later models' units come to: the ones kept apart, and the ones merged without their other units. */
export class UnitWarnings {
  federatedCount = 0;
  /** An already merged model can bring several. */
  private federatedProjects = 0;
  private droppedCount = 0;
  private readonly federated = new Set<ComparedUnit>();
  private readonly dropped = new Set<string>();

  note(mode: ModelMode): void {
    if (!mode.compatible) {
      this.federatedCount++;
      this.federatedProjects += mode.projects ?? 1;
    } else if (mode.dropped?.length) this.droppedCount++;
    for (const unit of mode.differing ?? []) this.federated.add(unit);
    for (const unitType of mode.dropped ?? []) this.dropped.add(unitType);
  }

  warnings(): string[] {
    const warnings: string[] = [];
    if (this.federatedCount > 0) warnings.push(this.federatedWarning());
    if (this.droppedCount > 0) {
      warnings.push(`${this.droppedCount} model(s) were merged into the first model's project although these units differ: ` +
        `${[...this.dropped].sort().join(', ')}. The merge does not convert them, so the values are now read in the first model's units.`);
    }
    return warnings;
  }

  private federatedWarning(): string {
    const units = COMPARED_UNITS.filter(unit => this.federated.has(unit)).join(', ');
    const advice = this.federated.has('plane angle')
      ? `unitReconciliation:'normalize' does not convert angles, so it keeps a model with another plane angle unit ` +
        `apart too. Export that model again in the first model's angle unit to merge it into one project.`
      : `Pass unitReconciliation:'normalize' to rescale them into one ` +
        `single-unit project when dimensional unit scales can be resolved, or 'assume-shared' when units are already normalised.`;
    return `${this.federatedCount} model(s) had ${units} units differing from the first model and were ` +
      `federated as separate IfcProject roots, each with its own units. The output ` +
      `therefore contains ${this.federatedProjects + 1} IfcProject instances, which intentionally relaxes ` +
      `the IfcSingleProjectInstance rule (SIZEOF(IfcProject) <= 1). Some viewers ` +
      `only show the first project, or read every project in its units. ${advice}`;
  }
}
