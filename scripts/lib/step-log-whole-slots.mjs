/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The `WHOLE_SLOTS` table of `generate-step-log-tables.mjs`: a table of its own, as only some forty classes have an INTEGER slot. */

const VERSIONS = ['IFC2X3', 'IFC4', 'IFC4X3'];

/** @param universe Map of UPPERCASE type to its name; `mask(slots, type)` is the bit mask of slot numbers. */
export function wholeSlotsTable({ universe, getWholeTypedSlots, getRealTypedSlots, mask }) {
  const rows = [];
  for (const upper of [...universe.keys()].sort()) {
    const type = universe.get(upper);
    const perSchema = VERSIONS.map((version) => getWholeTypedSlots(type, version));
    const forms = new Map();
    perSchema.forEach((slots, column) => {
      for (const [i, form] of slots) {
        if (i >= 16) throw new Error(`${type}: INTEGER slot ${i} does not fit a u16 mask`);
        if ((forms.get(i) ?? form) !== form) throw new Error(`${type}: slot ${i} is a list of INTEGER in one schema and a scalar in another`);
        // The writers read REAL slots first in one place and INTEGER slots first in another: no slot may be both.
        if (getRealTypedSlots(type, VERSIONS[column]).has(i)) throw new Error(`${type}: slot ${i} is REAL and INTEGER in ${VERSIONS[column]}`);
        forms.set(i, form);
      }
    });
    if (forms.size === 0) continue;
    const wholes = perSchema.map((slots) => mask(slots.keys(), type));
    const lists = mask([...forms].filter(([, form]) => form === 'list').map(([i]) => i), type);
    rows.push(`    (${JSON.stringify(upper)}, [${wholes.join(', ')}], ${lists}),`);
  }
  return `/// \`(UPPERCASE type, INTEGER slots in IFC2X3, IFC4 and IFC4X3, those that hold a list)\`
/// (\`getWholeTypedSlots\`), sorted. A type without a row has none.
pub static WHOLE_SLOTS: &[(&str, [u16; 3], u16)] = &[
${rows.join('\n')}
];`;
}
