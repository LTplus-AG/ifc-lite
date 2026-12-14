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
import { MergedExporter, type MergeExportOptions, type MergeModelInput } from './merged-exporter.js';
import { stepContentKey } from './merged-content-key.js';
import { readStepSlots } from './step-argument-parser.js';
import { stepRecordHead } from './step-record-frame.js';

const WALL = '3nZ2y9nY9FExK3Wg9nLvXP';
const WALL_TYPE = '2nZ2y9nY9FExK3Wg9nLvXP';

async function file(id: string, lines: string[]): Promise<MergeModelInput> {
  const text = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
    ...lines, 'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  return { id, name: id, dataStore };
}

/**
 * A project with a placed, shaped wall; `point` is the wall's placement origin, `depth` its extrusion depth, `slots` its placement and shape,
 * and a wall type whose representation map extrudes `mapDepth`.
 */
function lines(point: string, depth: string, slots: string, mapDepth = '2.'): string[] {
  return [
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
    `#30=IFCEXTRUDEDAREASOLID(#20,#11,#21,${mapDepth});`,
    "#31=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#30));",
    '#32=IFCREPRESENTATIONMAP(#11,#31);',
    `#33=IFCWALLTYPE('${WALL_TYPE}',$,'T',$,$,$,(#32),$,$,.STANDARD.);`,
  ];
}

const model = (id: string, point: string, depth: string, slots: string, mapDepth = '2.') => file(id, lines(point, depth, slots, mapDepth));

const placed = (id: string) => model(id, '1.,0.,0.', '3.', '#19,#24');

