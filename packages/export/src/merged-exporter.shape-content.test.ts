/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A later product that repeats an earlier model's GlobalId with the same own
 * attributes but a moved placement or an edited shape is kept apart (#13040).
 * Before, both slots were positions in the content key, so the copy unified
 * and the edit was lost. The twin of `rust/export/tests/merged_shape_gate.rs`.
 */

import { describe, expect, it, vi } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MergedExporter, type MergeModelInput } from './merged-exporter.js';
import { stepRecordHead } from './step-record-frame.js';

const WALL = '3nZ2y9nY9FExK3Wg9nLvXP';

/** A project with a placed, shaped wall; `point` is the wall's placement origin, `depth` its extrusion depth, `slots` its placement and shape. */
async function model(id: string, point: string, depth: string, slots: string): Promise<MergeModelInput> {
  const text = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
    '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#2=IFCUNITASSIGNMENT((#1));',
    '#10=IFCCARTESIANPOINT((0.,0.,0.));',
    '#11=IFCAXIS2PLACEMENT3D(#10,$,$);',
    "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);",
    "#13=IFCPROJECT('0YvctVUKr0kugbFTf53O9P',$,'Project',$,$,$,$,(#12),#2);",
    '#14=IFCLOCALPLACEMENT($,#11);',
    "#15=IFCSITE('2VQ9wAx1j4Bh3OB5NYQuhP',$,'Site',$,$,#14,$,$,.ELEMENT.,$,$,$,$,$);",
    "#16=IFCRELAGGREGATES('0ZsGd6uYf2HPuYZp2ZqN2P',$,$,$,#13,(#15));",
    `#17=IFCCARTESIANPOINT((${point}));`,
    '#18=IFCAXIS2PLACEMENT3D(#17,$,$);',
    '#19=IFCLOCALPLACEMENT(#14,#18);',
    '#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);',
    '#21=IFCDIRECTION((0.,0.,1.));',
    `#22=IFCEXTRUDEDAREASOLID(#20,#11,#21,${depth});`,
    "#23=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#22));",
    '#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));',
    `#25=IFCWALL('${WALL}',$,'Wall',$,$,${slots},'W-1',.STANDARD.);`,
    "#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0eKc5f9Tb5bO6RH0q7mB1P',$,$,$,(#25),#15);",
    'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  return { id, name: id, dataStore };
}

const placed = (id: string) => model(id, '1.,0.,0.', '3.', '#19,#24');

/** The written walls and the #12648 warnings, after checking the async writer writes the same bytes. */
async function merge(a: Promise<MergeModelInput>, b: Promise<MergeModelInput>): Promise<{ walls: string[]; warnings: string[] }> {
  const models = [await a, await b];
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const result = new MergedExporter(models).export({ schema: 'IFC4' });
    const content = new TextDecoder().decode(result.content);
    expect(new TextDecoder().decode((await new MergedExporter(models).exportAsync({ schema: 'IFC4' })).content)).toBe(content);
    const walls = content.split('\n').filter(line => {
      const head = stepRecordHead(line);
      return head !== null && line.slice(head.typeStart, head.typeEnd).toUpperCase() === 'IFCWALL';
    });
    return { walls, warnings: result.stats.warnings.filter(w => w.includes('(#12648)')) };
  } finally {
    vi.useRealTimers();
  }
}

const keptApart = (warnings: string[]) =>
  warnings.some(w => w.startsWith("1 record(s) repeat an earlier model's GlobalId") && w.endsWith(WALL));

describe('merged export compares a repeated product\'s placement and shape (#13040)', () => {
  it('keeps apart a wall whose only edit is a moved placement point', async () => {
    const { walls, warnings } = await merge(placed('a'), model('b', '2.,0.,0.', '3.', '#19,#24'));
    expect(walls).toHaveLength(2);
    expect(keptApart(warnings)).toBe(true);
  });

  it('keeps apart a wall whose only edit is a deeper extrusion', async () => {
    const { walls, warnings } = await merge(placed('a'), model('b', '1.,0.,0.', '4.', '#19,#24'));
    expect(walls).toHaveLength(2);
    expect(keptApart(warnings)).toBe(true);
  });

  it('still unifies an unedited wall written another way', async () => {
    const { walls, warnings } = await merge(placed('a'), model('b', '1.0E0, 0. ,/* x */ 0.', '3.000', '#19,#24'));
    expect(walls).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it('still unifies when one side has no placement or shape, so shape adoption runs (#12265)', async () => {
    for (const [a, b] of [
      [placed('a'), model('b', '1.,0.,0.', '3.', '$,$')],
      [model('a', '2.,0.,0.', '4.', '$,$'), placed('b')],
    ] as const) {
      const { walls, warnings } = await merge(a, b);
      expect(walls).toHaveLength(1);
      expect(warnings).toEqual([]);
    }
  });
});
