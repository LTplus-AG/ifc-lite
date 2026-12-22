/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether a later model can give up its `IfcUnitAssignment` for the first
 * model's. The Rust twin is `differing_units` in `rust/export/src/merged/units.rs`;
 * both read `rust/export/tests/fixtures/merged_unit_verdict_vectors.json`.
 */

import type { ProjectUnits } from '@ifc-lite/parser';
import { unitScalesEqual } from './merged-context.js';
import type { ModelMode } from './merged-exporter-types.js';
import { declaredScale } from './merged-profile-units.js';

/** The compared project units, in the order warnings name them. */
const COMPARED_UNITS = ['length', 'plane angle', 'area', 'volume'] as const;
export type ComparedUnit = (typeof COMPARED_UNITS)[number];

/** A model's project units and its length unit in metres. */
export interface UnitSource {
  units: ProjectUnits | undefined;
  length: number;
}

/**
 * The units in which `later` differs from `first`. A declared unit whose scale
 * cannot be resolved agrees with none. An undeclared plane angle unit is the
 * radian; an undeclared area or volume unit agrees with any. Area and volume
 * are compared only between models of one length unit, since a differing length
 * already decides.
 */
export function differingUnits(later: UnitSource, first: UnitSource): ComparedUnit[] {
  const agrees = (unitType: string, measure: string, undeclared?: number) => {
    const [a, b] = [later, first].map(({ units }) => declaredScale(units, unitType, measure) ?? undeclared);
    return a === undefined || b === undefined || unitScalesEqual(a, b);
  };
  const differing: ComparedUnit[] = [];
  const sameLength = unitScalesEqual(later.length, first.length);
  if (!sameLength) differing.push('length');
  if (!agrees('PLANEANGLEUNIT', 'IFCPLANEANGLEMEASURE', 1)) differing.push('plane angle');
  if (sameLength && !agrees('AREAUNIT', 'IFCAREAMEASURE')) differing.push('area');
  if (sameLength && !agrees('VOLUMEUNIT', 'IFCVOLUMEMEASURE')) differing.push('volume');
  return differing;
}

/** The later models kept as their own `IfcProject`, and the units that kept them apart. */
export class FederatedModels {
  count = 0;
  private readonly units = new Set<ComparedUnit>();

  note(mode: ModelMode): void {
    if (mode.compatible) return;
    this.count++;
    for (const unit of mode.differing ?? []) this.units.add(unit);
  }

  warning(): string {
    const units = COMPARED_UNITS.filter(unit => this.units.has(unit)).join(', ');
    const advice = this.units.has('plane angle')
      ? `unitReconciliation:'normalize' does not convert angles, so it keeps a model with another plane angle unit ` +
        `apart too. Export that model again in the first model's angle unit to merge it into one project.`
      : `Pass unitReconciliation:'normalize' to rescale them into one ` +
        `single-unit project when dimensional unit scales can be resolved, or 'assume-shared' when units are already normalised.`;
    return `${this.count} model(s) had ${units} units differing from the first model and were ` +
      `federated as separate IfcProject roots, each with its own units. The output ` +
      `therefore contains ${this.count + 1} IfcProject instances, which intentionally relaxes ` +
      `the IfcSingleProjectInstance rule (SIZEOF(IfcProject) <= 1). Some viewers ` +
      `only show the first project, or read every project in its units. ${advice}`;
  }
}