/** The written records of `type`, a reader that follows a written record's references, and the #12648 warnings, after checking the async writer writes the same bytes. */
async function mergeAll(
  inputs: ReadonlyArray<Promise<MergeModelInput>>,
  options: Partial<MergeExportOptions> = {},
  type = 'IFCWALL',
): Promise<{ walls: string[]; follow: Follow; content: string; warnings: string[]; allWarnings: string[]; droppedContainerCount: number }> {
  const models = await Promise.all(inputs);
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const opts: MergeExportOptions = { schema: 'IFC4', ...options };
    const result = new MergedExporter(models).export(opts);
    const content = new TextDecoder().decode(result.content);
    const streamed = await new MergedExporter(models).exportAsync(opts);
    expect(new TextDecoder().decode(streamed.content)).toBe(content);
    expect(streamed.stats.warnings).toEqual(result.stats.warnings);
    expect(streamed.stats.droppedContainerCount).toBe(result.stats.droppedContainerCount);
    const walls = content.split('\n').filter(line => {
      const head = stepRecordHead(line);
      return head !== null && line.slice(head.typeStart, head.typeEnd).toUpperCase() === type;
    });
    const records = new Map(content.split('\n').flatMap(line => {
      const id = /^#(\d+)=/.exec(line)?.[1];
      return id === undefined ? [] : [[Number(id), line] as const];
    }));
    const follow: Follow = (line, ...path) => path.reduce((at, slot) => records.get(Number(/#(\d+)/.exec(args(at)[slot])![1]))!, line);
    return {
      walls,
      follow,
      content,
      warnings: result.stats.warnings.filter(w => w.includes('(#12648)')),
      allWarnings: result.stats.warnings,
      droppedContainerCount: result.stats.droppedContainerCount ?? 0,
    };
  } finally {
    vi.useRealTimers();
  }
}

async function merge(a: Promise<MergeModelInput>, b: Promise<MergeModelInput>, type = 'IFCWALL'): Promise<{ walls: string[]; follow: Follow; warnings: string[] }> {
  const { walls, follow, warnings } = await mergeAll([a, b], {}, type);
  return { walls, follow, warnings };
}

/** The record reached from `line` through the first reference in each slot of `path`. */
type Follow = (line: string, ...path: number[]) => string;
const args = (line: string): readonly string[] => readStepSlots(line)!.slots;

const keptApart = (warnings: string[], guid = WALL) =>
  warnings.some(w => w.startsWith("1 record(s) repeat an earlier model's GlobalId") && w.endsWith(guid));

describe('merged export compares a repeated product\'s placement and shape (#13040)', () => {
  it('keeps apart a wall whose only edit is a moved placement point', async () => {
    const { walls, follow, warnings } = await merge(placed('a'), model('b', '2.,0.,0.', '3.', '#19,#24'));
    expect(walls).toHaveLength(2);
    expect(keptApart(warnings)).toBe(true);
    expect(args(walls[0])[0]).not.toBe(args(walls[1])[0]);
    expect(walls.map(w => args(follow(w, 5, 1, 0))[0])).toEqual(['(1.,0.,0.)', '(2.,0.,0.)']);
  });

  it('keeps apart a wall whose only edit moved a parent placement no product owns', async () => {
    const between = (z: string) => file(z, lines('1.,0.,0.', '3.', '#19,#24').flatMap(l => (l === '#19=IFCLOCALPLACEMENT(#14,#18);'
      ? ['#19=IFCLOCALPLACEMENT(#42,#18);', '#42=IFCLOCALPLACEMENT(#14,#43);', '#43=IFCAXIS2PLACEMENT3D(#44,$,$);', `#44=IFCCARTESIANPOINT((0.,0.,${z}));`]
      : [l])));
    const { walls, follow, warnings } = await merge(between('0.'), between('3.'));
    expect(walls).toHaveLength(2);
    expect(keptApart(warnings)).toBe(true);
    expect(walls.map(w => args(follow(w, 5, 0, 1, 0))[0])).toEqual(['(0.,0.,0.)', '(0.,0.,3.)']);
  });

  it('keeps apart a wall whose only edit is a deeper extrusion', async () => {
    const { walls, follow, warnings } = await merge(placed('a'), model('b', '1.,0.,0.', '4.', '#19,#24'));
    expect(walls).toHaveLength(2);
    expect(keptApart(warnings)).toBe(true);
    expect(walls.map(w => args(follow(w, 6, 2, 3))[3])).toEqual(['3.', '4.']);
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

  it('keeps apart a wall type whose only edit is its representation map', async () => {
    const { walls: types, follow, warnings } = await merge(placed('a'), model('b', '1.,0.,0.', '3.', '#19,#24', '5.'), 'IFCWALLTYPE');
    expect(types).toHaveLength(2);
    expect(keptApart(warnings, WALL_TYPE)).toBe(true);
    expect(types.map(t => args(follow(t, 6, 1, 3))[3])).toEqual(['2.', '5.']);
  });

  it('still unifies a wall whose mesh is past the content-key size budget', async () => {
    const points = Array.from({ length: 26_000 }, (_, n) => `(1.12345678901234,2.23456789012345,${n}.5)`).join(',');
    const pointList = `#20=IFCCARTESIANPOINTLIST3D((${points}));`;
    expect(stepContentKey(pointList, () => undefined)).toBeNull();
    const meshed = (id: string) => file(id, [
      '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#2=IFCUNITASSIGNMENT((#1));',
      '#10=IFCCARTESIANPOINT((0.,0.,0.));', '#11=IFCAXIS2PLACEMENT3D(#10,$,$);',
      "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);",
      "#13=IFCPROJECT('0YvctVUKr0kugbFTf53O9P',$,'Project',$,$,$,$,(#12),#2);",
      pointList, '#21=IFCTRIANGULATEDFACESET(#20,$,.T.,((1,2,3)),$);',
      "#22=IFCSHAPEREPRESENTATION(#12,'Body','Tessellation',(#21));", '#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));',
      `#25=IFCWALL('${WALL}',$,'Wall',$,$,$,#23,'W-1',.STANDARD.);`,
    ]);
    const { walls, warnings } = await merge(meshed('a'), meshed('b'));
    expect(walls).toHaveLength(1);
    expect(warnings).toEqual([]);
  }, 20_000);

  it('still unifies walls when only the site moved or the context precision changed', async () => {
    const placedLines = lines('1.,0.,0.', '3.', '#19,#24');
    for (const edit of [
      (lines: string[]) => lines.flatMap(l => (l === '#14=IFCLOCALPLACEMENT($,#11);' ? ['#14=IFCLOCALPLACEMENT($,#40);', '#40=IFCAXIS2PLACEMENT3D(#41,$,$);', '#41=IFCCARTESIANPOINT((0.,0.,3.));'] : [l])),
      (lines: string[]) => lines.map(l => l.replace('1.E-05', '1.E-06')),
    ]) {
      const edited = edit(placedLines);
      expect(edited).not.toEqual(placedLines);
      const { walls, warnings } = await merge(file('a', placedLines), file('b', edited));
      expect(walls).toHaveLength(1);
      expect(warnings).toEqual([]);
    }
  });
});

describe('later copies compare against a shape adopted onto an unset slot (#13132)', () => {
  const storeyModel = (id: string, storeyGuid: string, storeyName: string, elevation: string, point: string, depth: string | null, contextOrigin = '0.,0.,0.') => {
    const slots = depth === null ? '#19,$' : '#19,#24';
    const base = lines(point, depth ?? '3.', slots).map(line => {
      if (line.startsWith('#12=')) return `#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);`;
      if (line.startsWith('#26=')) return `#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0eKc5f9Tb5bO6RH0q7mB1P',$,$,$,(#25),#36);`;
      return line;
    });
    return file(id, [
      `#8=IFCCARTESIANPOINT((${contextOrigin}));`,
      '#9=IFCAXIS2PLACEMENT3D(#8,$,$);',
      ...base,
      '#35=IFCLOCALPLACEMENT(#14,#11);',
      `#36=IFCBUILDINGSTOREY('${storeyGuid}',$,'${storeyName}',$,$,#35,$,$,.ELEMENT.,${elevation});`,
      `#37=IFCRELAGGREGATES('${storeyGuid.slice(0, 21)}R',$,$,$,#15,(#36));`,
    ]);
  };

  it('keeps apart a third copy whose shape differs from the depth-3 shape adopted onto an unset first model', async () => {
    const { walls, follow, warnings, allWarnings } = await mergeAll([
      model('a', '1.,0.,0.', '3.', '#19,$'),
      model('b', '1.,0.,0.', '3.', '#19,#24'),
      model('c', '1.,0.,0.', '5.', '#19,#24'),
    ]);
    expect(walls).toHaveLength(2);
    expect(args(walls[0])[0]).not.toBe(args(walls[1])[0]);
    expect(walls.map(w => args(follow(w, 6, 2, 3))[3])).toEqual(['3.', '5.']);
    expect(keptApart(warnings)).toBe(true);
    expect(allWarnings.filter(w => w.includes('shared by GlobalId'))).toEqual([]);
  });

  it('still unifies a third copy whose shape matches the adopted depth-3 shape', async () => {
    const { walls, follow, warnings, allWarnings } = await mergeAll([
      model('a', '1.,0.,0.', '3.', '#19,$'),
      model('b', '1.,0.,0.', '3.', '#19,#24'),
      model('c', '1.,0.,0.', '3.', '#19,#24'),
    ]);
    expect(walls).toHaveLength(1);
    expect(args(follow(walls[0], 6, 2, 3))[3]).toBe('3.');
    expect(warnings).toEqual([]);
    expect(allWarnings.filter(w => w.includes('shared by GlobalId'))).toEqual([]);
  });

  it('compares against a placement adopted along with the shape', async () => {
    const moved = await mergeAll([
      model('a', '1.,0.,0.', '3.', '$,$'),
      model('b', '1.,0.,0.', '3.', '#19,#24'),
      model('c', '2.,0.,0.', '3.', '#19,#24'),
    ]);
    expect(moved.walls).toHaveLength(2);
    expect(moved.walls.map(w => args(moved.follow(w, 5, 1, 0))[0])).toEqual(['(1.,0.,0.)', '(2.,0.,0.)']);
    expect(keptApart(moved.warnings)).toBe(true);

    const same = await mergeAll([
      model('a', '1.,0.,0.', '3.', '$,$'),
      model('b', '1.,0.,0.', '3.', '#19,#24'),
      model('c', '1.,0.,0.', '3.', '#19,#24'),
    ]);
    expect(same.walls).toHaveLength(1);
    expect(args(same.follow(same.walls[0], 5, 1, 0))[0]).toBe('(1.,0.,0.)');
    expect(same.warnings).toEqual([]);
  });

  it('keeps drop planner and emit pass aligned under dropEmptyContainers', async () => {
    const storeyA = '1VQ9wAx1j4Bh3OB5NYQuh1';
    const storeyC = '1VQ9wAx1j4Bh3OB5NYQuh3';

    const kept = await mergeAll([
      storeyModel('a', storeyA, 'Level 1', '0.', '1.,0.,0.', null),
      storeyModel('b', storeyA, 'Level 1', '0.', '1.,0.,0.', '3.'),
      storeyModel('c', storeyC, 'Level 3', '10.', '1.,0.,0.', '5.'),
    ], { dropEmptyContainers: true });
    expect(kept.droppedContainerCount).toBe(0);
    expect(kept.walls).toHaveLength(2);
    expect(kept.content.match(/=IFCBUILDINGSTOREY\(/g)).toHaveLength(2);
    expect(keptApart(kept.warnings)).toBe(true);

    const dropped = await mergeAll([
      storeyModel('a', storeyA, 'Level 1', '0.', '1.,0.,0.', null),
      storeyModel('b', storeyA, 'Level 1', '0.', '1.,0.,0.', '3.'),
      storeyModel('c', storeyC, 'Level 3', '10.', '1.,0.,0.', '3.'),
    ], { dropEmptyContainers: true });
    expect(dropped.droppedContainerCount).toBe(1);
    expect(dropped.walls).toHaveLength(1);
    expect(dropped.content.match(/=IFCBUILDINGSTOREY\(/g)).toHaveLength(1);
    expect(dropped.warnings).toEqual([]);
  });

  it('skips a refused adoption before comparing later copies under dropEmptyContainers', async () => {
    const storeyA = '1VQ9wAx1j4Bh3OB5NYQuh1';
    const storeyD = '1VQ9wAx1j4Bh3OB5NYQuh4';
    const res = await mergeAll([
      storeyModel('a', storeyA, 'Level 1', '0.', '1.,0.,0.', null),
      storeyModel('b', storeyA, 'Level 1', '0.', '1.,0.,0.', '3.', '5.,0.,0.'),
      storeyModel('c', storeyA, 'Level 1', '0.', '1.,0.,0.', '5.'),
      storeyModel('d', storeyD, 'Level 4', '20.', '1.,0.,0.', '3.'),
    ], { dropEmptyContainers: true });
    expect(res.droppedContainerCount).toBe(0);
    expect(res.walls).toHaveLength(2);
    expect(res.walls.map(w => args(res.follow(w, 6, 2, 3))[3])).toEqual(['5.', '3.']);
    expect(res.content.match(/=IFCBUILDINGSTOREY\(/g)).toHaveLength(2);
    expect(keptApart(res.warnings)).toBe(true);
    expect(res.allWarnings.some(w => w.includes('shared by GlobalId'))).toBe(true);
  });

  it('refuses adoption when placement frames differ and leaves the slot unset for a matching later copy', async () => {
    const refused = await mergeAll([
      model('a', '1.,0.,0.', '3.', '#19,$'),
      model('b', '1.,0.,0.', '3.', '$,#24'),
      model('c', '1.,0.,0.', '5.', '#19,#24'),
    ]);
    expect(refused.walls).toHaveLength(1);
    expect(args(refused.follow(refused.walls[0], 6, 2, 3))[3]).toBe('5.');
    expect(refused.warnings).toEqual([]);
    expect(refused.allWarnings.some(w => w.includes('shared by GlobalId'))).toBe(true);

    const split = await mergeAll([
      model('a', '1.,0.,0.', '3.', '#19,$'),
      model('b', '1.,0.,0.', '3.', '$,#24'),
      model('c', '1.,0.,0.', '5.', '#19,#24'),
      model('d', '1.,0.,0.', '7.', '#19,#24'),
    ]);
    expect(split.walls).toHaveLength(2);
    expect(split.walls.map(w => args(split.follow(w, 6, 2, 3))[3])).toEqual(['5.', '7.']);
    expect(keptApart(split.warnings)).toBe(true);

    const identity = await mergeAll([
      model('a', '0.,0.,0.', '3.', '#19,$'),
      model('b', '1.,0.,0.', '3.', '$,#24'),
      model('c', '0.,0.,0.', '5.', '#19,#24'),
    ]);
    expect(identity.walls).toHaveLength(2);
    expect(identity.walls.map(w => args(identity.follow(w, 6, 2, 3))[3])).toEqual(['3.', '5.']);
    expect(keptApart(identity.warnings)).toBe(true);
    expect(identity.allWarnings.filter(w => w.includes('shared by GlobalId'))).toEqual([]);
  });
});
