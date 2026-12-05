/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A slot an upgrade appends that the target requires, with an enum that has
 * NOTDEFINED, is written `.NOTDEFINED.`, not `$`. The Rust twin is pinned by
 * the same rows in `rust/export/tests/fixtures/schema_upconvert_sweep.json`.
 */
import { describe, it, expect } from 'vitest';
import { attrNameTable, convertStepLine, type IfcSchemaVersion } from './schema-converter.js';

const THREE = ['IFCDISCRETEACCESSORYTYPE', 'IFCFASTENERTYPE', 'IFCMECHANICALFASTENERTYPE'];
const source = (n: number) => Array.from({ length: n }, (_, i) => `'a${i}'`);
const record = (type: string, args: readonly string[]) => `#7=${type}(${args.join(',')});`;

describe('a padded required enum slot', () => {
  for (const to of ['IFC4', 'IFC4X3'] as const) {
    for (const type of THREE) {
      it(`IFC2X3 -> ${to} ${type} writes NOTDEFINED and keeps ElementType`, () => {
        const out = convertStepLine(record(type, source(9)), 'IFC2X3', to)!;
        const slots = out.slice(out.indexOf('(') + 1, out.lastIndexOf(')')).split(',');
        expect(slots.slice(0, 9)).toEqual(source(9));
        expect(slots[9]).toBe('.NOTDEFINED.');
        // Every target slot is written: a short output would leave the slice below empty and pass it vacuously.
        const width = attrNameTable(to)!.get(type)!.length;
        expect(slots).toHaveLength(width);
        expect(slots.slice(10).every((s) => s === '$')).toBe(true);
      });
    }
  }

  it('changes exactly these three types over every upgrade pair, with all slots unset', () => {
    const changed = new Set<string>();
    const pairs: [IfcSchemaVersion, IfcSchemaVersion][] = [['IFC2X3', 'IFC4'], ['IFC2X3', 'IFC4X3'], ['IFC4', 'IFC4X3']];
    for (const [from, to] of pairs) {
      for (const [type, attrs] of attrNameTable(from)!) {
        const line = record(type, attrs.map(() => '$'));
        let out: string | null;
        try { out = convertStepLine(line, from, to); } catch { continue; } // a type the target cannot represent
        const slots = out === null ? [] : out.slice(out.indexOf('(') + 1, out.lastIndexOf(')')).split(',');
        // Appended slots of a record that kept its type; a renamed or proxied record is another pass's.
        const width = attrNameTable(to)!.get(type)?.length;
        if (out?.startsWith(`#7=${type}(`) && slots.length === width && slots.slice(attrs.length).includes('.NOTDEFINED.')) changed.add(`${from}->${to} ${type}`);
      }
    }
    // Only IFC2X3 sources pad a required enum; no record of any other type gains NOTDEFINED.
    expect([...changed].sort()).toEqual(['IFC2X3->IFC4', 'IFC2X3->IFC4X3'].flatMap((p) => THREE.map((t) => `${p} ${t}`)).sort());
  });

  it('leaves $ where the padded slot is optional, and for a slot that is not appended', () => {
    const beam = convertStepLine(record('IFCBEAM', source(8)), 'IFC2X3', 'IFC4')!; // PredefinedType optional
    expect(beam).toBe(record('IFCBEAM', [...source(8), '$']));
    const kept = convertStepLine(record('IFCFASTENERTYPE', [...source(9), '.GLUE.']), 'IFC4', 'IFC4X3')!; // already 10 slots
    expect(kept).toBe(record('IFCFASTENERTYPE', [...source(9), '.GLUE.']));
  });
});
