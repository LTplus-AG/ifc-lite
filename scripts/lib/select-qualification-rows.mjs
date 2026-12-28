/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The `SELECT_SLOTS` and `SELECT_LEAVES` rows of
// rust/export/src/generated/step_log_tables.rs (#14981), split out of
// scripts/generate-step-log-tables.mjs (module-size rule).

const SELECT_SCHEMAS = [
  ['IFC2X3', 1],
  ['IFC4', 2],
  ['IFC4X3', 4],
];

/**
 * Schema-masked `SELECT_SLOTS` and `SELECT_LEAVES` Rust literal rows across
 * IFC2X3 (bit 1), IFC4 (bit 2), and IFC4X3 (bit 4).
 */
export function selectQualificationRows({ getSchemaRegistryForVersion, getSelectDefinedLeaves, getSelectMembers }) {
  const selectSlotMasks = new Map();
  const selectsBySchema = new Map(SELECT_SCHEMAS.map(([s]) => [s, new Set()]));

  for (const [schema, bit] of SELECT_SCHEMAS) {
    const registry = getSchemaRegistryForVersion(schema);
    for (const [name, meta] of Object.entries(registry.entities)) {
      const upper = name.toUpperCase();
      const attrs = meta.allAttributes ?? meta.attributes ?? [];
      attrs.forEach((attr, i) => {
        if (!attr.isArray && !attr.isList && !attr.isSet && Object.hasOwn(registry.selects, attr.type)) {
          const key = `${upper}\u0000${i}\u0000${attr.type}`;
          selectSlotMasks.set(key, (selectSlotMasks.get(key) ?? 0) | bit);
          selectsBySchema.get(schema).add(attr.type);
        }
      });
    }
  }

  const selectSlotRows = [...selectSlotMasks.entries()]
    .map(([key, bits]) => {
      const [upper, slot, selectName] = key.split('\u0000');
      return [upper, Number(slot), selectName, bits];
    })
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0)))
    .map(([upper, slot, selectName, bits]) => `    (${JSON.stringify(upper)}, ${slot}, ${JSON.stringify(selectName)}, ${bits}),`);

  const selectLeafMasks = new Map();
  const selectLeafOrder = [];
  const selectEntityMasks = new Map();
  const allSelectsUsed = [...new Set([...selectsBySchema.values()].flatMap((set) => [...set]))].sort();

  for (const sel of allSelectsUsed) {
    for (const [schema, bit] of SELECT_SCHEMAS) {
      if (!selectsBySchema.get(schema).has(sel)) continue;
      const registry = getSchemaRegistryForVersion(schema);
      for (const [member, base] of getSelectDefinedLeaves(sel, registry)) {
        const key = `${sel}\u0000${member}\u0000${base}`;
        if (!selectLeafMasks.has(key)) selectLeafOrder.push([sel, member, base, key]);
        selectLeafMasks.set(key, (selectLeafMasks.get(key) ?? 0) | bit);
      }
      if (getSelectMembers(sel, registry).some((m) => Object.hasOwn(registry.entities, m))) {
        selectEntityMasks.set(sel, (selectEntityMasks.get(sel) ?? 0) | bit);
      }
    }
  }

  const selectLeafRows = selectLeafOrder.map(
    ([sel, member, base, key]) => `    (${JSON.stringify(sel)}, ${JSON.stringify(member)}, ${JSON.stringify(base)}, ${selectLeafMasks.get(key)}),`,
  );
  const selectEntityBearingRows = [...selectEntityMasks.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([sel, bits]) => `    (${JSON.stringify(sel)}, ${bits}),`);

  return { selectSlotRows, selectLeafRows, selectEntityBearingRows };
}
