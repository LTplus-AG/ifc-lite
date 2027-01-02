/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';
import { convertStepLine } from './schema-converter.js';
import { EnumReconciliation } from './schema-converter-enums.js';
import { Ifc2x3SlotFill } from './schema-converter-ifc2x3-slots.js';

describe.each(['IFC4', 'IFC4X3'] as const)('%s geometry saved as IFC2X3 (#15259)', from => {
  it('writes every point without rescanning its text for enums and required slots', async () => {
    const points = Array.from({ length: 200 }, (_, i) => `#${i + 2}=IFCCARTESIANPOINT((${i}.,0.,-1.5));`);
    const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('points.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${from === 'IFC4X3' ? 'IFC4X3_ADD2' : from}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
${points.join('\n')}
#202=IFCPOLYLINE((#2,#3));
ENDSEC;
END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'points');
    new StoreEditor(store, view).setPositionalAttribute(202, 0, ['#4', '#5']);
    // Count real record passes, with the project as a positive control for both spies.
    const enums = vi.spyOn(EnumReconciliation.prototype, 'apply');
    const slots = vi.spyOn(Ifc2x3SlotFill.prototype, 'apply');
    try {
      const result = new StepExporter(store, view).export({ schema: 'IFC2X3' });
      const written = new TextDecoder().decode(result.content).split('\n');
      expect(written.filter(line => line.includes('=IFCCARTESIANPOINT('))).toEqual(points);
      expect(written).toContain('#202=IFCPOLYLINE((#4,#5));');
      const scans = [enums.mock.calls.map(([line]) => line), slots.mock.calls.map(([line]) => line)];
      for (const lines of scans) {
        expect(lines.some(line => line.startsWith('#1=IFCPROJECT('))).toBe(true);
        expect(lines.filter(line => line.includes('=IFCCARTESIANPOINT('))).toHaveLength(0);
      }
    } finally {
      slots.mockRestore();
      enums.mockRestore();
    }
  });

  const convert = (line: string, withheld?: ReadonlySet<number>, limit?: number) =>
    convertStepLine(line, from, 'IFC2X3', undefined, new Ifc2x3SlotFill(), withheld, undefined, new EnumReconciliation(), limit);

  it('preserves aggregate and placement spelling but normalizes the record frame', () => {
    const records = [
      'IFCCARTESIANPOINT((1.00, -2.5E-2,0.))', 'IFCDIRECTION((1.,0.))',
      'IFCPOLYLINE((#2,#3))', 'IFCPOLYLOOP((#2,#3,#4))', 'IFCFACE((#6))',
      'IFCCLOSEDSHELL((#7,#8))', 'IFCOPENSHELL((#7))', 'IFCCONNECTEDFACESET((#7))',
      'IFCSHELLBASEDSURFACEMODEL((#8))', 'IFCFACEOUTERBOUND(#5,.T.)', 'IFCFACEBOUND(#5,.F.)',
      'IFCLOCALPLACEMENT($,#2)', 'IFCAXIS2PLACEMENT2D(#2,$)', 'IFCAXIS2PLACEMENT3D(#2,$,$)',
    ];
    for (const record of records) {
      const line = `#10=${record};`;
      expect(convert(line)).toBe(line);
      expect(convert(` #10 /* header */ = ${record} /* tail */ ;`)).toBe(line);
    }
    expect(convert('#11= ifcdirection ((1., /* y */ 0.))')).toBe('#11=IFCDIRECTION((1., /* y */ 0.));');
  });

  it('still fills a missing orientation and reports missing required coordinates', () => {
    const fill = new Ifc2x3SlotFill();
    expect(convertStepLine('#1=IFCFACEBOUND(#2,$);', from, 'IFC2X3', undefined, fill)).toBe('#1=IFCFACEBOUND(#2,.F.);');
    expect(convertStepLine('#2=IFCCARTESIANPOINT($);', from, 'IFC2X3', undefined, fill)).toBe('#2=IFCCARTESIANPOINT($);');
    expect(fill.warnings()).toEqual([expect.stringContaining('1 slot(s) keep $')]);
  });

  it('still rejects broken lists, out-of-range references and references to omitted resources', () => {
    expect(() => convert('#1=IFCCARTESIANPOINT((1.,,2.));')).toThrow('invalid STEP argument list');
    expect(() => convert('#1=IFCPOLYLINE((#2,#3));', undefined, 2)).toThrow('invalid STEP argument list');
    expect(() => convert('#1=IFCPOLYLINE((#2,#3));', new Set([3]))).toThrow('Cannot convert');
  });
});
