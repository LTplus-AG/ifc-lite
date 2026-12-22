/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The dimensional attribute rows of rust/export/src/generated/step_log_tables.rs
// (#12720), split out of scripts/generate-step-log-tables.mjs (module-size rule).

const PROFILE_KINDS = {
  IFCMASSPERLENGTHMEASURE: 'MassPerLength',
  IFCMOMENTOFINERTIAMEASURE: 'MomentOfInertia',
  IFCSECTIONMODULUSMEASURE: 'SectionModulus',
  IFCWARPINGCONSTANTMEASURE: 'WarpingConstant',
};

function encodePlan(plan) {
  if (plan.empty) return [];
  const slots = [];
  for (const i of plan.listIdx) slots.push([i, 'LengthList']);
  for (const i of plan.scalarIdx) slots.push([i, 'Length']);
  for (const i of plan.areaIdx) slots.push([i, 'Area']);
  for (const i of plan.volumeIdx) slots.push([i, 'Volume']);
  for (const { index, measure } of plan.profileMeasures) {
    const kind = PROFILE_KINDS[measure];
    if (!kind) throw new Error(`Unknown profile measure ${measure}`);
    slots.push([index, kind]);
  }
  for (const i of plan.unitGuardIdx) slots.push([i, 'UnitGuard']);
  slots.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
  return slots;
}

function formatRow(legacy, typeUpper, slots) {
  const body = slots.map(([idx, kind]) => `(${idx}, DimSlotKind::${kind})`).join(', ');
  return `    (${legacy}, ${JSON.stringify(typeUpper)}, &[${body}]),`;
}

/**
 * Rust snippet defining `DimSlotKind` and `DIMENSIONAL_SLOTS`, sorted by
 * `(legacy_ifc2x3, type)`. `legacy_ifc2x3 = false` stores every type with a
 * non-empty `getEntityLengthPlan(type)`; `legacy_ifc2x3 = true` stores only
 * types whose `getEntityLengthPlan(type, 'IFC2X3')` differs (including `&[]`
 * when IFC2X3 has no dimensional slots).
 */
export function entityLengthPlanSection({ getEntityLengthPlan, getAngleSlots, angleOnlyTypes, universe }) {
  const defaultRows = [];
  const legacyRows = [];
  const angleRows = [[], []];
  for (const typeUpper of [...universe.keys()].sort()) {
    const def = encodePlan(getEntityLengthPlan(typeUpper));
    const leg = encodePlan(getEntityLengthPlan(typeUpper, 'IFC2X3'));
    if (def.length > 0) defaultRows.push(formatRow(false, typeUpper, def));
    if (JSON.stringify(leg) !== JSON.stringify(def)) legacyRows.push(formatRow(true, typeUpper, leg));
  }
  for (const typeUpper of [...universe.keys(), ...angleOnlyTypes].sort()) {
    [undefined, 'IFC2X3'].forEach((schema, i) => {
      const slots = getAngleSlots(typeUpper, schema);
      if (slots.length > 0) angleRows[i].push(`    (${i === 1}, ${JSON.stringify(typeUpper)}, &[${slots.join(', ')}]),`);
    });
  }
  const rows = [...defaultRows, ...legacyRows].join('\n');
  return `/// Dimensional attribute kind for unit-scaled content comparison (\`getEntityLengthPlan\`, #12720).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DimSlotKind {
    LengthList,
    Length,
    Area,
    Volume,
    MassPerLength,
    MomentOfInertia,
    SectionModulus,
    WarpingConstant,
    UnitGuard,
}

/// One row of [\`DIMENSIONAL_SLOTS\`]: \`(legacy_ifc2x3, UPPERCASE type, slots)\`.
pub type DimensionalSlotRow = (bool, &'static str, &'static [(u8, DimSlotKind)]);

/// \`(legacy_ifc2x3, UPPERCASE type, &[(slot, kind)])\`, sorted by \`(legacy_ifc2x3, type)\`.
pub static DIMENSIONAL_SLOTS: &[DimensionalSlotRow] = &[
${rows}
];

/// \`(ifc2x3, UPPERCASE type, slots)\` with a bare plane angle or curve parameter, sorted by \`(ifc2x3, type)\`
/// (\`getAngleSlots\`). A type without a row under its schema has none.
pub static ANGLE_SLOTS: &[(bool, &str, &[u8])] = &[
${angleRows.flat().join('\n')}
];`;
}
