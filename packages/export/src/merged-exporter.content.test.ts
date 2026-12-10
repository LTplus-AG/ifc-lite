/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A later record that repeats an earlier model's GlobalId is unified onto it
 * only when it is a container or its content matches (#12648). Before, any
 * repeat was unified, so merging a file with an edited copy of itself lost the
 * edit without a word.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deterministicGlobalId, IfcParser } from '@ifc-lite/parser';
import { MergedExporter, type MergeExportOptions, type MergeModelInput } from './merged-exporter.js';
import { readLeadingGuid } from './merged-guid.js';
import { stepRecordHead } from './step-record-frame.js';

const guid = (label: string): string => (label + '0'.repeat(22)).slice(0, 22);
const WALL = guid('wall');
const DOOR = guid('door');

async function model(id: string, lines: string[], schema = 'IFC4'): Promise<MergeModelInput> {
  const text = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  return { id, name: id, dataStore };
}

async function merge(models: MergeModelInput[], options: Partial<MergeExportOptions> = {}): Promise<{ content: string; warnings: string[] }> {
  const result = new MergedExporter(models).export({ schema: 'IFC4', ...options });
  return { content: new TextDecoder().decode(result.content), warnings: result.stats.warnings };
}

/** The sync writer's output, after checking the async writer writes the same bytes. */
async function mergeBothWriters(models: MergeModelInput[], options: Partial<MergeExportOptions>): Promise<string> {
  // FILE_NAME carries `new Date()`: freeze only Date so both writers stamp the same second.
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const { content } = await merge(models, options);
    expect(new TextDecoder().decode((await new MergedExporter(models).exportAsync({ schema: 'IFC4', ...options })).content)).toBe(content);
    return content;
  } finally {
    vi.useRealTimers();
  }
}

/** The records of `type`, however the head is spelled (`#6=IFCWALL(`, `#6 = ifcwall (`). */
const linesOf = (content: string, type: string) => content.split('\n').filter(line => {
  const head = stepRecordHead(line);
  return head !== null && line.slice(head.typeStart, head.typeEnd).toUpperCase() === type.toUpperCase();
});
/** The GlobalId a rooted record leads with. */
const guidOf = (line: string): string => {
  const read = readLeadingGuid(line);
  if (read === null) throw new Error(`no GlobalId in ${line}`);
  return read;
};
const keptApart = (warnings: string[]) => warnings.filter(warning => warning.includes('(#12648)'));
/** References no line defines; string literals and comments left out. */
const dangling = (content: string) => {
  const lines = content.split('\n').filter(line => /^#\d+=/.test(line));
  const defined = new Set(lines.map(line => line.slice(1, line.indexOf('='))));
  const named = lines.flatMap(line => [...line.slice(line.indexOf('=')).replace(/'(?:[^']|'')*'|\/\*[\s\S]*?\*\//g, '').matchAll(/#(\d+)/g)]);
  return named.map(match => match[1]).filter(id => !defined.has(id));
};

/** A project in `unit` (`$` metre, `.MILLI.`) with a storey, a wall and a door. */
const building = (tag: string, unit = '$', { wallName = 'Wall', storeyName = 'Level 1', door = `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,2.1,0.9,.DOOR.,$,$);` } = {}) => [
  `#1=IFCPROJECT('${guid(`p${tag}`)}',$,'P',$,$,$,$,$,#3);`,
  `#2=IFCSIUNIT(*,.LENGTHUNIT.,${unit},.METRE.);`,
  '#3=IFCUNITASSIGNMENT((#2));',
  `#4=IFCBUILDINGSTOREY('${guid('storey')}',$,'${storeyName}',$,$,$,$,$,.ELEMENT.,0.);`,
  `#5=IFCRELAGGREGATES('${guid(`ra${tag}`)}',$,$,$,#1,(#4));`,
  `#6=IFCWALL('${WALL}',$,'${wallName}',$,$,$,$,'W-1',.STANDARD.);`,
  door,
  `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(`rc${tag}`)}',$,$,$,(#6,#7),#4);`,
];

describe('MergedExporter compares content before unifying by GlobalId (#12648)', () => {
  it('keeps an edited copy of a wall apart, re-stamped, and names its GlobalId', async () => {
    const { content, warnings } = await merge([await model('a', building('a')), await model('b', building('b', '$', { wallName: 'Wall (edited)' }))]);
    const walls = linesOf(content, 'IFCWALL');
    expect(walls).toHaveLength(2);
    expect(walls.filter(line => line.includes(`'${WALL}'`))).toEqual([expect.stringContaining("'Wall'")]);
    expect(walls.find(line => !line.includes(`'${WALL}'`))).toContain("'Wall (edited)'");
    expect(linesOf(content, 'IFCDOOR')).toHaveLength(1); // unedited, so still unified
    expect(keptApart(warnings)).toEqual([
      `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${WALL}`,
    ]);
  });

  it('still unifies an unedited copy, however it is spelled', async () => {
    const respelled = [
      ...building('b').slice(0, 5),
      `#6 = ifcwall( '${WALL}' , $ ,'Wall',/* same wall */$,$,#99,$,'W-1',.standard.);`,
      `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,2.10E0,.900,.DOOR.,$,$);`, // `.900` is `0.9`: the shared STEP number reader
      building('b')[7],
      '#99=IFCLOCALPLACEMENT($,$);',
    ];
    const { content, warnings } = await merge([await model('a', building('a')), await model('b', respelled)]);
    expect(linesOf(respelled[5], 'IFCWALL')).toHaveLength(1); // the count would see the copy if it were written
    expect(linesOf(content, 'IFCWALL')).toHaveLength(1);
    expect(linesOf(content, 'IFCDOOR')).toHaveLength(1);
    expect(keptApart(warnings)).toEqual([]);
  });

  it('unifies a storey whose Name differs and reports the container diff (#12661)', async () => {
    const { content, warnings } = await merge(
      [await model('a', building('a')), await model('b', building('b', '$', { storeyName: 'L1 (structure)' }))],
      { mergeStoreys: 'by-name' },
    );
    expect(linesOf(content, 'IFCBUILDINGSTOREY')).toHaveLength(1);
    expect(linesOf(content, 'IFCWALL')).toHaveLength(1);
    expect(keptApart(warnings)).toEqual([]);
    expect(warnings.filter(w => w.includes('(#12661)'))).toEqual([
      `1 spatial container(s) unified by GlobalId with differing attributes; the earlier model's attributes were kept (#12661): IfcBuildingStorey ${guid('storey')} from model b`,
    ]);
  });

  it('names the three lowest GlobalIds and counts every record kept apart', async () => {
    const extra = (tag: string, name: string) => [4, 5, 6].map(n => `#${10 + n}=IFCCOLUMN('${guid(`col${n}`)}',$,'${name}',$,$,$,$,$,$);`).concat(building(tag, '$', { wallName: name }));
    const { warnings } = await merge([await model('a', extra('a', 'A')), await model('b', extra('b', 'B'))]);
    expect(keptApart(warnings)).toEqual([
      `4 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${guid('col4')}, ${guid('col5')}, ${guid('col6')}`,
    ]);
  });

  it('keeps same-schema edits lost in an IFC2X3 downgrade apart (#12720)', async () => {
    const wall = (tag: string, predefined: string) => model(tag, building(tag).slice(0, 3).concat(
      `#6=IFCWALLSTANDARDCASE('${WALL}',$,'Wall',$,$,$,$,'W-1'${predefined});`,
    ), predefined ? 'IFC4' : 'IFC2X3');
    const omitted = await wall('a', ',$');
    for (const [other, count] of [
      [await wall('b', ',$'), 1],
      [await wall('b', ',.STANDARD.'), 2],
      [await wall('b', ''), 1],
    ] as const) {
      const { content, warnings } = await merge([omitted, other], { schema: 'IFC2X3' });
      expect(linesOf(content, 'IFCWALLSTANDARDCASE')).toHaveLength(count);
      expect(keptApart(warnings).some(warning => warning.includes(WALL))).toBe(count === 2);
    }
  });

  it('compares converted content across IFC2X3 and IFC4: unedited unifies, edited splits, containers still unify (#12720)', async () => {
    const ifc2x3 = [
      ...building('a').slice(0, 5),
      `#6=IFCWALLSTANDARDCASE('${WALL}',$,'Wall',$,$,$,$,'W-1');`,
      `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,2.1,0.9);`,
      building('a')[7],
    ];
    const ifc4Unedited = [
      ...building('b', '$', { storeyName: 'L1 (IFC4)' }).slice(0, 5),
      `#6=IFCWALLSTANDARDCASE('${WALL}',$,'Wall',$,$,$,$,'W-1',$);`,
      `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,2.1,0.9,$,$,$);`,
      building('b')[7],
    ];
    // By name only: the renamed storey unifies by GlobalId, not by the elevation fallback.
    const unedited = await merge([await model('a', ifc2x3, 'IFC2X3'), await model('b', ifc4Unedited)], { mergeStoreys: 'by-name' });
    expect(linesOf(unedited.content, 'IFCBUILDINGSTOREY')).toHaveLength(1);
    expect(linesOf(unedited.content, 'IFCWALLSTANDARDCASE')).toHaveLength(1);
    expect(linesOf(unedited.content, 'IFCDOOR')).toHaveLength(1);
    expect(keptApart(unedited.warnings)).toEqual([]);

    const ifc4Edited = [
      ...building('b', '$', { storeyName: 'L1 (IFC4)' }).slice(0, 5),
      `#6=IFCWALLSTANDARDCASE('${WALL}',$,'Wall (edited)',$,$,$,$,'W-1',$);`,
      `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,2.4,0.9,$,$,$);`,
      building('b')[7],
    ];
    const edited = await merge([await model('a', ifc2x3, 'IFC2X3'), await model('b', ifc4Edited)], { mergeStoreys: 'by-name' });
    expect(linesOf(edited.content, 'IFCBUILDINGSTOREY')).toHaveLength(1);
    expect(linesOf(edited.content, 'IFCWALLSTANDARDCASE')).toHaveLength(2);
    expect(linesOf(edited.content, 'IFCDOOR')).toHaveLength(2);
    expect(keptApart(edited.warnings)).toEqual([
      `2 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${DOOR}, ${WALL}`,
    ]);

    // Downgrade target (IFC4 + IFC2X3 -> IFC2X3): trailing IFC4 attributes trim before keying.
    const ifc4Source = [
      ...building('a').slice(0, 5),
      `#6=IFCWALLSTANDARDCASE('${WALL}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`,
      `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,2.1,0.9,.DOOR.,$,$);`,
      building('a')[7],
    ];
    const downSame = await merge([await model('a', ifc4Source), await model('b', ifc2x3, 'IFC2X3')], { schema: 'IFC2X3' });
    expect(linesOf(downSame.content, 'IFCWALLSTANDARDCASE')).toHaveLength(1);
    expect(linesOf(downSame.content, 'IFCDOOR')).toHaveLength(1);
    expect(keptApart(downSame.warnings)).toEqual([]);

    // Quantity set members convert across schemas too (IFC2X3 4-slot vs IFC4 5-slot IfcQuantityLength).
    const qtoGuid = guid('qschema');
    const qto2x3 = [
      ...ifc2x3,
      `#20=IFCQUANTITYLENGTH('Width',$,$,1.5);`,
      `#30=IFCELEMENTQUANTITY('${qtoGuid}',$,'Qto_Wall',$,$,(#20));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid('rq2x3')}',$,$,$,(#6),#30);`,
    ];
    const qto4 = (len: string) => [
      ...ifc4Unedited,
      `#20=IFCQUANTITYLENGTH('Width',$,$,${len},$);`,
      `#30=IFCELEMENTQUANTITY('${qtoGuid}',$,'Qto_Wall',$,$,(#20));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid('rq4')}',$,$,$,(#6),#30);`,
    ];
    const qSame = await merge([await model('a', qto2x3, 'IFC2X3'), await model('b', qto4('1.5'))]);
    expect(linesOf(qSame.content, 'IFCELEMENTQUANTITY')).toHaveLength(1);
    expect(keptApart(qSame.warnings)).toEqual([]);
    const qEdit = await merge([await model('a', qto2x3, 'IFC2X3'), await model('b', qto4('2.5'))]);
    expect(linesOf(qEdit.content, 'IFCELEMENTQUANTITY')).toHaveLength(2);
    expect(keptApart(qEdit.warnings)[0]).toContain(qtoGuid);
  });

  it('compares scaled content across m and mm under normalize: unedited unifies, edited splits, containers still unify (#12720)', async () => {
    const unitReconciliation = 'normalize' as const;
    const mmSame = building('b', '.MILLI.', {
      storeyName: 'L1 (mm)',
      door: `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,2100.,900.,.DOOR.,$,$);`,
    });
    const same = await merge([await model('a', building('a')), await model('b', mmSame)], { unitReconciliation, mergeStoreys: 'by-name' });
    expect(linesOf(same.content, 'IFCBUILDINGSTOREY')).toHaveLength(1);
    expect(linesOf(same.content, 'IFCWALL')).toHaveLength(1);
    expect(linesOf(same.content, 'IFCDOOR')).toHaveLength(1);
    expect(keptApart(same.warnings)).toEqual([]);

    const mmEdited = building('b', '.MILLI.', {
      storeyName: 'L1 (mm)',
      wallName: 'Wall (edited)',
      door: `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,2400.,900.,.DOOR.,$,$);`,
    });
    const edited = await merge([await model('a', building('a')), await model('b', mmEdited)], { unitReconciliation, mergeStoreys: 'by-name' });
    expect(linesOf(edited.content, 'IFCBUILDINGSTOREY')).toHaveLength(1);
    expect(linesOf(edited.content, 'IFCWALL')).toHaveLength(2);
    expect(linesOf(edited.content, 'IFCDOOR')).toHaveLength(2);
    expect(keptApart(edited.warnings)).toEqual([
      `2 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${DOOR}, ${WALL}`,
    ]);

    // Dimensional quantities and typed length measures scale across units too.
    const qGuid = guid('qunit');
    const pGuid = guid('punit');
    const withDims = (tag: string, unit: string, doorLine: string, len: string) => [
      ...building(tag, unit, { door: doorLine }),
      `#20=IFCQUANTITYLENGTH('Width',$,$,${len},$);`,
      `#30=IFCELEMENTQUANTITY('${qGuid}',$,'Qto_Unit',$,$,(#20));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rqu${tag}`)}',$,$,$,(#6),#30);`,
      `#22=IFCPROPERTYSINGLEVALUE('Thickness',$,IFCLENGTHMEASURE(${len}),$);`,
      `#32=IFCPROPERTYSET('${pGuid}',$,'Pset_Unit',$,(#22));`,
      `#33=IFCRELDEFINESBYPROPERTIES('${guid(`rpu${tag}`)}',$,$,$,(#6),#32);`,
    ];
    const dimA = withDims('a', '$', `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,0.3,0.9,.DOOR.,$,$);`, '0.3');
    const dimBSame = withDims('b', '.MILLI.', `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,300.,900.,.DOOR.,$,$);`, '300.');
    const dimBEdit = withDims('b', '.MILLI.', `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,300.,900.,.DOOR.,$,$);`, '450.');
    const dSame = await merge([await model('a', dimA), await model('b', dimBSame)], { unitReconciliation });
    expect(linesOf(dSame.content, 'IFCDOOR')).toHaveLength(1);
    expect(linesOf(dSame.content, 'IFCELEMENTQUANTITY')).toHaveLength(1);
    expect(linesOf(dSame.content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(keptApart(dSame.warnings)).toEqual([]);
    const dEdit = await merge([await model('a', dimA), await model('b', dimBEdit)], { unitReconciliation });
    expect(linesOf(dEdit.content, 'IFCDOOR')).toHaveLength(1);
    expect(linesOf(dEdit.content, 'IFCELEMENTQUANTITY')).toHaveLength(2);
    expect(linesOf(dEdit.content, 'IFCPROPERTYSET')).toHaveLength(2);
    expect(keptApart(dEdit.warnings)[0]).toContain(pGuid);
    expect(keptApart(dEdit.warnings)[0]).toContain(qGuid);
  });

  it('uses IFC2X3 area slots to compare and write IfcSpaceProgram under normalize (#12720)', async () => {
    const program = (tag: string, prefix: string, area: string) => [
      ...building(tag, prefix).slice(0, 3),
      `#10=IFCSPACEPROGRAM('${guid('program')}',$,'Program',$,$,'P',${area},$,$,$);`,
    ];
    const primary = await model('a', program('a', '$', '1.'), 'IFC2X3');
    for (const [area, count] of [['1000000.', 1], ['2000000.', 2]] as const) {
      const secondary = await model('b', program('b', '.MILLI.', area), 'IFC2X3');
      const { content } = await merge([primary, secondary], { schema: 'IFC2X3', unitReconciliation: 'normalize' });
      const programs = linesOf(content, 'IFCSPACEPROGRAM');
      expect(programs).toHaveLength(count);
      expect(programs.at(-1)).toContain(`,'P',${count}.,`);
    }
  });

  it('normalizes both IFC2X3 structural surface thickness attributes (#12720)', async () => {
    const member = guid('varying');
    const surface = (tag: string, prefix: string, thickness: string, subsequent: string) => [
      ...building(tag, prefix).slice(0, 3),
      `#10=IFCSTRUCTURALSURFACEMEMBERVARYING('${member}',$,'Slab',$,$,$,$,.SHELL.,${thickness},(${subsequent}),$);`,
    ];
    const a = await model('a', surface('a', '$', '0.2', '0.1,0.15'), 'IFC2X3');
    for (const [raw, written, count] of [['100.,150.', '0.1,0.15', 1], ['100.,175.', '0.1,0.175', 2]] as const) {
      const b = await model('b', surface('b', '.MILLI.', '200.', raw), 'IFC2X3');
      const { content } = await merge([a, b], { schema: 'IFC2X3', unitReconciliation: 'normalize' });
      const records = linesOf(content, 'IFCSTRUCTURALSURFACEMEMBERVARYING');
      expect(records).toHaveLength(count);
      expect(records.at(-1)).toContain(`,0.2,(${written}),`);
    }
  });

  it.each([
    ['AREAUNIT', 'IFCQUANTITYAREA', '1000000.'],
    ['VOLUMEUNIT', 'IFCQUANTITYVOLUME', '1000000000.'],
  ])('keeps the project and repeated quantities with unresolved %s under normalize (#12720)', async (unit, quantity, raw) => {
    const quantities = (tag: string, prefix: string, value: string, unresolved: boolean) => [
      ...building(tag, prefix).map(line => unresolved ? line.replace('((#2))', '((#2,#40))') : line),
      ...(unresolved ? [`#40=IFCCONVERSIONBASEDUNIT(*,.${unit}.,'unknown',#41);`] : []),
      `#20=${quantity}('Net',$,$,${value},$);`,
      `#30=IFCELEMENTQUANTITY('${guid('unresolved')}',$,'Qto',$,$,(#20));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid('rqu' + tag)}',$,$,$,(#6),#30);`,
    ];
    const primary = await model('a', quantities('a', '$', '1.', false));
    const secondary = await model('b', quantities('b', '.MILLI.', raw, true));
    const { content } = await merge([primary, secondary], { unitReconciliation: 'normalize' });
    expect(linesOf(content, 'IFCPROJECT')).toHaveLength(2);
    expect(linesOf(content, 'IFCELEMENTQUANTITY')).toHaveLength(2);
    expect(linesOf(content, quantity).at(-1)).toContain(`,${raw},`);
  });

  it('keeps raw values unscaled under assume-shared: matching raw 2.1 unifies, edited raw 2.4 splits, containers still unify (#12720)', async () => {
    const unitReconciliation = 'assume-shared' as const;
    // Caller already normalized both models to raw 2.1/0.9 despite differing unit declarations.
    const mmSameRaw = building('b', '.MILLI.', {
      storeyName: 'L1 (mm)',
      door: `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,2.1,0.9,.DOOR.,$,$);`,
    });
    const same = await merge([await model('a', building('a')), await model('b', mmSameRaw)], { unitReconciliation, mergeStoreys: 'by-name' });
    expect(linesOf(same.content, 'IFCBUILDINGSTOREY')).toHaveLength(1);
    expect(linesOf(same.content, 'IFCWALL')).toHaveLength(1);
    expect(linesOf(same.content, 'IFCDOOR')).toHaveLength(1);
    expect(keptApart(same.warnings)).toEqual([]);

    const mmEditedRaw = building('b', '.MILLI.', {
      storeyName: 'L1 (mm)',
      wallName: 'Wall (edited)',
      door: `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,2.4,0.9,.DOOR.,$,$);`,
    });
    const edited = await merge([await model('a', building('a')), await model('b', mmEditedRaw)], { unitReconciliation, mergeStoreys: 'by-name' });
    expect(linesOf(edited.content, 'IFCBUILDINGSTOREY')).toHaveLength(1);
    expect(linesOf(edited.content, 'IFCWALL')).toHaveLength(2);
    expect(linesOf(edited.content, 'IFCDOOR')).toHaveLength(2);
    expect(keptApart(edited.warnings)).toEqual([
      `2 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${DOOR}, ${WALL}`,
    ]);
  });

  it('reuses the edited copy from another pre-normalized model under assume-shared (#12720)', async () => {
    const edit = (tag: string) => model(tag, building(tag, '.MILLI.', { wallName: 'Wall (edited)' }));
    const inputs = [await model('a', building('a')), await edit('b'), await edit('c')];
    const { content } = await merge(inputs, { unitReconciliation: 'assume-shared' });
    expect(linesOf(content, 'IFCWALL')).toHaveLength(2);
    expect(linesOf(content, 'IFCWALL').filter(line => line.includes("'Wall (edited)'"))).toHaveLength(1);
  });

  it('keeps separate projects when normalized area and volume ratios underflow (#12720)', async () => {
    const quantities = (tag: string) => [
      ...building(tag),
      "#20=IFCQUANTITYAREA('NetArea',$,$,2.,$);",
      "#21=IFCQUANTITYVOLUME('NetVolume',$,$,3.,$);",
      `#30=IFCELEMENTQUANTITY('${guid('qto')}',$,'Qto',$,$,(#20,#21));`,
    ];
    const a = { ...await model('a', quantities('a')), lengthUnitScale: 1e100 };
    const b = { ...await model('b', quantities('b')), lengthUnitScale: 1e-100 };
    const { content } = await merge([a, b], { unitReconciliation: 'normalize' });
    expect(linesOf(content, 'IFCPROJECT')).toHaveLength(2);
    for (const [type, value] of [['IFCQUANTITYAREA', '2.'], ['IFCQUANTITYVOLUME', '3.']]) {
      const records = linesOf(content, type);
      expect(records).toHaveLength(2);
      expect(records.every(line => line.includes(`,${value},`))).toBe(true);
    }
  });

  it.each([
    ['$', '.MILLI.', '1.E-323'],
    ['$', '.MILLI.', '1.E-400'],
    ['.MILLI.', '$', '1.E308'],
  ])('writes unrepresentable scaled measures as zero without unifying them (#12720, %s ← %s)', async (target, source, raw) => {
    const pset = guid('tiny');
    const withLength = (tag: string, prefix: string, value: string) => [
      ...building(tag, prefix),
      `#20=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(${value}),$);`,
      `#30=IFCPROPERTYSET('${pset}',$,'Pset_Length',$,(#20));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rd${tag}`)}',$,$,$,(#6),#30);`,
      `#40=IFCCARTESIANPOINT((${value},0.));`,
      `#41=IFCQUANTITYLENGTH('Length',$,$,${value},$);`,
    ];
    const a = await model('a', withLength('a', target, '0.'));
    const b = await model('b', withLength('b', source, raw));
    const content = await mergeBothWriters([a, b], { unitReconciliation: 'normalize' });
    expect(linesOf(content, 'IFCPROJECT')).toHaveLength(1);
    expect(linesOf(content, 'IFCPROPERTYSET')).toHaveLength(2);
    expect(linesOf(content, 'IFCPROPERTYSINGLEVALUE').at(-1)).toContain('IFCLENGTHMEASURE(0.)');
    const points = linesOf(content, 'IFCCARTESIANPOINT');
    const quantities = linesOf(content, 'IFCQUANTITYLENGTH');
    expect(points).toHaveLength(2);
    expect(quantities).toHaveLength(2);
    expect(points[1]).toContain('((0.,0.))');
    expect(quantities[1]).toContain(',0.,');
  });

  it('passes an overflowing coordinate token to the merge writer’s scaler (#12720)', async () => {
    const a = await model('a', building('a'));
    const b = await model('b', [...building('b', '.MILLI.'), '#40=IFCCARTESIANPOINT((1.E400,1000.));']);
    const content = await mergeBothWriters([a, b], { unitReconciliation: 'normalize' });
    expect(linesOf(content, 'IFCPROJECT')).toHaveLength(1);
    expect(linesOf(content, 'IFCCARTESIANPOINT')).toEqual([expect.stringContaining('((0.,1.))')]);
  });

  /** A wall with Pset_Own (A = `value`), its member at `memberId`, as a re-export would number it. */
  const withPset = (tag: string, value: string, memberId: number) => [
    ...building(tag),
    `#${memberId}=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('${value}'),$);`,
    `#30=IFCPROPERTYSET('${guid('pset')}',$,'Pset_Own',$,(#${memberId}));`,
    `#31=IFCRELDEFINESBYPROPERTIES('${guid('rdp')}',$,$,$,(#6),#30);`,
  ];

  it('retains distinct IFCINTEGER values beyond binary64 precision (#12648)', async () => {
    const integerSet = (tag: string, value: string) => withPset(tag, 'placeholder', 20)
      .map(line => line.replace("IFCLABEL('placeholder')", `IFCINTEGER(${value})`));
    const a = await model('a', integerSet('a', '9007199254740992'));
    const b = await model('b', integerSet('b', '9007199254740993'));
    const c = await model('c', integerSet('c', '+09007199254740993'));
    const edited = await merge([a, b]);
    expect(linesOf(edited.content, 'IFCPROPERTYSET')).toHaveLength(2);
    const respelled = await merge([b, c]);
    expect(linesOf(respelled.content, 'IFCPROPERTYSET')).toHaveLength(1);
  });

  it('unifies equivalent integer and real spellings of an exactly representable value', async () => {
    const realSet = (tag: string, value: string) => withPset(tag, 'placeholder', 20)
      .map(line => line.replace("IFCLABEL('placeholder')", `IFCREAL(${value})`));
    const a = await model('a', realSet('a', '1152921504606846976'));
    const b = await model('b', realSet('b', '1152921504606846976.0'));
    expect(linesOf((await merge([a, b])).content, 'IFCPROPERTYSET')).toHaveLength(1);
  });

  it('keeps a property set apart when only a member\'s value was edited', async () => {
    const { content, warnings } = await merge([await model('a', withPset('a', 'a', 20)), await model('b', withPset('b', 'changed', 21))]);
    const sets = linesOf(content, 'IFCPROPERTYSET');
    expect(sets).toHaveLength(2);
    const edited = sets.find(line => !line.includes(`'${guid('pset')}'`))!;
    const memberId = /\(#(\d+)\)\);$/.exec(edited)![1];
    expect(content).toContain(`#${memberId}=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('changed'),$);`);
    expect(linesOf(content, 'IFCWALL')).toHaveLength(1);
    // The one wall now carries both sets, each from its own model: kept, and said so.
    expect(linesOf(content, 'IFCRELDEFINESBYPROPERTIES')).toHaveLength(2);
    expect(keptApart(warnings)).toEqual([
      `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${guid('pset')}`,
      `1 element(s) now carry property sets of the same name from different models, all kept (#12648): ${WALL} now carries two Pset_Own: from model a and model b`,
    ]);
  });

  it('names an element with two same-name sets when the later one is assigned through a definition set', async () => {
    const viaSet = (line: string) => line.replace(',#30);', ',IFCPROPERTYSETDEFINITIONSET((#30)));');
    const typed = withPset('b', 'changed', 21).map(line => line.startsWith('#31=') ? viaSet(line) : line);
    const { warnings } = await merge([await model('a', withPset('a', 'a', 20)), await model('b', typed)]);
    expect(keptApart(warnings)).toEqual([
      `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${guid('pset')}`,
      `1 element(s) now carry property sets of the same name from different models, all kept (#12648): ${WALL} now carries two Pset_Own: from model a and model b`,
    ]);
  });

  it('names an element with two same-name sets when the later relation is wrapped across lines', async () => {
    const wrapped = withPset('b', 'changed', 21).map(line => line.startsWith('#31=') ? line.replace('$,(#6)', '$,\n(#6)') : line);
    const { warnings } = await merge([await model('a', withPset('a', 'a', 20)), await model('b', wrapped)]);
    expect(keptApart(warnings)).toEqual([
      `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${guid('pset')}`,
      `1 element(s) now carry property sets of the same name from different models, all kept (#12648): ${WALL} now carries two Pset_Own: from model a and model b`,
    ]);
  });

  it('still unifies a property set whose members are the same', async () => {
    const { content, warnings } = await merge([await model('a', withPset('a', 'a', 20)), await model('b', withPset('b', 'a', 21))]);
    expect(linesOf(content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(linesOf(content, 'IFCPROPERTYSINGLEVALUE')).toHaveLength(1);
    expect(dangling(content)).toEqual([]);
    expect(keptApart(warnings)).toEqual([]);
  });

  it('unifies a property set whose members are listed in another order: HasProperties is a SET', async () => {
    const twoMembers = (tag: string, list: string) => [
      ...building(tag),
      "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);",
      "#21=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);",
      `#30=IFCPROPERTYSET('${guid('pset')}',$,'Pset_Own',$,${list});`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid('rdp')}',$,$,$,(#6),#30);`,
    ];
    const { content, warnings } = await merge([await model('a', twoMembers('a', '(#20,#21)')), await model('b', twoMembers('b', '(#21,#20)'))]);
    expect(linesOf(content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(keptApart(warnings)).toEqual([]);
  });

  it('unifies a copy whose text is escaped another way', async () => {
    const a = building('a', '$', { wallName: 'Wand S\\X2\\00FC\\X0\\d' });
    const b = building('b', '$', { wallName: 'Wand S\\X\\FCd' }); // both `Wand Süd`
    const { content, warnings } = await merge([await model('a', a), await model('b', b)]);
    expect(linesOf(content, 'IFCWALL')).toHaveLength(1);
    expect(keptApart(warnings)).toEqual([]);
  });

  it('counts a later model\'s second copy of a GlobalId as the Rust writer does', async () => {
    // B repeats A's wall unchanged (unified) and again, edited, under the same GlobalId.
    const b = [...building('b'), `#9=IFCWALL('${WALL}',$,'Wall (copy)',$,$,$,$,'W-2',.STANDARD.);`];
    const { content, warnings } = await merge([await model('a', building('a')), await model('b', b)]);
    expect(linesOf(content, 'IFCWALL')).toHaveLength(2);
    expect(keptApart(warnings)).toEqual([
      `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${WALL}`,
    ]);
  });

  /** A building whose wall type holds `value`, typing `members`. */
  const wallTyped = (tag: string, value: string, members = '#6', extra: string[] = []) => [
    ...building(tag),
    ...extra,
    `#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('${value}'),$);`,
    `#30=IFCPROPERTYSET('${guid('tpset')}',$,'Pset_Type',$,(#20));`,
    `#40=IFCWALLTYPE('${guid('walltype')}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);`,
    `#41=IFCRELDEFINESBYTYPE('${guid('rdt')}',$,$,$,(${members}),#40);`,
  ];
  const tookType = (warnings: string[]) => warnings.filter(warning => warning.includes("take a later model's edited type"));
  /** The re-stamped wall type's id and GlobalId. */
  const editedType = (content: string) => {
    const edited = linesOf(content, 'IFCWALLTYPE').find(line => !line.includes(`'${guid('walltype')}'`))!;
    return [edited.split('=')[0], /'([^']+)'/.exec(edited)![1]];
  };

  it('re-stamps a wall type together with its edited property set, so the set is not orphaned', async () => {
    const { content, warnings } = await merge([await model('a', wallTyped('a', 'a')), await model('b', wallTyped('b', 'changed'))]);
    const types = linesOf(content, 'IFCWALLTYPE');
    expect(types).toHaveLength(2);
    const [editedId, editedGuid] = editedType(content);
    const edited = types.find(line => line.startsWith(`${editedId}=`))!;
    const setId = /,\(#(\d+)\),/.exec(edited)![1];
    const set = content.split('\n').find(line => line.startsWith(`#${setId}=`))!;
    expect(set).not.toContain(`'${guid('tpset')}'`);
    const memberId = /\(#(\d+)\)\);$/.exec(set)![1];
    expect(content).toContain(`#${memberId}=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('changed'),$);`);
    // The wall unified, and IsTypedBy is SET [0:1] (#5471): it keeps one typing relation, B's to the
    // edited type (#12741). A's relation typed only the wall, so it is not written.
    expect(linesOf(content, 'IFCRELDEFINESBYTYPE')).toEqual([expect.stringMatching(new RegExp(`,\\(#6\\),${editedId}\\);$`))]);
    // The wall changed type: said so.
    expect(keptApart(warnings)).toEqual([
      `2 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${guid('tpset')}, ${guid('walltype')}`,
      `1 occurrence(s) take a later model's edited type over an earlier model's type (#12648): wall ${WALL} typed by ${editedGuid} from model b`,
    ]);
  });

  it('types a new column and the unified wall by the edited type, and names only the wall', async () => {
    const column = `#9=IFCCOLUMN('${guid('column')}',$,'C',$,$,$,$,$,.COLUMN.);`;
    const b = wallTyped('b', 'changed', '#6,#9', [column]);
    const { content, warnings } = await merge([await model('a', wallTyped('a', 'a')), await model('b', b)]);
    const [editedId, editedGuid] = editedType(content);
    const columnId = linesOf(content, 'IFCCOLUMN')[0].split('=')[0];
    const typingEdited = linesOf(content, 'IFCRELDEFINESBYTYPE').filter(line => line.endsWith(`,${editedId});`));
    expect(typingEdited).toEqual([expect.stringContaining(`,(#6,${columnId}),`)]);
    expect(tookType(warnings)).toEqual([
      `1 occurrence(s) take a later model's edited type over an earlier model's type (#12648): wall ${WALL} typed by ${editedGuid} from model b`,
    ]);
  });

  it('names the model whose typing relation types the wall, and counts an occurrence once', async () => {
    // C repeats B's edit, so its type unifies onto B's re-stamped copy: B's relation types the wall, C's repeats it.
    const models = [await model('a', wallTyped('a', 'a')), await model('b', wallTyped('b', 'changed')), await model('c', wallTyped('c', 'changed'))];
    const { content, warnings } = await merge(models);
    expect(linesOf(content, 'IFCWALLTYPE')).toHaveLength(2);
    const [editedId, editedGuid] = editedType(content);
    expect(linesOf(content, 'IFCRELDEFINESBYTYPE')).toEqual([expect.stringMatching(new RegExp(`,\\(#6\\),${editedId}\\);$`))]);
    expect(tookType(warnings)).toEqual([
      `1 occurrence(s) take a later model's edited type over an earlier model's type (#12648): wall ${WALL} typed by ${editedGuid} from model b`,
    ]);
  });

  const typedWithNewSetGuid = (tag: string, setGuid: string, extra: string[] = []) => [
    ...building(tag),
    "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);",
    `#30=IFCPROPERTYSET('${guid(setGuid)}',$,'Pset_WallCommon',$,(#20));`,
    `#40=IFCWALLTYPE('${guid('walltype')}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);`,
    ...extra,
  ];

  it('unifies a type whose property set only got a new GlobalId on re-export, and writes that set once', async () => {
    const { content, warnings } = await merge([await model('a', typedWithNewSetGuid('a', 'p1')), await model('b', typedWithNewSetGuid('b', 'p2'))]);
    expect(linesOf(content, 'IFCWALLTYPE')).toHaveLength(1);
    // The later set and its member are named only by the unified type, so they are not written orphaned.
    expect(linesOf(content, 'IFCPROPERTYSET')).toEqual([expect.stringContaining(`'${guid('p1')}'`)]);
    expect(linesOf(content, 'IFCPROPERTYSINGLEVALUE')).toHaveLength(1);
    expect(keptApart(warnings)).toEqual([]);
  });

  it('still writes the later set of a unified type when another kept record names it', async () => {
    const related = [`#31=IFCRELDEFINESBYPROPERTIES('${guid('rdpb')}',$,$,$,(#6),#30);`];
    const { content } = await merge([await model('a', typedWithNewSetGuid('a', 'p1')), await model('b', typedWithNewSetGuid('b', 'p2', related))]);
    expect(linesOf(content, 'IFCWALLTYPE')).toHaveLength(1);
    const later = linesOf(content, 'IFCPROPERTYSET').find(line => line.includes(`'${guid('p2')}'`))!;
    expect(linesOf(content, 'IFCRELDEFINESBYPROPERTIES')[0]).toMatch(new RegExp(`,${later.split('=')[0]}\\);$`));
    expect(linesOf(content, 'IFCPROPERTYSINGLEVALUE')).toHaveLength(2);
  });

  it('still writes the later set when the record naming it has an apostrophe in a comment', async () => {
    const related = [`#31=IFCRELDEFINESBYPROPERTIES('${guid('rdpb')}',$,$,/* it's */$,(#6),#30);`];
    const { content } = await merge([await model('a', typedWithNewSetGuid('a', 'p1')), await model('b', typedWithNewSetGuid('b', 'p2', related))]);
    expect(dangling(content)).toEqual([]);
    expect(linesOf(content, 'IFCPROPERTYSET')).toHaveLength(2);
  });

  it('preserves an isolated property set when its duplicate type is outside the selection (#12648)', async () => {
    const typing = `#41=IFCRELDEFINESBYTYPE('${guid('rdt')}',$,$,$,(#6),#40);`;
    const a = await model('a', typedWithNewSetGuid('a', 'p1', [typing]));
    const b = await model('b', typedWithNewSetGuid('b', 'p2', []));
    const { content } = await merge([a, b], {
      visibleOnly: true,
      isolatedEntityIdsByModel: new Map([['b', new Set([30])]]),
    });
    expect(linesOf(content, 'IFCPROPERTYSET')).toContainEqual(expect.stringContaining(`'${guid('p2')}'`));
    expect(linesOf(content, 'IFCWALLTYPE')).toHaveLength(1);
    expect(dangling(content)).toEqual([]);
  });

  it('withholds the later set of a unified type when its only other namer is not visible', async () => {
    // The type reaches the visible wall; the relation names only the hidden door, so visibleOnly does not write it.
    const typing = (tag: string) => `#41=IFCRELDEFINESBYTYPE('${guid(`rdt${tag}`)}',$,$,$,(#6),#40);`;
    const related = [typing('b'), `#31=IFCRELDEFINESBYPROPERTIES('${guid('rdpb')}',$,$,$,(#7),#30);`];
    const models = [
      await model('a', typedWithNewSetGuid('a', 'p1', [typing('a')])),
      await model('b', typedWithNewSetGuid('b', 'p2', related)),
    ];
    const hiddenEntityIdsByModel = new Map([['b', new Set([7])]]);
    const { content } = await merge(models, { visibleOnly: true, hiddenEntityIdsByModel });
    expect(linesOf(content, 'IFCRELDEFINESBYPROPERTIES')).toEqual([]);
    expect(linesOf(content, 'IFCPROPERTYSET')).toEqual([expect.stringContaining(`'${guid('p1')}'`)]);
    expect(dangling(content)).toEqual([]);
  });

  it('writes a third model\'s set apart when the only matching copy was a withheld type set', async () => {
    // B's type unifies; its set repeats A's p2 with other content, so it is kept apart, then withheld with the type.
    // C's p2 set matches B's withheld one (1.0 == 1.00 in stepContentKey), which was never written, so C's own set is
    // written apart rather than unifying onto B's. Distinct member ids & equivalent spellings prove rdpc targets C's set.
    const sets = (tag: string, lines: string[]) => [...building(tag), ...lines];
    const a = sets('a', [
      "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCREAL(1.),$);",
      "#21=IFCPROPERTYSINGLEVALUE('A',$,IFCREAL(2.),$);",
      `#30=IFCPROPERTYSET('${guid('p1')}',$,'Pset_T',$,(#20));`,
      `#32=IFCPROPERTYSET('${guid('p2')}',$,'Pset_T',$,(#21));`,
      `#33=IFCRELDEFINESBYPROPERTIES('${guid('rdpa')}',$,$,$,(#7),#32);`,
      `#40=IFCWALLTYPE('${guid('walltype')}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);`,
    ]);
    const b = sets('b', [
      "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCREAL(1.0),$);",
      `#30=IFCPROPERTYSET('${guid('p2')}',$,'Pset_T',$,(#20));`,
      `#40=IFCWALLTYPE('${guid('walltype')}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);`,
    ]);
    const c = sets('c', [
      "#25=IFCPROPERTYSINGLEVALUE('A',$,IFCREAL(1.00),$);",
      `#35=IFCPROPERTYSET('${guid('p2')}',$,'Pset_T',$,(#25));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid('rdpc')}',$,$,$,(#6),#35);`,
    ]);
    const models = [await model('a', a), await model('b', b), await model('c', c)];
    const { content, warnings } = await merge(models, { dropEmptyContainers: true });
    expect(linesOf(content, 'IFCWALLTYPE')).toHaveLength(1);
    const psets = linesOf(content, 'IFCPROPERTYSET');
    expect(psets).toHaveLength(3);
    const idOf = (line: string) => line.slice(1, line.indexOf('='));
    const p1Id = idOf(psets.find(l => l.includes(`'${guid('p1')}'`))!);
    const p2Id = idOf(psets.find(l => l.includes(`'${guid('p2')}'`))!);
    const kept = psets.find(l => !l.includes(`'${guid('p1')}'`) && !l.includes(`'${guid('p2')}'`))!;
    const keptId = idOf(kept);
    const memberIdOf = (pset: string) => /\(#(\d+)\)\);$/.exec(pset)![1];
    const props = linesOf(content, 'IFCPROPERTYSINGLEVALUE');
    expect(props.find(l => l.startsWith(`#${memberIdOf(kept)}=`))).toContain('IFCREAL(1.00)');
    expect(psets.some(p => props.some(l => l.startsWith(`#${memberIdOf(p)}=`) && l.includes('IFCREAL(1.0)')))).toBe(false);
    const rels = linesOf(content, 'IFCRELDEFINESBYPROPERTIES');
    expect(rels).toHaveLength(2);
    expect(rels.some(l => l.includes(guid('rdpa')) && l.endsWith(`,#${p2Id});`))).toBe(true);
    expect(rels.some(l => l.includes(guid('rdpc')) && l.endsWith(`,#${keptId});`))).toBe(true);
    expect(linesOf(content, 'IFCWALLTYPE')[0]).toContain(`(#${p1Id})`);
    expect(dangling(content)).toEqual([]);
    expect(keptApart(warnings)).toEqual([
      `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${guid('p2')}`,
    ]);
  });

  it('finishes a merge whose type names itself among its property sets', async () => {
    const looped = (tag: string) => [...building(tag), `#40=IFCWALLTYPE('${guid('walltype')}',$,'T',$,$,(#40),$,$,$,.NOTDEFINED.);`];
    const { content } = await merge([await model('a', looped('a')), await model('b', looped('b'))]);
    expect(linesOf(content, 'IFCWALLTYPE')).toHaveLength(1);
  });

  it('unifies a third model onto the second model\'s matching re-stamped copy', async () => {
    const edited = { wallName: 'Wall (edited)' };
    const models = [await model('a', building('a')), await model('b', building('b', '$', edited)), await model('c', building('c', '$', edited))];
    const { content, warnings } = await merge(models);
    const walls = linesOf(content, 'IFCWALL');
    expect(walls).toHaveLength(2);
    expect(walls.filter(line => line.includes("'Wall (edited)'"))).toHaveLength(1);
    expect(keptApart(warnings)).toEqual([
      `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${WALL}`,
    ]);
  });

  it('withholds the shape and placement of a repeat unified onto a re-stamped copy', async () => {
    // C repeats B's edited wall exactly, so it unifies onto B's copy, not A's original.
    const shaped = (tag: string, wallName: string) => [
      ...building(tag).filter(line => !line.startsWith('#6=')),
      '#9=IFCCARTESIANPOINT((0.,0.,0.));',
      '#10=IFCAXIS2PLACEMENT3D(#9,$,$);',
      '#11=IFCLOCALPLACEMENT($,#10);',
      '#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,\'Model\',3,1.E-05,#10,$);',
      '#13=IFCCARTESIANPOINT((1.,0.,0.));',
      '#14=IFCPOLYLINE((#9,#13));',
      "#15=IFCSHAPEREPRESENTATION(#12,'Axis','Curve2D',(#14));",
      '#16=IFCPRODUCTDEFINITIONSHAPE($,$,(#15));',
      `#6=IFCWALL('${WALL}',$,'${wallName}',$,$,#11,#16,'W-1',.STANDARD.);`,
    ];
    const models = [await model('a', shaped('a', 'Wall')), await model('b', shaped('b', 'Wall (edited)')), await model('c', shaped('c', 'Wall (edited)'))];
    const { content } = await merge(models);
    expect(linesOf(content, 'IFCWALL')).toHaveLength(2);
    expect(linesOf(content, 'IFCPRODUCTDEFINITIONSHAPE')).toHaveLength(2);
    expect(linesOf(content, 'IFCSHAPEREPRESENTATION')).toHaveLength(2);
  });

  /** A project whose own site holds only an edited copy of the wall. */
  const siteWithWall = (tag: string) => [
    `#1=IFCPROJECT('${guid(`p${tag}`)}',$,'P',$,$,$,$,$,$);`,
    `#2=IFCSITE('${guid(`site${tag}`)}',$,'Site ${tag}',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
    `#3=IFCRELAGGREGATES('${guid(`ra${tag}`)}',$,$,$,#1,(#2));`,
    `#4=IFCWALL('${WALL}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
    `#5=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(`rc${tag}`)}',$,$,$,(#4),#2);`,
  ];

  it('the dropEmptyContainers planner unifies onto a re-stamped copy as the emit pass does', async () => {
    // C's wall unifies onto B's re-stamped copy, which B's site already holds,
    // so C's site holds nothing once merged and is dropped.
    const models = [await model('a', building('a')), await model('b', siteWithWall('b')), await model('c', siteWithWall('c'))];
    const { content } = await merge(models, { dropEmptyContainers: true, mergeSites: 'by-name' });
    expect(content).toContain(guid('siteb'));
    expect(content).not.toContain(guid('sitec'));
    expect(linesOf(content, 'IFCWALL')).toHaveLength(2);
  });

  it('the dropEmptyContainers planner sees the copies a model repeating a GlobalId makes', async () => {
    // B holds the wall twice: edited (kept apart, a copy, in B's site) and unedited. C and D repeat
    // the edit, so both unify onto B's copy, which B's site already holds: their sites hold nothing.
    const b = [...siteWithWall('b'), `#9=IFCWALL('${WALL}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`];
    const models = [await model('a', building('a')), await model('b', b), await model('c', siteWithWall('c')), await model('d', siteWithWall('d'))];
    const { content } = await merge(models, { dropEmptyContainers: true, mergeSites: 'by-name' });
    expect(content).toContain(guid('siteb'));
    expect(content).not.toContain(guid('sitec'));
    expect(content).not.toContain(guid('sited'));
    expect(linesOf(content, 'IFCWALL').filter(line => line.includes("'Wall (edited)'"))).toHaveLength(1);
  });

  it('the dropEmptyContainers planner reaches the same verdict as the emit pass', async () => {
    // B's own site holds only an edited copy of A's wall. The emit pass keeps
    // that wall apart and writes B's containment of it, so the planner must
    // not resolve the wall onto A's (whose containment would then make B's
    // edge redundant) and drop B's site as empty.
    const { content } = await merge([await model('a', building('a')), await model('b', siteWithWall('b'))], { dropEmptyContainers: true, mergeSites: 'by-name' });
    expect(content).toContain(guid('siteb'));
    const edited = linesOf(content, 'IFCWALL').find(line => line.includes("'Wall (edited)'"))!;
    const editedId = edited.slice(1, edited.indexOf('='));
    expect(linesOf(content, 'IFCRELCONTAINEDINSPATIALSTRUCTURE').filter(line => new RegExp(`[(,]#${editedId}[,)]`).test(line))).toHaveLength(1);
  });

  it('keeps a property set apart when a child inside a nested IfcComplexProperty changes, and unifies identical trees', async () => {
    const psetGuid = guid('psetcomplex');
    const withComplex = (tag: string, leaf: string, reversed = false) => [
      ...building(tag),
      `#20=IFCPROPERTYSINGLEVALUE('Leaf',$,IFCLABEL('${leaf}'),$);`,
      "#21=IFCPROPERTYSINGLEVALUE('Peer',$,IFCLABEL('same'),$);",
      reversed
        ? "#22=IFCCOMPLEXPROPERTY('Inner',$,'Usage',(#21,#20));"
        : "#22=IFCCOMPLEXPROPERTY('Inner',$,'Usage',(#20,#21));",
      "#23=IFCCOMPLEXPROPERTY('Outer',$,'Usage',(#22));",
      `#30=IFCPROPERTYSET('${psetGuid}',$,'Pset_Nested',$,(#23));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rd${tag}`)}',$,$,$,(#6),#30);`,
    ];

    const edited = await merge([await model('a', withComplex('a', 'v1')), await model('b', withComplex('b', 'v2'))]);
    expect(linesOf(edited.content, 'IFCPROPERTYSET')).toHaveLength(2);
    expect(edited.content).toContain("IFCLABEL('v1')");
    expect(edited.content).toContain("IFCLABEL('v2')");
    expect(dangling(edited.content)).toEqual([]);
    expect(keptApart(edited.warnings).some(w => w.includes(psetGuid))).toBe(true);

    const same = await merge([await model('a', withComplex('a', 'v1', false)), await model('b', withComplex('b', 'v1', true))]);
    expect(linesOf(same.content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(keptApart(same.warnings)).toEqual([]);
  });

  it('handles cyclic IfcComplexProperty trees and edited IfcPhysicalComplexQuantity leaves safely', async () => {
    const psetGuid = guid('psetcycle');
    const cyclic = (tag: string, idA: number, idB: number) => [
      ...building(tag),
      `#${idA}=IFCCOMPLEXPROPERTY('LoopA',$,'Usage',(#${idB}));`,
      `#${idB}=IFCCOMPLEXPROPERTY('LoopB',$,'Usage',(#${idA}));`,
      `#30=IFCPROPERTYSET('${psetGuid}',$,'Pset_Cycle',$,(#${idA}));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rcy${tag}`)}',$,$,$,(#6),#30);`,
    ];
    const looped = await merge([await model('a', cyclic('a', 20, 21)), await model('b', cyclic('b', 50, 51))]);
    expect(linesOf(looped.content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(linesOf(looped.content, 'IFCCOMPLEXPROPERTY')).toHaveLength(2); // the later cycle has no owner left (#12718)
    expect(dangling(looped.content)).toEqual([]);
    expect(keptApart(looped.warnings)).toEqual([]);
    // A cycle another written set still names is kept whole.
    const named = [...cyclic('b', 50, 51), `#35=IFCPROPERTYSET('${guid('psetlive')}',$,'Pset_Live',$,(#50));`, `#36=IFCRELDEFINESBYPROPERTIES('${guid('rlive')}',$,$,$,(#7),#35);`];
    const live = await merge([await model('a', cyclic('a', 20, 21)), await model('b', named)]);
    expect(linesOf(live.content, 'IFCPROPERTYSET')).toHaveLength(2);
    expect(linesOf(live.content, 'IFCCOMPLEXPROPERTY')).toHaveLength(4);
    expect(dangling(live.content)).toEqual([]);

    const qtoGuid = guid('qtocomplex');
    const withQto = (tag: string, length: string) => [
      ...building(tag),
      `#20=IFCQUANTITYLENGTH('Width',$,$,${length},$);`,
      "#21=IFCPHYSICALCOMPLEXQUANTITY('Sub',$,(#20),'Part',$,$);",
      `#30=IFCELEMENTQUANTITY('${qtoGuid}',$,'Qto_Nested',$,$,(#21));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rq${tag}`)}',$,$,$,(#6),#30);`,
    ];
    const editedQto = await merge([await model('a', withQto('a', '1.5')), await model('b', withQto('b', '2.5'))]);
    expect(linesOf(editedQto.content, 'IFCELEMENTQUANTITY')).toHaveLength(2);
    expect(keptApart(editedQto.warnings).some(w => w.includes(qtoGuid))).toBe(true);

    const sameQto = await merge([await model('a', withQto('a', '1.5')), await model('b', withQto('b', '1.50'))]);
    expect(linesOf(sameQto.content, 'IFCELEMENTQUANTITY')).toHaveLength(1);
    expect(keptApart(sameQto.warnings)).toEqual([]);

    // 30-level shared diamond DAG (60 compound records, 2^30 paths): linear-time memoized digest.
    const dagGuid = guid('psetdag');
    const diamond = (tag: string, leaf: string) => {
      const nodes: string[] = [];
      for (let level = 0; level < 30; level++) {
        const a = 20 + level * 2;
        const b = a + 1;
        const children = level === 29 ? '(#200)' : `(#${a + 2},#${a + 3})`;
        nodes.push(`#${a}=IFCCOMPLEXPROPERTY('A${level}',$,'U',${children});`);
        nodes.push(`#${b}=IFCCOMPLEXPROPERTY('B${level}',$,'U',${children});`);
      }
      return [
        ...building(tag),
        ...nodes,
        `#200=IFCPROPERTYSINGLEVALUE('Leaf',$,IFCLABEL('${leaf}'),$);`,
        `#201=IFCPROPERTYSET('${dagGuid}',$,'Pset_Dag',$,(#20,#21));`,
        `#202=IFCRELDEFINESBYPROPERTIES('${guid(`rdg${tag}`)}',$,$,$,(#6),#201);`,
      ];
    };
    const dagSame = await merge([await model('a', diamond('a', 'v1')), await model('b', diamond('b', 'v1'))]);
    expect(linesOf(dagSame.content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(keptApart(dagSame.warnings)).toEqual([]);
    const dagEdit = await merge([await model('a', diamond('a', 'v1')), await model('b', diamond('b', 'v2'))]);
    expect(linesOf(dagEdit.content, 'IFCPROPERTYSET')).toHaveLength(2);
    expect(keptApart(dagEdit.warnings).some(w => w.includes(dagGuid))).toBe(true);

    // Chains deeper than MAX_COMPOUND_DEPTH finish safely and stay separate rather than unifying unverified content.
    const deepGuid = guid('psetdeep');
    const deepChain = (tag: string) => {
      const chain = Array.from({ length: 40 }, (_, i) => `#${20 + i}=IFCCOMPLEXPROPERTY('L${i + 1}',$,'U',(#${21 + i}));`);
      return [
        ...building(tag),
        ...chain,
        "#60=IFCPROPERTYSINGLEVALUE('Deep',$,IFCLABEL('v'),$);",
        `#70=IFCPROPERTYSET('${deepGuid}',$,'Pset_Deep',$,(#20));`,
        `#71=IFCRELDEFINESBYPROPERTIES('${guid(`rdeep${tag}`)}',$,$,$,(#6),#70);`,
      ];
    };
    const deep = await merge([await model('a', deepChain('a')), await model('b', deepChain('b'))]);
    expect(linesOf(deep.content, 'IFCPROPERTYSET')).toHaveLength(2);
    expect(keptApart(deep.warnings).some(w => w.includes(deepGuid))).toBe(true);
  });

  it('compares content for IfcProjectLibrary rather than treating it as a shared container', async () => {
    const libGuid = guid('projlib');
    const withLibrary = (tag: string, name: string) => [
      ...building(tag),
      `#20=IFCPROJECTLIBRARY('${libGuid}',$,'${name}',$,$,$,$,(#3),$);`,
    ];

    const edited = await merge([await model('a', withLibrary('a', 'Lib A')), await model('b', withLibrary('b', 'Lib B'))]);
    const libs = linesOf(edited.content, 'IFCPROJECTLIBRARY');
    expect(libs).toHaveLength(2);
    expect(libs.some(l => l.includes("'Lib A'"))).toBe(true);
    expect(libs.some(l => l.includes("'Lib B'"))).toBe(true);
    expect(keptApart(edited.warnings)).toEqual([
      `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${libGuid}`,
    ]);

    const same = await merge([await model('a', withLibrary('a', 'Lib A')), await model('b', withLibrary('b', 'Lib A'))]);
    expect(linesOf(same.content, 'IFCPROJECTLIBRARY')).toHaveLength(1);
    expect(keptApart(same.warnings)).toEqual([]);
  });

  it('re-stamps a later local duplicate after an edited copy under A\'s GlobalId (matches Rust first_local)', async () => {
    const b = [
      ...building('b', '$', { wallName: 'Wall (edited)' }),
      `#9=IFCWALL('${WALL}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`,
    ];
    const { content, warnings } = await merge([await model('a', building('a')), await model('b', b)]);
    const walls = linesOf(content, 'IFCWALL');
    expect(walls).toHaveLength(3);
    expect(walls.filter(l => l.includes("'Wall (edited)'"))).toHaveLength(1);
    const wallGuids = walls.map(l => /IFCWALL\(\s*'([0-9A-Za-z_$]{22})'/.exec(l)?.[1]);
    expect(wallGuids.every((g): g is string => typeof g === 'string' && g.length === 22)).toBe(true);
    expect(new Set(wallGuids).size).toBe(3);
    expect(wallGuids.filter(g => g === WALL)).toHaveLength(1);
    expect(keptApart(warnings)).toEqual([
      `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${WALL}`,
    ]);
  });

  it('preserves LIST order for IfcReinforcementDefinitionProperties and keeps non-finite REALs apart', async () => {
    const rdpGuid = guid('rdplist');
    const withRdp = (tag: string, list: string) => [
      ...building(tag),
      '#20=IFCSECTIONREINFORCEMENTPROPERTIES(0.,10.,$,$,.NOTDEFINED.,(#22));',
      '#21=IFCSECTIONREINFORCEMENTPROPERTIES(10.,20.,$,$,.NOTDEFINED.,(#22));',
      "#22=IFCREINFORCEMENTBARPROPERTIES('B',1.,'S',$,$,$);",
      `#30=IFCREINFORCEMENTDEFINITIONPROPERTIES('${rdpGuid}',$,'R',$,'Desc',${list});`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rrd${tag}`)}',$,$,$,(#6),#30);`,
    ];
    const reversed = await merge([await model('a', withRdp('a', '(#20,#21)')), await model('b', withRdp('b', '(#21,#20)'))]);
    expect(linesOf(reversed.content, 'IFCREINFORCEMENTDEFINITIONPROPERTIES')).toHaveLength(2);
    expect(keptApart(reversed.warnings).some(w => w.includes(rdpGuid))).toBe(true);
    const identical = await merge([await model('a', withRdp('a', '(#20,#21)')), await model('b', withRdp('b', '(#20,#21)'))]);
    expect(linesOf(identical.content, 'IFCREINFORCEMENTDEFINITIONPROPERTIES')).toHaveLength(1);
    expect(keptApart(identical.warnings)).toEqual([]);

    const inf = await merge([
      await model('a', building('a', '$', { door: `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,1.E400,0.9,.DOOR.,$,$);` })),
      await model('b', building('b', '$', { door: `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,2.E400,0.9,.DOOR.,$,$);` })),
    ]);
    expect(linesOf(inf.content, 'IFCDOOR')).toHaveLength(2);
    expect(keptApart(inf.warnings).some(w => w.includes(DOOR))).toBe(true);
  });

  it('unifies when re-merging a kept-apart copy under its minted GlobalId', async () => {
    const first = await merge([
      await model('a', building('a')),
      await model('b', building('b', '$', { wallName: 'Wall (edited)' })),
    ]);
    const editedLine = linesOf(first.content, 'IFCWALL').find(l => l.includes("'Wall (edited)'"))!;
    const minted = /'([^']{22})'/.exec(editedLine)![1];
    expect(minted).not.toBe(WALL);

    const firstLines = first.content.split('\n').filter(l => /^#\d+=/.test(l));
    const c = building('c', '$', { wallName: 'Wall (edited)' });
    c[5] = `#6=IFCWALL('${minted}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`;
    const remerged = await merge([await model('ab', firstLines), await model('c', c)]);
    expect(linesOf(remerged.content, 'IFCWALL')).toHaveLength(2);
    expect(keptApart(remerged.warnings)).toEqual([]);
  });

  it('enforces the compound depth limit identically regardless of member order', async () => {
    const psetGuid = guid('psetbound');
    const make = (tag: string, list: string) => [
      ...building(tag),
      ...Array.from({ length: 31 }, (_, i) => `#${20 + i}=IFCCOMPLEXPROPERTY('L${20 + i}',$,'U',(#${21 + i}));`),
      "#51=IFCCOMPLEXPROPERTY('L51',$,'U',(#60));",
      "#60=IFCCOMPLEXPROPERTY('Shared',$,'U',(#61));",
      "#61=IFCPROPERTYSINGLEVALUE('Leaf',$,IFCLABEL('v'),$);",
      `#70=IFCPROPERTYSET('${psetGuid}',$,'Pset_Depth',$,${list});`,
      `#71=IFCRELDEFINESBYPROPERTIES('${guid(`rdp${tag}`)}',$,$,$,(#6),#70);`,
    ];
    const overA = await merge([await model('a', make('a', '(#60,#20)')), await model('b', make('b', '(#60,#20)'))]);
    const overB = await merge([await model('a', make('a', '(#20,#60)')), await model('b', make('b', '(#60,#20)'))]);
    expect(linesOf(overA.content, 'IFCPROPERTYSET')).toHaveLength(2);
    expect(linesOf(overB.content, 'IFCPROPERTYSET')).toHaveLength(2);
    const ok = await merge([await model('a', make('a', '(#60,#21)')), await model('b', make('b', '(#21,#60)'))]);
    expect(linesOf(ok.content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(keptApart(ok.warnings)).toEqual([]);
  });

  it('strips a duplicate typing rel for the same edited type without emitting a false retype warning', async () => {
    const wtGuid = guid('walltype');
    const w2Guid = guid('wall2');
    const a = [
      ...building('a'),
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);`,
      `#41=IFCRELDEFINESBYTYPE('${guid('rdta')}',$,$,$,(#6),#40);`,
    ];
    const editedWithW2 = (tag: string) => [
      ...building(tag),
      `#10=IFCWALL('${w2Guid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);`,
      `#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(`rc2${tag}`)}',$,$,$,(#10),#4);`,
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT B',$,$,$,$,$,$,.STANDARD.);`,
      `#41=IFCRELDEFINESBYTYPE('${guid(`rdt${tag}`)}',$,$,$,(#10),#40);`,
    ];
    const { content, warnings } = await merge([
      await model('a', a),
      await model('b', editedWithW2('b')),
      await model('c', editedWithW2('c')),
    ]);
    expect(linesOf(content, 'IFCWALLTYPE')).toHaveLength(2);
    expect(linesOf(content, 'IFCRELDEFINESBYTYPE')).toHaveLength(2);
    expect(tookType(warnings)).toEqual([]);
  });

  it('does not let a hidden local duplicate block a visible copy from unifying under visibleOnly', async () => {
    const b = building('b');
    b[5] = `#6=IFCWALL('${WALL}',$,'Hidden Dup',$,$,$,$,'W-H',.STANDARD.);`;
    b[7] = `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rcb')}',$,$,$,(#6,#9,#7),#4);`;
    b.push(`#9=IFCWALL('${WALL}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`);
    const { content, warnings } = await merge(
      [await model('a', building('a')), await model('b', b)],
      { visibleOnly: true, hiddenEntityIdsByModel: new Map([['b', new Set([6])]]) },
    );
    expect(linesOf(content, 'IFCWALL')).toHaveLength(1);
    expect(keptApart(warnings)).toEqual([]);
  });

  it('drops a later empty site when an earlier model had a hidden duplicate of a newly introduced GlobalId', async () => {
    const newGuid = guid('wallnew');
    const b = building('b');
    b.push(`#60=IFCWALL('${newGuid}',$,'Hidden Dup',$,$,$,$,'W-H',.STANDARD.);`);
    b.push(`#61=IFCWALL('${newGuid}',$,'New Wall',$,$,$,$,'W-N',.STANDARD.);`);
    b[7] = `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rcb')}',$,$,$,(#6,#7,#60,#61),#4);`;
    const c = [
      `#1=IFCPROJECT('${guid('pc')}',$,'P',$,$,$,$,$,$);`,
      `#2=IFCSITE('${guid('sitec')}',$,'Site c',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#3=IFCRELAGGREGATES('${guid('rac')}',$,$,$,#1,(#2));`,
      `#4=IFCWALL('${newGuid}',$,'New Wall',$,$,$,$,'W-N',.STANDARD.);`,
      `#5=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rcc')}',$,$,$,(#4),#2);`,
    ];
    const { content, warnings } = await merge(
      [await model('a', building('a')), await model('b', b), await model('c', c)],
      {
        visibleOnly: true,
        hiddenEntityIdsByModel: new Map([['b', new Set([60])]]),
        dropEmptyContainers: true,
        mergeSites: 'by-name',
      },
    );
    expect(content).not.toContain(guid('sitec'));
    const newWalls = linesOf(content, 'IFCWALL').filter(l => l.includes(newGuid));
    expect(newWalls).toHaveLength(1);
    expect(newWalls[0]).toContain("'New Wall'");
    expect(dangling(content)).toEqual([]);
    expect(keptApart(warnings)).toEqual([]);
  });

  it('reports duplicate same-name property sets when RelatedObjects contains inline STEP comments', async () => {
    const psetGuid = guid('psetcmt');
    const a = [
      ...building('a'),
      "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('v1'),$);",
      `#30=IFCPROPERTYSET('${psetGuid}',$,'Pset_Comment',$,(#20));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid('rdpa')}',$,$,$,(#7),#30);`,
    ];
    const b = [
      ...building('b'),
      "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('v2'),$);",
      `#30=IFCPROPERTYSET('${psetGuid}',$,/* note */'Pset_Comment',$,(#20));`,
      `#31 /* rel */ =IFCRELDEFINESBYPROPERTIES('${guid('rdpb')}',$,$,$,(#6,/* note */#7),#30);`,
    ];
    const { content, warnings } = await merge([await model('a', a), await model('b', b)]);
    expect(linesOf(content, 'IFCPROPERTYSET')).toHaveLength(2);
    expect(keptApart(warnings)).toEqual([
      `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${psetGuid}`,
      `1 element(s) now carry property sets of the same name from different models, all kept (#12648): ${DOOR} now carries two Pset_Comment: from model a and model b`,
    ]);
  });

  it('preserves an explicitly selected property set even when its matching type is also selected and unifies', async () => {
    const typing = `#41=IFCRELDEFINESBYTYPE('${guid('rdt')}',$,$,$,(#6),#40);`;
    const withType = (tag: string, setGuid: string, extra: string[] = []) => [
      ...building(tag),
      "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);",
      `#30=IFCPROPERTYSET('${guid(setGuid)}',$,'Pset_T',$,(#20));`,
      `#40=IFCWALLTYPE('${guid('walltype')}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);`,
      ...extra,
    ];
    const a = await model('a', withType('a', 'p1', [typing]));
    const b = await model('b', withType('b', 'p2'));
    // Selecting both #30 and #40 in B: #40 unifies onto A's #40, but #30 (and its member #20) must survive.
    const both = await merge([a, b], {
      visibleOnly: true,
      isolatedEntityIdsByModel: new Map([['b', new Set([30, 40])]]),
    });
    expect(linesOf(both.content, 'IFCWALLTYPE')).toHaveLength(1);
    const psets = linesOf(both.content, 'IFCPROPERTYSET');
    expect(psets).toHaveLength(2);
    expect(psets).toContainEqual(expect.stringContaining(`'${guid('p2')}'`));
    expect(dangling(both.content)).toEqual([]);

    // Selecting only #40 (not #30) still withholds #30 when #40 unifies.
    const typeOnly = await merge([a, b], {
      visibleOnly: true,
      isolatedEntityIdsByModel: new Map([['b', new Set([40])]]),
    });
    expect(linesOf(typeOnly.content, 'IFCWALLTYPE')).toHaveLength(1);
    expect(linesOf(typeOnly.content, 'IFCPROPERTYSET')).toEqual([expect.stringContaining(`'${guid('p1')}'`)]);
    expect(dangling(typeOnly.content)).toEqual([]);
  });

  it('distinguishes explicit property units from inherited $ units while unifying equal explicit units', async () => {
    const psetGuid = guid('psetunit');
    const withInherited = (tag: string) => [
      ...building(tag),
      "#20=IFCPROPERTYSINGLEVALUE('Thickness',$,IFCLENGTHMEASURE(1.),$);",
      `#30=IFCPROPERTYSET('${psetGuid}',$,'Pset_Unit',$,(#20));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rdu${tag}`)}',$,$,$,(#6),#30);`,
    ];
    const withExplicitMm = (tag: string, unitId: number) => [
      ...building(tag),
      `#${unitId}=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`,
      `#20=IFCPROPERTYSINGLEVALUE('Thickness',$,IFCLENGTHMEASURE(1.),#${unitId});`,
      `#30=IFCPROPERTYSET('${psetGuid}',$,'Pset_Unit',$,(#20));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rdu${tag}`)}',$,$,$,(#6),#30);`,
    ];
    // Inherited metre ($) vs explicit millimetre (#50) must stay apart and warn.
    const diff = await merge([await model('a', withInherited('a')), await model('b', withExplicitMm('b', 50))]);
    expect(linesOf(diff.content, 'IFCPROPERTYSET')).toHaveLength(2);
    expect(keptApart(diff.warnings).some(w => w.includes(psetGuid))).toBe(true);

    // Matching explicit millimetre units at different local ids (#50 vs #99) still unify.
    const sameExplicit = await merge([await model('a', withExplicitMm('a', 50)), await model('b', withExplicitMm('b', 99))]);
    expect(linesOf(sameExplicit.content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(keptApart(sameExplicit.warnings)).toEqual([]);
  });

  it('bounds total expanded key bytes when many type sets share one large IfcPropertyListValue', async () => {
    const wtGuid = guid('walltypebig');
    const bigPayload = `'${'X'.repeat(16384)}'`;
    const makeBig = (tag: string) => {
      const lines = [
        ...building(tag),
        `#20=IFCPROPERTYLISTVALUE('Big',$,(IFCLABEL(${bigPayload}),IFCLABEL(${bigPayload})),$);`,
      ];
      const setRefs: string[] = [];
      for (let i = 0; i < 40; i++) {
        const id = 100 + i;
        lines.push(`#${id}=IFCPROPERTYSET('${guid(`bs${tag}${i}`)}',$,'Pset_${i}',$,(#20));`);
        setRefs.push(`#${id}`);
      }
      lines.push(`#40=IFCWALLTYPE('${wtGuid}',$,'WT',$,$,(${setRefs.join(',')}),$,$,$,.STANDARD.);`);
      return lines;
    };
    // 40 sets × ~32 KiB shared list exceeds the 1 MiB key-byte budget -> unverified -> kept apart without throwing.
    const res = await merge([await model('a', makeBig('a')), await model('b', makeBig('b'))]);
    expect(linesOf(res.content, 'IFCWALLTYPE')).toHaveLength(2);
    expect(keptApart(res.warnings).some(w => w.includes(wtGuid))).toBe(true);
  });

  it('keeps a cross-schema type with a different property set apart and keeps its set (#12720)', async () => {
    const wtGuid = guid('walltypex');
    const a = [
      ...building('a'),
      "#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('30'),$);",
      `#30=IFCPROPERTYSET('${guid('xp1')}',$,'Pset_WallCommon',$,(#20));`,
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);`,
      `#41=IFCRELDEFINESBYTYPE('${guid('xrdta')}',$,$,$,(#6),#40);`,
    ];
    const b = [
      ...building('b'),
      "#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('60'),$);",
      `#30=IFCPROPERTYSET('${guid('xp2')}',$,'Pset_WallCommon',$,(#20));`,
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);`,
    ];
    const { content, warnings } = await merge(
      [await model('a', a, 'IFC4'), await model('b', b, 'IFC4X3')],
      { schema: 'IFC4X3' },
    );
    expect(linesOf(content, 'IFCWALLTYPE')).toHaveLength(2);
    expect(keptApart(warnings).some(w => w.includes(wtGuid))).toBe(true);
    const psets = linesOf(content, 'IFCPROPERTYSET');
    expect(psets).toHaveLength(2);
    const xp2Line = psets.find(l => l.includes(`'${guid('xp2')}'`));
    expect(xp2Line).toBeDefined();
    const memberId = /\(\s*#(\d+)\s*\)\s*\)\s*;/.exec(xp2Line!)?.[1];
    expect(memberId).toBeDefined();
    const memberLine = content.split('\n').find(l => l.startsWith(`#${memberId}=`));
    expect(memberLine).toContain("IFCLABEL('60')");
    expect(dangling(content)).toEqual([]);
  });

  it('drops C\'s empty site when C re-merges B\'s edited wall under its minted GlobalId', async () => {
    const siteWithEditedWall = (tag: string, wallGuid: string) => [
      `#1=IFCPROJECT('${guid(`pm${tag}`)}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCSITE('${guid(`sitem${tag}`)}',$,'Site ${tag}',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#5=IFCRELAGGREGATES('${guid(`ram${tag}`)}',$,$,$,#1,(#4));`,
      `#6=IFCWALL('${wallGuid}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(`rcm${tag}`)}',$,$,$,(#6),#4);`,
    ];
    // Discover the minted GlobalId H that B gets for WALL.
    const first = await merge([await model('a', building('a')), await model('b', siteWithEditedWall('b', WALL))]);
    const editedWall = linesOf(first.content, 'IFCWALL').find(l => l.includes("'Wall (edited)'"))!;
    const minted = /IFCWALL\(\s*'([0-9A-Za-z_$]{22})'/.exec(editedWall)![1];
    expect(minted).not.toBe(WALL);

    // Model C carries the same edited wall already under minted GlobalId H; Model D still uses WALL.
    const { content } = await merge(
      [
        await model('a', building('a')),
        await model('b', siteWithEditedWall('b', WALL)),
        await model('c', siteWithEditedWall('c', minted)),
        await model('d', siteWithEditedWall('d', WALL)),
      ],
      { dropEmptyContainers: true, mergeSites: 'by-name' },
    );
    expect(content).toContain(guid('sitemb'));
    expect(content).not.toContain(guid('sitemc'));
    expect(content).not.toContain(guid('sitemd'));
    expect(linesOf(content, 'IFCWALL')).toHaveLength(2);
    expect(dangling(content)).toEqual([]);
  });

  it('refuses content keys for underflowing non-zero REAL literals while unifying authored zeroes', async () => {
    const psetGuid = guid('psetuf');
    const withReal = (tag: string, literal: string) => [
      ...building(tag),
      `#20=IFCPROPERTYSINGLEVALUE('Tiny',$,IFCREAL(${literal}),$);`,
      `#30=IFCPROPERTYSET('${psetGuid}',$,'Pset_Real',$,(#20));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rduf${tag}`)}',$,$,$,(#6),#30);`,
    ];
    const underflow = await merge([await model('a', withReal('a', '1.E-400')), await model('b', withReal('b', '2.E-400'))]);
    expect(linesOf(underflow.content, 'IFCPROPERTYSET')).toHaveLength(2);
    expect(keptApart(underflow.warnings).some(w => w.includes(psetGuid))).toBe(true);

    const zero = await merge([await model('a', withReal('a', '0.')), await model('b', withReal('b', '-0.0E5'))]);
    expect(linesOf(zero.content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(keptApart(zero.warnings)).toEqual([]);
  });

  it('records winning RelatingType with leading STEP comment trivia without a false retype warning', async () => {
    const wtGuid = guid('walltypecmt');
    const w2Guid = guid('wall2cmt');
    const a = [
      ...building('a'),
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);`,
      `#41=IFCRELDEFINESBYTYPE('${guid('rdtca')}',$,$,$,(#6),#40);`,
    ];
    const editedWithW2 = (tag: string, typeRef: string) => [
      ...building(tag),
      `#10=IFCWALL('${w2Guid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);`,
      `#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(`rc2c${tag}`)}',$,$,$,(#10),#4);`,
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT B',$,$,$,$,$,$,.STANDARD.);`,
      `#41=IFCRELDEFINESBYTYPE('${guid(`rdtc${tag}`)}',$,$,$,(#10),${typeRef});`,
    ];
    const { content, warnings } = await merge([
      await model('a', a),
      await model('b', editedWithW2('b', '/* note */#40')),
      await model('c', editedWithW2('c', '#40')),
    ]);
    expect(linesOf(content, 'IFCWALLTYPE')).toHaveLength(2);
    expect(linesOf(content, 'IFCRELDEFINESBYTYPE')).toHaveLength(2);
    expect(tookType(warnings)).toEqual([]);
  });

  it('folds into and strips hidden members from comment-prefixed relationship list slots', async () => {
    const wtGuid = guid('walltypecf');
    const w2Guid = guid('wall2cf');
    // Part A: fold B's wall #10 into A's comment-prefixed header + RelatedObjects list.
    const foldA = [
      ...building('a'),
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);`,
      `#41 /* owner */ =IFCRELDEFINESBYTYPE('${guid('rdtcfa')}',$,$,$,/* members */(#6),/* type */#40);`,
    ];
    const foldB = [
      ...building('b'),
      `#10=IFCWALL('${w2Guid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);`,
      `#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rc2cfb')}',$,$,$,(#10),#4);`,
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);`,
      `#41=IFCRELDEFINESBYTYPE('${guid('rdtcfb')}',$,$,$,(#10),#40);`,
    ];
    const folded = await merge([await model('a', foldA), await model('b', foldB)]);
    const foldedRels = linesOf(folded.content, 'IFCRELDEFINESBYTYPE');
    expect(foldedRels).toHaveLength(1);
    expect(folded.warnings.some(w => w.includes('Could not add'))).toBe(false);
    const foldWall1Id = /^#(\d+)=/.exec(linesOf(folded.content, 'IFCWALL').find(l => l.includes(WALL))!)![1];
    const wall2Id = /^#(\d+)=/.exec(linesOf(folded.content, 'IFCWALL').find(l => l.includes(w2Guid))!)![1];
    expect(foldedRels[0]).toContain(`/* members */(#${foldWall1Id},#${wall2Id})`);
    expect(dangling(folded.content)).toEqual([]);

    // Part B: B's edited type takes #6 from A's comment-prefixed list /* members */(#6,#7), which keeps the door (#12741).
    const stripA = [...foldA.slice(0, -1), `#41 /* owner */ =IFCRELDEFINESBYTYPE('${guid('rdtcfa')}',$,$,$,/* members */(#6,#7),/* type */#40);`];
    const stripB = [
      ...building('b'),
      `#10=IFCWALL('${w2Guid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);`,
      `#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rc2sb')}',$,$,$,(#10),#4);`,
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT B',$,$,$,$,$,$,.STANDARD.);`,
      `#41=IFCRELDEFINESBYTYPE('${guid('rdtsb')}',$,$,$,/* members */(#6,#10),#40);`,
    ];
    const stripped = await merge([await model('a', stripA), await model('b', stripB)]);
    const strippedRels = linesOf(stripped.content, 'IFCRELDEFINESBYTYPE');
    expect(strippedRels).toHaveLength(2);
    const relOf = (rel: string) => strippedRels.find(l => l.includes(guid(rel)))!;
    const bWall2Id = /^#(\d+)=/.exec(linesOf(stripped.content, 'IFCWALL').find(l => l.includes(w2Guid))!)![1];
    expect(relOf('rdtcfa')).toContain('/* members */(#7)');
    expect(relOf('rdtsb')).toContain(`/* members */(#6,#${bWall2Id})`);

    // A's comment-prefixed relation typed only the wall, so it is not written.
    const stripAllB = [
      ...building('b'),
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT B',$,$,$,$,$,$,.STANDARD.);`,
      `#41=IFCRELDEFINESBYTYPE('${guid('rdtsall')}',$,$,$,/* members */(#6),#40);`,
    ];
    const strippedAll = await merge([await model('a', foldA), await model('b', stripAllB)]);
    expect(linesOf(strippedAll.content, 'IFCRELDEFINESBYTYPE')).toEqual([expect.stringContaining(guid('rdtsall'))]);
    expect(strippedAll.content).not.toContain('\n\n');
    expect(dangling(strippedAll.content)).toEqual([]);
  });

  it('does not register a minted alias when an uncertain relationship collided with the first mint candidate', async () => {
    const wtGuid = guid('walltypeunc');
    const firstCandidate = deterministicGlobalId(`${WALL}#b`);
    const secondCandidate = deterministicGlobalId(`${WALL}#b#0`);
    const a = [
      ...building('a'),
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);`,
      `#41=IFCRELDEFINESBYTYPE('${guid('rdtua')}',$,$,$,(#6),#40);`,
    ];
    // Model B places a redundant (omitted by claimInverses) IFCRELDEFINESBYTYPE with GlobalId === firstCandidate
    // at a LOWER expressId (#6) than B's edited wall (#41) so byId iteration visits the rel first:
    // replay skips firstCandidate -> secondCandidate, while emit omits the rel and writes B's wall under firstCandidate.
    const b = [
      `#1=IFCPROJECT('${guid('pub')}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCSITE('${guid('siteub')}',$,'Site b',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#5=IFCRELAGGREGATES('${guid('raub')}',$,$,$,#1,(#4));`,
      `#6=IFCRELDEFINESBYTYPE('${firstCandidate}',$,$,$,(#41),#40);`,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rcub')}',$,$,$,(#41),#4);`,
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);`,
      `#41=IFCWALL('${WALL}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
    ];
    // Model C carries an edited wall under secondCandidate in its own Site c: must NOT unify onto B's wall, so Site c survives.
    const c = [
      `#1=IFCPROJECT('${guid('puc')}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCSITE('${guid('siteuc')}',$,'Site c',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#5=IFCRELAGGREGATES('${guid('rauc')}',$,$,$,#1,(#4));`,
      `#6=IFCWALL('${secondCandidate}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rcuc')}',$,$,$,(#6),#4);`,
    ];
    const { content } = await merge(
      [await model('a', a), await model('b', b), await model('c', c)],
      { dropEmptyContainers: true, mergeSites: 'by-name' },
    );
    const walls = linesOf(content, 'IFCWALL');
    expect(walls).toHaveLength(3);
    expect(walls.some(l => l.includes(`'${firstCandidate}'`))).toBe(true);
    expect(walls.some(l => l.includes(`'${secondCandidate}'`))).toBe(true);
    expect(content).toContain(guid('siteub'));
    expect(content).toContain(guid('siteuc'));
    expect(dangling(content)).toEqual([]);
  });

  it('keeps types apart when HasPropertySets carries an IfcPropertyReferenceValue with a non-$ reference', async () => {
    const wtGuid = guid('walltyperef');
    const withRefSet = (tag: string, setGuid: string, matName: string, nested: boolean) => [
      ...building(tag),
      `#50=IFCMATERIAL('${matName}',$,$);`,
      "#20=IFCPROPERTYREFERENCEVALUE('Finish',$,$,#50);",
      ...(nested ? ["#21=IFCCOMPLEXPROPERTY('Group',$,'Usage',(#20));"] : []),
      `#30=IFCPROPERTYSET('${setGuid}',$,'Pset_Ref',$,(${nested ? '#21' : '#20'}));`,
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);`,
      ...(tag === 'a' ? [`#41=IFCRELDEFINESBYTYPE('${guid('rdtrefa')}',$,$,$,(#6),#40);`] : []),
    ];
    for (const nested of [false, true]) {
      const { content } = await merge([
        await model('a', withRefSet('a', guid('refp1'), 'Paint', nested)),
        await model('b', withRefSet('b', guid('refp2'), 'Tile', nested)),
      ]);
      const byId = new Map(content.split('\n').flatMap(l => {
        const m = /^#(\d+)=/.exec(l);
        return m ? [[m[1], l] as const] : [];
      }));
      const wallTypes = linesOf(content, 'IFCWALLTYPE');
      expect(wallTypes).toHaveLength(2);
      const psets = linesOf(content, 'IFCPROPERTYSET');
      expect(psets).toHaveLength(2);
      const refp2Line = psets.find(l => l.includes(`'${guid('refp2')}'`))!;
      const refp2Id = /^#(\d+)=/.exec(refp2Line)![1];
      // Surviving re-stamped IFCWALLTYPE reaches refp2 -> (optional complex) -> Finish -> IFCMATERIAL('Tile',$,$).
      expect(wallTypes.some(l => l.includes(`(#${refp2Id})`))).toBe(true);
      let memberLine = byId.get(/\(\s*#(\d+)\s*\)\s*\)\s*;/.exec(refp2Line)![1])!;
      if (nested) {
        expect(memberLine).toContain('IFCCOMPLEXPROPERTY(');
        memberLine = byId.get(/\(\s*#(\d+)\s*\)\s*\)\s*;/.exec(memberLine)![1])!;
      }
      expect(memberLine).toContain("IFCPROPERTYREFERENCEVALUE('Finish'");
      const matId = /,#(\d+)\s*\)\s*;/.exec(memberLine)![1];
      expect(byId.get(matId)).toContain("IFCMATERIAL('Tile',$,$)");
      expect(dangling(content)).toEqual([]);
    }

    // Control 1: unset ($) IfcPropertyReferenceValue still keys normally and unifies/prunes.
    const withUnsetRef = (tag: string, setGuid: string) => [
      ...building(tag),
      "#20=IFCPROPERTYREFERENCEVALUE('Finish',$,$,$);",
      `#30=IFCPROPERTYSET('${setGuid}',$,'Pset_RefUnset',$,(#20));`,
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);`,
      ...(tag === 'a' ? [`#41=IFCRELDEFINESBYTYPE('${guid('rdtrefu')}',$,$,$,(#6),#40);`] : []),
    ];
    const unsetRes = await merge([
      await model('a', withUnsetRef('a', guid('ru1'))),
      await model('b', withUnsetRef('b', guid('ru2'))),
    ]);
    expect(linesOf(unsetRes.content, 'IFCWALLTYPE')).toHaveLength(1);
    expect(linesOf(unsetRes.content, 'IFCPROPERTYSET')).toHaveLength(1);

    // Control 2: matching scalar/unit sets on a unified type still prune cleanly.
    const withScalarSet = (tag: string, setGuid: string) => [
      ...building(tag),
      '#50=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      "#20=IFCPROPERTYSINGLEVALUE('Thickness',$,IFCLENGTHMEASURE(0.2),#50);",
      `#30=IFCPROPERTYSET('${setGuid}',$,'Pset_Scalar',$,(#20));`,
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);`,
      ...(tag === 'a' ? [`#41=IFCRELDEFINESBYTYPE('${guid('rdtsca')}',$,$,$,(#6),#40);`] : []),
    ];
    const scalarRes = await merge([
      await model('a', withScalarSet('a', guid('scp1'))),
      await model('b', withScalarSet('b', guid('scp2'))),
    ]);
    expect(linesOf(scalarRes.content, 'IFCWALLTYPE')).toHaveLength(1);
    expect(linesOf(scalarRes.content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(scalarRes.content).not.toContain(guid('scp2'));
  });

  it('propagates leaf unit height so shared-compound depth checks are member-order independent', async () => {
    const psetGuid = guid('psetuh');
    const makeModel = (tag: string, order: string, chainLen: number, withUnit: boolean) => {
      const lines = [
        ...building(tag),
        '#50=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
        `#99=IFCPROPERTYSINGLEVALUE('Len',$,IFCLENGTHMEASURE(1.),${withUnit ? '#50' : '$'});`,
        "#60=IFCCOMPLEXPROPERTY('X',$,'U',(#99));",
      ];
      for (let i = 1; i <= chainLen; i++) {
        const next = i === chainLen ? 60 : 100 + i + 1;
        lines.push(`#${100 + i}=IFCCOMPLEXPROPERTY('C${i}',$,'U',(#${next}));`);
      }
      lines.push(
        `#30=IFCPROPERTYSET('${psetGuid}',$,'Pset_Depth',$,${order});`,
        `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rduh${tag}`)}',$,$,$,(#6),#30);`,
      );
      return lines;
    };
    // 31 compounds + X + SIUnit = depth 33 (> 32): BOTH direct-first and chain-first fail closed (kept apart).
    const directFirst = await merge([
      await model('a', makeModel('a', '(#60,#101)', 31, true)),
      await model('b', makeModel('b', '(#60,#101)', 31, true)),
    ]);
    expect(linesOf(directFirst.content, 'IFCPROPERTYSET')).toHaveLength(2);
    const chainFirst = await merge([
      await model('a', makeModel('a', '(#101,#60)', 31, true)),
      await model('b', makeModel('b', '(#101,#60)', 31, true)),
    ]);
    expect(linesOf(chainFirst.content, 'IFCPROPERTYSET')).toHaveLength(2);

    // 30 compounds + X + SIUnit = depth 32: succeeds and unifies regardless of member order.
    const atLimitWithUnit = await merge([
      await model('a', makeModel('a', '(#60,#101)', 30, true)),
      await model('b', makeModel('b', '(#101,#60)', 30, true)),
    ]);
    expect(linesOf(atLimitWithUnit.content, 'IFCPROPERTYSET')).toHaveLength(1);

    // Unit-free leaf keeps height 0: 31 compounds + X = depth 32 succeeds and unifies regardless of order.
    const unitFreeAtLimit = await merge([
      await model('a', makeModel('a', '(#60,#101)', 31, false)),
      await model('b', makeModel('b', '(#101,#60)', 31, false)),
    ]);
    expect(linesOf(unitFreeAtLimit.content, 'IFCPROPERTYSET')).toHaveLength(1);
  });

  it('lets a later typing rel that loses a pruned member still take the wall', async () => {
    const wtGuid = guid('walltypeom');
    const building2x3 = (tag: string) => [
      `#1=IFCPROJECT('${guid(`po${tag}`)}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCBUILDINGSTOREY('${guid(`so${tag}`)}',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);`,
      `#5=IFCRELAGGREGATES('${guid(`rao${tag}`)}',$,$,$,#1,(#4));`,
      `#6=IFCWALL('${WALL}',$,'Wall',$,$,$,$,'W-1');`,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(`rco${tag}`)}',$,$,$,(#6),#4);`,
    ];
    const a = [
      ...building2x3('a'),
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);`,
      `#41=IFCRELDEFINESBYTYPE('${guid('rdtoma')}',$,$,$,(#6),#40);`,
    ];
    // Model B's typing rel names (#6,#58) where #58 is an IFCGRID dependent on IFCBEZIERCURVE (omitted on
    // IFC2X3 -> IFC4): pruning takes the grid out of B's rel, which still takes the wall from A's (#12741).
    const b = [
      ...building2x3('b'),
      '#50=IFCCARTESIANPOINT((0.,0.));',
      '#51=IFCCARTESIANPOINT((1.,1.));',
      '#52=IFCBEZIERCURVE(1,(#50,#51),.UNSPECIFIED.,.F.,.F.);',
      '#53=IFCCARTESIANPOINT((0.,0.,0.));',
      '#54=IFCAXIS2PLACEMENT3D(#53,$,$);',
      '#55=IFCLOCALPLACEMENT($,#54);',
      "#56=IFCGRIDAXIS('U',#52,.T.);",
      "#57=IFCGRIDAXIS('V',#52,.T.);",
      `#58=IFCGRID('${guid('gridomit')}',$,'Dropped',$,$,#55,$,(#56),(#57),$);`,
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT B',$,$,$,$,$,$,.STANDARD.);`,
      `#41=IFCRELDEFINESBYTYPE('${guid('rdtomb')}',$,$,$,(#6,#58),#40);`,
    ];
    const { content, warnings } = await merge(
      [await model('a', a, 'IFC2X3'), await model('b', b, 'IFC2X3'), await model('c', building2x3('c'), 'IFC2X3')],
      { schema: 'IFC4' },
    );
    expect(linesOf(content, 'IFCWALLTYPE')).toHaveLength(2);
    const edited = linesOf(content, 'IFCWALLTYPE').find(line => !line.includes(wtGuid))!;
    const [editedId, editedGuid] = [edited.split('=')[0], /'([^']+)'/.exec(edited)![1]];
    expect(linesOf(content, 'IFCRELDEFINESBYTYPE')).toEqual([expect.stringMatching(new RegExp(`^#\\d+=IFCRELDEFINESBYTYPE\\('${guid('rdtomb')}'.*,\\(#6\\),${editedId}\\);$`))]);
    expect(tookType(warnings)).toEqual([expect.stringContaining(`wall ${WALL} typed by ${editedGuid} from model b`)]);
    expect(dangling(content)).toEqual([]);
  });

  it('retracts kept-apart headline counts and GlobalIds when kept-apart records are omitted by upgrade pruning', async () => {
    const gridGuid = guid('0gridomit'); // sorts before WALL so a stale leak appears first
    const building2x3 = (tag: string, wallName = 'Wall') => [
      `#1=IFCPROJECT('${guid(`pg${tag}`)}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCBUILDINGSTOREY('${guid(`sg${tag}`)}',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);`,
      `#5=IFCRELAGGREGATES('${guid(`rag${tag}`)}',$,$,$,#1,(#4));`,
      `#6=IFCWALL('${WALL}',$,'${wallName}',$,$,$,$,'W-1');`,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(`rcg${tag}`)}',$,$,$,(#6),#4);`,
    ];
    const gridWithCurve = (name: string, bezier: boolean) => [
      '#50=IFCCARTESIANPOINT((0.,0.));',
      '#51=IFCCARTESIANPOINT((1.,1.));',
      bezier ? '#52=IFCBEZIERCURVE(1,(#50,#51),.UNSPECIFIED.,.F.,.F.);' : '#52=IFCPOLYLINE((#50,#51));',
      '#53=IFCCARTESIANPOINT((0.,0.,0.));',
      '#54=IFCAXIS2PLACEMENT3D(#53,$,$);',
      '#55=IFCLOCALPLACEMENT($,#54);',
      "#56=IFCGRIDAXIS('U',#52,.T.);",
      "#57=IFCGRIDAXIS('V',#52,.T.);",
      `#58=IFCGRID('${gridGuid}',$,'${name}',$,$,#55,$,(#56),(#57),$);`,
    ];
    const a = [...building2x3('a'), ...gridWithCurve('Grid A', false)];

    // (a) All kept-apart records omitted (both 2-model final prune and 3-model mid-merge releaseOmitted): zero kept-apart warning.
    const bOnlyOmitted = [...building2x3('b'), ...gridWithCurve('Grid B', true)];
    for (const inputs of [
      [await model('a', a, 'IFC2X3'), await model('b', bOnlyOmitted, 'IFC2X3')],
      [await model('a', a, 'IFC2X3'), await model('b', bOnlyOmitted, 'IFC2X3'), await model('c', building2x3('c'), 'IFC2X3')],
    ]) {
      const { content, warnings } = await merge(inputs, { schema: 'IFC4' });
      expect(linesOf(content, 'IFCGRID')).toHaveLength(1);
      expect(keptApart(warnings)).toEqual([]);
      expect(dangling(content)).toEqual([]);
    }

    // (b) One kept-apart record omitted (gridGuid) and one survives (WALL): headline reports count 1 naming only WALL.
    const bPartial = [...building2x3('b', 'Wall (edited)'), ...gridWithCurve('Grid B', true)];
    for (const inputs of [
      [await model('a', a, 'IFC2X3'), await model('b', bPartial, 'IFC2X3')],
      [await model('a', a, 'IFC2X3'), await model('b', bPartial, 'IFC2X3'), await model('c', building2x3('c'), 'IFC2X3')],
    ]) {
      const { content, warnings } = await merge(inputs, { schema: 'IFC4' });
      expect(linesOf(content, 'IFCGRID')).toHaveLength(1);
      expect(linesOf(content, 'IFCWALL')).toHaveLength(2);
      expect(keptApart(warnings)).toEqual([
        `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${WALL}`,
      ]);
      expect(dangling(content)).toEqual([]);
    }
  });

  it('keeps equal-length models unscaled under normalize when declared area/volume units differ (#12720)', async () => {
    const qsetGuid = guid('qsetarea');
    const metreModel = (tag: string, areaPrefix: string, volPrefix: string, areaVal: string, volVal: string) => [
      '#100=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      `#101=IFCSIUNIT(*,.AREAUNIT.,${areaPrefix},.SQUARE_METRE.);`,
      `#102=IFCSIUNIT(*,.VOLUMEUNIT.,${volPrefix},.CUBIC_METRE.);`,
      '#103=IFCUNITASSIGNMENT((#100,#101,#102));',
      `#1=IFCPROJECT('${guid('proj')}',$,'P',$,$,$,$,$,#103);`,
      ...building(tag).slice(3),
      `#20=IFCQUANTITYAREA('NetArea',$,$,${areaVal},$);`,
      `#21=IFCQUANTITYVOLUME('NetVolume',$,$,${volVal},$);`,
      `#30=IFCELEMENTQUANTITY('${qsetGuid}',$,'Qto_WallBaseQuantities',$,$,(#20,#21));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rdq${tag}`)}',$,$,$,(#6),#30);`,
    ];

    const a = await model('m_sq_m', metreModel('a', '$', '$', '1.', '1.'));
    const sameRaw = await model('m_sq_mm_same', metreModel('b', '.MILLI.', '.MILLI.', '1.', '1.'));
    const resSame = await merge([a, sameRaw], { unitReconciliation: 'normalize' });
    // resolveModelMode takes the equal-length fast path (areaFactor=1, volumeFactor=1),
    // so identical raw 1. quantities unify with no false edit warning.
    expect(linesOf(resSame.content, 'IFCELEMENTQUANTITY')).toHaveLength(1);
    expect(resSame.content).toContain(`IFCELEMENTQUANTITY('${qsetGuid}'`);
    expect(keptApart(resSame.warnings)).toEqual([]);

    // Distinct raw area (1. vs 2.) or volume (1. vs 2.) still splits and reports.
    const editedArea = await model('m_sq_mm_area', metreModel('c', '.MILLI.', '.MILLI.', '2.', '1.'));
    const resArea = await merge([a, editedArea], { unitReconciliation: 'normalize' });
    expect(linesOf(resArea.content, 'IFCELEMENTQUANTITY')).toHaveLength(2);
    expect(keptApart(resArea.warnings).some(w => w.includes(qsetGuid))).toBe(true);

    const editedVol = await model('m_sq_mm_vol', metreModel('d', '.MILLI.', '.MILLI.', '1.', '2.'));
    const resVol = await merge([a, editedVol], { unitReconciliation: 'normalize' });
    expect(linesOf(resVol.content, 'IFCELEMENTQUANTITY')).toHaveLength(2);
    expect(keptApart(resVol.warnings).some(w => w.includes(qsetGuid))).toBe(true);
  });

  it('normalizes profile measures using the declared centimetre-based units in a millimetre project (#12720)', async () => {
    const { primary, secondary, records }: {
      primary: string[];
      secondary: string[];
      records: Array<{ source: string; expected: string }>;
    } = JSON.parse(readFileSync(
      new URL('../../../rust/export/tests/fixtures/merged_content_scale_parity_vectors.json', import.meta.url),
      'utf8',
    ));
    const a = await model('a', primary, 'IFC2X3');
    const b = await model('b', [...secondary, ...records.map(record => record.source)], 'IFC2X3');
    const { content } = await merge([a, b], { schema: 'IFC2X3', unitReconciliation: 'normalize' });
    const recordBody = (line: string) => line.slice(line.indexOf('=') + 1);
    const bodies = content.split('\n').map(recordBody);
    for (const { expected } of records) expect(bodies).toContain(recordBody(expected));
  });

  it('applies project profile-measure factors (mass/length) in content keys under normalize (#12720)', async () => {
    const psetGuid = guid('psetmpl');
    const withMassPerLength = (tag: string, lenPrefix: string, massPrefix: string, val: string) => [
      `#100=IFCSIUNIT(*,.LENGTHUNIT.,${lenPrefix},.METRE.);`,
      `#101=IFCSIUNIT(*,.MASSUNIT.,${massPrefix},.GRAM.);`,
      '#102=IFCUNITASSIGNMENT((#100,#101));',
      `#1=IFCPROJECT('${guid('proj')}',$,'P',$,$,$,$,$,#102);`,
      ...building(tag, lenPrefix, {
        door: `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,${lenPrefix === '.MILLI.' ? '2100.,900.' : '2.1,0.9'},.DOOR.,$,$);`,
      }).slice(3),
      `#20=IFCPROPERTYSINGLEVALUE('LinearMass',$,IFCMASSPERLENGTHMEASURE(${val}),$);`,
      `#30=IFCPROPERTYSET('${psetGuid}',$,'Pset_Beam',$,(#20));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rdp${tag}`)}',$,$,$,(#6),#30);`,
    ];

    // Primary: metres + kilograms (1 kg/m).
    const primary = await model('m_kg', withMassPerLength('a', '$', '.KILO.', '1.'));
    // 1 kg/mm becomes 1000 kg/m, so this edit stays separate.
    const diffPhysical = await model('mm_kg_diff', withMassPerLength('b', '.MILLI.', '.KILO.', '1.'));
    const resDiff = await merge([primary, diffPhysical], { unitReconciliation: 'normalize' });
    expect(linesOf(resDiff.content, 'IFCPROPERTYSET')).toHaveLength(2);
    expect(keptApart(resDiff.warnings).some(w => w.includes(psetGuid))).toBe(true);

    // 0.001 kg/mm becomes 1 kg/m, so the records unify.
    const samePhysical = await model('mm_kg_same', withMassPerLength('c', '.MILLI.', '.KILO.', '0.001'));
    const resSame = await merge([primary, samePhysical], { unitReconciliation: 'normalize' });
    expect(linesOf(resSame.content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(keptApart(resSame.warnings)).toEqual([]);
  });

  it('keeps an edited type apart when its enumerated selection has an explicit unit, under normalize (#12720)', async () => {
    const wtGuid = guid('wtenum');
    const psetGuid = guid('psetenum');
    // The enumeration declares millimetres in both models, so emission writes each selection raw.
    const withType = (tag: string, unit: string, selection: string) => [
      ...building(tag, unit, { door: `#7=IFCDOOR('${DOOR}',$,'Door',$,$,$,$,$,${unit === '$' ? '2.1,0.9' : '2100.,900.'},.DOOR.,$,$);` }),
      '#19=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      "#20=IFCPROPERTYENUMERATION('Widths',(IFCLENGTHMEASURE(1.),IFCLENGTHMEASURE(1000.)),#19);",
      `#21=IFCPROPERTYENUMERATEDVALUE('Width',$,(IFCLENGTHMEASURE(${selection})),#20);`,
      `#30=IFCPROPERTYSET('${psetGuid}',$,'Pset_Own',$,(#21));`,
      `#40=IFCWALLTYPE('${wtGuid}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);`,
    ];
    const metre = await model('a', withType('a', '$', '1.'));
    const edited = await merge([metre, await model('b', withType('b', '.MILLI.', '1000.'))], { unitReconciliation: 'normalize', mergeStoreys: 'by-name' });
    expect(linesOf(edited.content, 'IFCWALLTYPE')).toHaveLength(2);
    expect(linesOf(edited.content, 'IFCPROPERTYENUMERATEDVALUE').some(line => line.includes('IFCLENGTHMEASURE(1000.)'))).toBe(true);
    expect(keptApart(edited.warnings).some(w => w.includes(wtGuid))).toBe(true);
    expect(dangling(edited.content)).toEqual([]);

    const same = await merge([metre, await model('b', withType('b', '.MILLI.', '1.'))], { unitReconciliation: 'normalize', mergeStoreys: 'by-name' });
    expect(linesOf(same.content, 'IFCWALLTYPE')).toHaveLength(1);
    expect(keptApart(same.warnings)).toEqual([]);
  });

  /** A project whose time unit is minutes or seconds, with one work-control record. */
  const workControl = (tag: string, minutes: boolean, record: string) => [
    `#1=IFCPROJECT('${guid(`p${tag}`)}',$,'P',$,$,$,$,$,#2);`,
    `#2=IFCUNITASSIGNMENT((#3,${minutes ? '#6' : '#4'}));`,
    '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#4=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);',
    ...(minutes ? [
      '#5=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(60.),#4);',
      '#7=IFCDIMENSIONALEXPONENTS(0,0,1,0,0,0,0);',
      "#6=IFCCONVERSIONBASEDUNIT(#7,.TIMEUNIT.,'MINUTE',#5);",
    ] : []),
    record,
  ];

  it('unifies an unedited IFC2X3 work plan in minutes with its IFC4 copy (#12720)', async () => {
    const wp = guid('workplan');
    const legacy = await model('a', workControl('a', true, `#10=IFCWORKPLAN('${wp}',$,'Plan',$,$,'id',$,$,$,10.,$,$,$,.ACTUAL.,$);`), 'IFC2X3');
    for (const [duration, plans] of [['PT600S', 1], ['PT10M', 1], ['PT10S', 2]] as const) {
      const modern = await model('b', workControl('b', false, `#10=IFCWORKPLAN('${wp}',$,'Plan',$,$,'id',$,$,$,'${duration}',$,$,$,.ACTUAL.);`));
      const { content, warnings } = await merge([legacy, modern]);
      expect(linesOf(content, 'IFCWORKPLAN'), duration).toHaveLength(plans);
      expect(keptApart(warnings).some(w => w.includes(wp)), duration).toBe(plans === 2);
    }
    // Downgrading, the IFC4 duration is written in the output's time unit, so an edit stays apart.
    const edited = await model('b', workControl('b', false, `#10=IFCWORKPLAN('${wp}',$,'Plan',$,$,'id',$,$,$,'PT10S',$,$,$,.ACTUAL.);`));
    const down = await merge([legacy, edited], { schema: 'IFC2X3' });
    expect(linesOf(down.content, 'IFCWORKPLAN')).toHaveLength(2);
    expect(keptApart(down.warnings).some(w => w.includes(wp))).toBe(true);
  });

  it('retains a legacy plan whose duration overflows during upgrade (#12720)', async () => {
    const wp = guid('workplan');
    const plan = (tag: string, duration: string) => model(tag, workControl(
      tag, true, `#10=IFCWORKPLAN('${wp}',$,'Plan',$,$,'id',$,$,$,${duration},$,$,$,.ACTUAL.,$);`,
    ), 'IFC2X3');
    const { content, warnings } = await merge([await plan('a', '$'), await plan('b', '1.E308')]);
    expect(linesOf(content, 'IFCWORKPLAN')).toHaveLength(2);
    expect(warnings.some(w => w.includes('overflowed during project TIMEUNIT conversion'))).toBe(true);
  });

  it('unifies fractional IFC2X3 minutes with the exact IFC4 duration (#12720)', async () => {
    const wp = guid('workplan');
    const a = await model('a', workControl('a', true, `#10=IFCWORKPLAN('${wp}',$,'Plan',$,$,'id',$,$,$,3.E-2,$,$,$,.ACTUAL.,$);`), 'IFC2X3');
    for (const schema of ['IFC2X3', 'IFC4'] as const) {
      for (const [duration, count] of [['PT1.8S', 1], ['PT1.9S', 2]] as const) {
        const b = await model('b', workControl('b', false, `#10=IFCWORKPLAN('${wp}',$,'Plan',$,$,'id',$,$,$,'${duration}',$,$,$,.ACTUAL.);`));
        const { content } = await merge([a, b], { schema });
        const plans = linesOf(content, 'IFCWORKPLAN');
        expect(plans, `${schema}: ${duration}`).toHaveLength(count);
        if (schema === 'IFC4') expect(plans[0]).toContain("'PT1.8S'");
      }
    }
  });

  it('compares IFC4 work-plan durations in seconds when downgrading to IFC2X3 (#12720)', async () => {
    const { primary, cases }: { primary: string; cases: Array<{ secondary: string; plans: number }> } =
      JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/merged_work_control_parity_vectors.json', import.meta.url), 'utf8'));
    const wp = guid('workplan');
    const modern = (id: string, duration: string) => model(id, workControl(
      id, true, `#10=IFCWORKPLAN('${wp}',$,'Plan',$,$,'id',$,$,$,'${duration}',$,$,$,.ACTUAL.);`,
    ));
    const a = await modern('a', primary);
    for (const { secondary, plans } of cases) {
      const { content, warnings } = await merge([a, await modern('b', secondary)], { schema: 'IFC2X3' });
      expect(linesOf(content, 'IFCWORKPLAN'), secondary).toHaveLength(plans);
      expect(keptApart(warnings).some(w => w.includes(wp)), secondary).toBe(plans === 2);
    }
  });

  it('compares fixed fractional durations exactly and retains lossy downgrades (#12720)', async () => {
    const wp = guid('workplan');
    const modern = (id: string, duration: string) => model(id, workControl(
      id, false, `#10=IFCWORKPLAN('${wp}',$,'Plan',$,$,'id',$,$,$,${duration},$,$,$,.ACTUAL.);`,
    ));
    for (const schema of ['IFC4', 'IFC2X3'] as const) {
      const primary = await modern('a', "'PT0.03M'");
      for (const [duration, count] of [["'PT1.8S'", 1], ["'PT1.9S'", 2], ["'PT1.80000000000000001S'", 2]] as const) {
        const { content } = await merge([primary, await modern('b', duration)], { schema });
        expect(linesOf(content, 'IFCWORKPLAN'), `${schema}: ${duration}`).toHaveLength(count);
      }
    }
    const { content, warnings } = await merge([await modern('a', '$'), await modern('b', "'P1Y'")], { schema: 'IFC2X3' });
    expect(linesOf(content, 'IFCWORKPLAN')).toHaveLength(2);
    expect(warnings.some(w => w.includes('IFCWORKPLAN.Duration') && w.includes('were dropped'))).toBe(true);
  });

  it('unifies an unedited IFC2X3 work schedule date with its IFC4 copy (#12720)', async () => {
    const ws = guid('workschedule');
    const legacy = await model('a', [
      ...workControl('a', false, `#10=IFCWORKSCHEDULE('${ws}',$,'S',$,$,'id',#20,$,$,$,$,$,$,.ACTUAL.,$);`),
      '#20=IFCDATEANDTIME(#21,#22);',
      '#21=IFCCALENDARDATE(29,2,2024);',
      '#22=IFCLOCALTIME(10,30,15.,$,$);',
    ], 'IFC2X3');
    const ifc4 = (date: string) => workControl('b', false, `#10=IFCWORKSCHEDULE('${ws}',$,'S',$,$,'id','${date}',$,$,$,$,$,$,.ACTUAL.);`);
    for (const schema of ['IFC4', 'IFC2X3'] as const) {
      for (const [date, schedules] of [['2024-02-29T10:30:15', 1], ['2025-01-01T00:00:00', 2]] as const) {
        const { content, warnings } = await merge([legacy, await model('b', ifc4(date))], { schema });
        expect(linesOf(content, 'IFCWORKSCHEDULE'), `${schema}: ${date}`).toHaveLength(schedules);
        expect(keptApart(warnings).some(w => w.includes(ws)), date).toBe(schedules === 2);
      }
    }
    // Two IFC4 copies downgraded keep their dates as strings: equal unifies, different stays apart.
    for (const [date, schedules] of [['2024-02-29T10:30:15', 1], ['2025-01-01T00:00:00', 2]] as const) {
      const pair = await merge([await model('a', ifc4('2024-02-29T10:30:15')), await model('b', ifc4(date))], { schema: 'IFC2X3' });
      expect(linesOf(pair.content, 'IFCWORKSCHEDULE'), date).toHaveLength(schedules);
    }
  });

  it('withholds orphaned members of unified property, complex-property, and quantity sets while keeping shared and selected members (#12718)', async () => {
    // 1. Unified IfcPropertySet with nested IfcComplexProperty drops both complex and leaf orphans.
    const complexPset = (tag: string) => [
      ...building(tag),
      "#20=IFCPROPERTYSINGLEVALUE('Leaf',$,IFCLABEL('v1'),$);",
      "#21=IFCCOMPLEXPROPERTY('Group',$,'Usage',(#20));",
      `#30=IFCPROPERTYSET('${guid('psetcmplx')}',$,'Pset_Complex',$,(#21));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rdc${tag}`)}',$,$,$,(#6),#30);`,
    ];
    const complexMerged = await merge([await model('a', complexPset('a')), await model('b', complexPset('b'))]);
    expect(linesOf(complexMerged.content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(linesOf(complexMerged.content, 'IFCCOMPLEXPROPERTY')).toHaveLength(1);
    expect(linesOf(complexMerged.content, 'IFCPROPERTYSINGLEVALUE')).toHaveLength(1);
    expect(dangling(complexMerged.content)).toEqual([]);

    // 2. Unified IfcElementQuantity with nested IfcPhysicalComplexQuantity drops orphaned quantities.
    const qtoSet = (tag: string) => [
      ...building(tag),
      "#20=IFCQUANTITYLENGTH('Width',$,$,1.5,$);",
      "#21=IFCPHYSICALCOMPLEXQUANTITY('Sub',$,(#20),'Part',$,$);",
      `#30=IFCELEMENTQUANTITY('${guid('qtoown')}',$,'Qto_Own',$,$,(#21));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rdq${tag}`)}',$,$,$,(#6),#30);`,
    ];
    const qtoMerged = await merge([await model('a', qtoSet('a')), await model('b', qtoSet('b'))]);
    expect(linesOf(qtoMerged.content, 'IFCELEMENTQUANTITY')).toHaveLength(1);
    expect(linesOf(qtoMerged.content, 'IFCPHYSICALCOMPLEXQUANTITY')).toHaveLength(1);
    expect(linesOf(qtoMerged.content, 'IFCQUANTITYLENGTH')).toHaveLength(1);
    expect(dangling(qtoMerged.content)).toEqual([]);

    // 3. A member shared with a surviving property set stays written.
    const sharedB = [
      ...withPset('b', 'a', 20),
      `#35=IFCPROPERTYSET('${guid('psetother')}',$,'Pset_Other',$,(#20));`,
      `#36=IFCRELDEFINESBYPROPERTIES('${guid('rdpother')}',$,$,$,(#7),#35);`,
    ];
    const sharedMerged = await merge([await model('a', withPset('a', 'a', 20)), await model('b', sharedB)]);
    expect(linesOf(sharedMerged.content, 'IFCPROPERTYSET')).toHaveLength(2);
    expect(linesOf(sharedMerged.content, 'IFCPROPERTYSINGLEVALUE')).toHaveLength(2);
    expect(dangling(sharedMerged.content)).toEqual([]);
    // Each set names its own model's member: a count would not see `Pset_Other` pointing at model a's.
    const memberOf = (name: string) => /\(#(\d+)\)\);$/.exec(linesOf(sharedMerged.content, 'IFCPROPERTYSET').find(line => line.includes(`'${name}'`))!)![1];
    const [own, other] = [memberOf('Pset_Own'), memberOf('Pset_Other')];
    expect(own).not.toBe(other);
    for (const id of [own, other]) expect(sharedMerged.content).toMatch(new RegExp(`^#${id}=IFCPROPERTYSINGLEVALUE\\(`, 'm'));

    // 4. An explicitly isolated member survives even when its owning property set unifies.
    const selectedMerged = await merge(
      [await model('a', withPset('a', 'a', 20)), await model('b', withPset('b', 'a', 20))],
      { visibleOnly: true, isolatedEntityIdsByModel: new Map([['b', new Set([6, 20, 30])]]) },
    );
    expect(linesOf(selectedMerged.content, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(linesOf(selectedMerged.content, 'IFCPROPERTYSINGLEVALUE')).toHaveLength(2);
    expect(dangling(selectedMerged.content)).toEqual([]);

    // 5. A set naming a non-unit record through IfcPropertyReferenceValue is unverified even when equal: kept apart, nothing withheld.
    const refSet = (tag: string) => [
      ...building(tag),
      "#50=IFCMATERIAL('Paint',$,$);",
      "#20=IFCPROPERTYREFERENCEVALUE('Finish',$,$,#50);",
      "#21=IFCCOMPLEXPROPERTY('Group',$,'Usage',(#20));",
      `#30=IFCPROPERTYSET('${guid('psetref')}',$,'Pset_Ref',$,(#21));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(`rdr${tag}`)}',$,$,$,(#6),#30);`,
    ];
    const refMerged = await merge([await model('a', refSet('a')), await model('b', refSet('b'))]);
    for (const type of ['IFCPROPERTYSET', 'IFCCOMPLEXPROPERTY', 'IFCPROPERTYREFERENCEVALUE', 'IFCMATERIAL']) expect(linesOf(refMerged.content, type)).toHaveLength(2);
    expect(dangling(refMerged.content)).toEqual([]);
  });

  it('re-stamps the second of two identical local copies under A\'s GlobalId without a kept-apart warning (#12719)', async () => {
    const b = [
      ...building('b'),
      `#9=IFCWALL('${WALL}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`,
    ];
    const { content, warnings } = await merge([await model('a', building('a')), await model('b', b)]);
    const walls = linesOf(content, 'IFCWALL');
    expect(walls).toHaveLength(2);
    const guids = walls.map(guidOf);
    expect(new Set(guids).size).toBe(2);
    expect(guids.filter(g => g === WALL)).toHaveLength(1);
    expect(keptApart(warnings)).toEqual([]);
    expect(dangling(content)).toEqual([]);
  });

  it('follows source order rather than expressId order for firstLocal when a later model repeats a GlobalId (#12719)', async () => {
    const a = await model('a', building('a'));
    // In B's source bytes, #9 appears BEFORE #6.
    // Case 1: [edited (#9), identical (#6)] -> #9 is first in source order (kept apart), #6 is re-stamped -> 3 walls.
    const bEditedFirst = [
      ...building('b').slice(0, 5),
      `#9=IFCWALL('${WALL}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
      `#6=IFCWALL('${WALL}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`,
      ...building('b').slice(6),
    ];
    const editedFirst = await merge([a, await model('b', bEditedFirst)]);
    const editedFirstWalls = linesOf(editedFirst.content, 'IFCWALL');
    expect(editedFirstWalls).toHaveLength(3);
    expect(editedFirstWalls.filter(line => line.includes("'Wall (edited)'"))).toHaveLength(1);
    const editedFirstGuids = editedFirstWalls.map(guidOf);
    expect(new Set(editedFirstGuids).size).toBe(3);
    expect(editedFirstGuids.filter(g => g === WALL)).toHaveLength(1);
    expect(keptApart(editedFirst.warnings)).toEqual([
      `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${WALL}`,
    ]);

    // Case 2: [identical (#9), edited (#6)] -> #9 is first in source order (unified), #6 is kept apart -> 2 walls.
    const bIdenticalFirst = [
      ...building('b').slice(0, 5),
      `#9=IFCWALL('${WALL}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`,
      `#6=IFCWALL('${WALL}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
      ...building('b').slice(6),
    ];
    const identicalFirst = await merge([a, await model('b', bIdenticalFirst)]);
    const identicalFirstWalls = linesOf(identicalFirst.content, 'IFCWALL');
    expect(identicalFirstWalls).toHaveLength(2);
    expect(identicalFirstWalls.filter(line => line.includes("'Wall (edited)'"))).toHaveLength(1);
    const identicalFirstGuids = identicalFirstWalls.map(guidOf);
    expect(new Set(identicalFirstGuids).size).toBe(2);
    expect(identicalFirstGuids.filter(g => g === WALL)).toHaveLength(1);
    expect(keptApart(identicalFirst.warnings)).toEqual([
      `1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${WALL}`,
    ]);

    // Case 3: [identical (#9 in Site B1), identical (#6 in Site B2)] with dropEmptyContainers ->
    // #9 is first in source order and unifies onto A's wall so Site B1 empties and drops, while #6 keeps Site B2.
    const bTwoSites = [
      `#1=IFCPROJECT('${guid('pb2')}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCSITE('${guid('siteb1')}',$,'Site B1',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#5=IFCSITE('${guid('siteb2')}',$,'Site B2',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#10=IFCRELAGGREGATES('${guid('rab2')}',$,$,$,#1,(#4,#5));`,
      `#9=IFCWALL('${WALL}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`,
      `#6=IFCWALL('${WALL}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`,
      `#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rcb1')}',$,$,$,(#9),#4);`,
      `#12=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rcb2')}',$,$,$,(#6),#5);`,
    ];
    const dropped = await merge([a, await model('b', bTwoSites)], { dropEmptyContainers: true, mergeSites: 'by-name' });
    expect(dropped.content).not.toContain(guid('siteb1'));
    expect(dropped.content).toContain(guid('siteb2'));
    expect(linesOf(dropped.content, 'IFCWALL')).toHaveLength(2);
    expect(dangling(dropped.content)).toEqual([]);
  });

  it('gives the source-first copy a GlobalId A repeats out of expressId order, and keeps B\'s site (#12719)', async () => {
    const dupGuid = guid('dupnew');
    // Model A introduces dupGuid twice with #9 ('Wall 1') before #6 ('Wall 2') in source order.
    // The drop planner marks newly-introduced repeated GlobalIds as unknown (matching Rust empty_guids.rs)
    // so it never withholds B's containment edge and drops B's non-empty site (WR41).
    const a = [
      `#1=IFCPROJECT('${guid('pa_dup')}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCSITE('${guid('sitea_dup')}',$,'Site A',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#5=IFCRELAGGREGATES('${guid('raa_dup')}',$,$,$,#1,(#4));`,
      `#9=IFCWALL('${dupGuid}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);`,
      `#6=IFCWALL('${dupGuid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);`,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rca_dup')}',$,$,$,(#9,#6),#4);`,
    ];
    const b = [
      `#1=IFCPROJECT('${guid('pb_dup')}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCSITE('${guid('siteb_dup')}',$,'Site B',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#5=IFCRELAGGREGATES('${guid('rab_dup')}',$,$,$,#1,(#4));`,
      `#6=IFCWALL('${dupGuid}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);`,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rcb_dup')}',$,$,$,(#6),#4);`,
    ];
    const inputs = [await model('a', a), await model('b', b)];
    for (const dropEmptyContainers of [false, true]) {
      const options = { schema: 'IFC4' as const, dropEmptyContainers, mergeSites: 'by-name' as const };
      const content = await mergeBothWriters(inputs, options);
      // The source-first copy (#9 'Wall 1') keeps dupGuid, as in Rust, so B's 'Wall 1' unifies onto it.
      const walls = linesOf(content, 'IFCWALL');
      expect(walls).toHaveLength(2);
      expect(walls.filter(line => line.includes(`'${dupGuid}'`))).toEqual([expect.stringContaining("'Wall 1'")]);
      expect(walls.find(line => line.includes("'Wall 2'"))).not.toContain(dupGuid);
      expect(content).toContain(guid('siteb_dup'));
      expect(dangling(content)).toEqual([]);
    }
  });

  it('never mints a re-stamped copy onto a GlobalId a later record of the model still has to write (#12719)', async () => {
    const dupGuid = guid('dupnew'), minted = deterministicGlobalId(`${dupGuid}#a`);
    // #9 keeps dupGuid and #6 is re-stamped; its first candidate is `minted`,
    // which #10 (source-first over #7) still writes.
    const a = [
      `#1=IFCPROJECT('${guid('pa_res')}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#9=IFCWALL('${dupGuid}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);`,
      `#6=IFCWALL('${dupGuid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);`,
      `#10=IFCWALL('${minted}',$,'Wall 3',$,$,$,$,'W-3',.STANDARD.);`,
      `#7=IFCWALL('${minted}',$,'Wall 4',$,$,$,$,'W-4',.STANDARD.);`,
    ];
    // Same, with `minted` on one record only (#10 left out): #7 still keeps it.
    for (const lines of [a, a.filter(line => !line.startsWith('#10='))]) {
      const walls = linesOf((await merge([await model('a', lines)])).content, 'IFCWALL');
      expect(walls).toHaveLength(lines.filter(line => line.includes('IFCWALL(')).length); // none dropped
      const guidNamed = (name: string) => guidOf(walls.find(line => line.includes(`'${name}'`))!);
      expect(guidNamed('Wall 1')).toBe(dupGuid);
      expect(guidNamed(lines === a ? 'Wall 3' : 'Wall 4')).toBe(minted);
      expect(new Set(walls.map(guidOf)).size).toBe(walls.length);
    }
  });

  it('reserves a GlobalId a later record of the model writes, so a later model unifies onto that record (#12719)', async () => {
    const g = guid('dupres'), h = deterministicGlobalId(`${g}#a`); // the first mint candidate for G in model `a`
    // Twin of the Rust gate's `reserves_a_global_id_a_later_record_of_the_model_writes_so_a_later_model_unifies_onto_it`.
    const site = (tag: string, name: string) => [
      `#1=IFCPROJECT('${guid(`p${tag}_res`)}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCSITE('${guid(`site${tag}_res`)}',$,'${name}',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#5=IFCRELAGGREGATES('${guid(`ra${tag}_res`)}',$,$,$,#1,(#4));`,
    ];
    const a = [
      ...site('a', 'Site A'),
      `#6=IFCWALL('${g}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);`,
      `#9=IFCWALL('${g}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);`,
      `#10=IFCWALL('${h}',$,'Wall 3',$,$,$,$,'W-3',.STANDARD.);`,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rca_res')}',$,$,$,(#6,#9,#10),#4);`,
    ];
    const b = [
      ...site('b', 'Site B'),
      `#6=IFCWALL('${h}',$,'Wall 3',$,$,$,$,'W-3',.STANDARD.);`,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rcb_res')}',$,$,$,(#6),#4);`,
    ];
    const inputs = [await model('a', a), await model('b', b)];
    for (const dropEmptyContainers of [false, true]) {
      const { content, warnings } = await merge(inputs, { dropEmptyContainers, mergeSites: 'by-name' });
      const walls = linesOf(content, 'IFCWALL');
      expect(walls).toHaveLength(3); // B's 'Wall 3' unifies onto A's #10
      const guidNamed = (name: string) => guidOf(walls.find(line => line.includes(`'${name}'`))!);
      expect(guidNamed('Wall 1')).toBe(g);
      expect(guidNamed('Wall 3')).toBe(h);
      expect([g, h]).not.toContain(guidNamed('Wall 2'));
      expect(keptApart(warnings)).toEqual([]);
      expect(content.includes(guid('siteb_res'))).toBe(!dropEmptyContainers);
      expect(dangling(content)).toEqual([]);
    }
  });

  it('keeps a repeated relationship GlobalId on the copy written when the source-first one is withheld (#12719)', async () => {
    const relGuid = guid('reldup');
    // #9 precedes #8 in source, but names only the hidden #7, so visibleOnly withholds it.
    const a = [
      `#1=IFCPROJECT('${guid('pa_rel')}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCSITE('${guid('sitea_rel')}',$,'Site A',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#5=IFCRELAGGREGATES('${guid('raa_rel')}',$,$,$,#1,(#4));`,
      `#6=IFCWALL('${guid('wall6_rel')}',$,'Shown',$,$,$,$,'W-1',.STANDARD.);`,
      `#7=IFCWALL('${guid('wall7_rel')}',$,'Hidden',$,$,$,$,'W-2',.STANDARD.);`,
      `#9=IFCRELCONTAINEDINSPATIALSTRUCTURE('${relGuid}',$,$,$,(#7),#4);`,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${relGuid}',$,$,$,(#6),#4);`,
    ];
    const { content } = await merge([await model('a', a)], { visibleOnly: true, hiddenEntityIdsByModel: new Map([['a', new Set([7])]]) });
    expect(content).not.toContain(guid('wall7_rel'));
    expect(linesOf(content, 'IFCRELCONTAINEDINSPATIALSTRUCTURE').map(guidOf)).toEqual([relGuid]);
    expect(dangling(content)).toEqual([]);
  });

  it('re-stamps repeated copies in source order, as Rust does, so a later repeat binds to the same copy (#12719)', async () => {
    // Twin of the Rust gate's `re_stamps_repeated_copies_in_source_order_so_a_later_repeat_binds_to_the_same_copy`.
    const j = deterministicGlobalId(`${WALL}#b`), k = deterministicGlobalId(`${WALL}#b#0`);
    const site = (tag: string, walls: string[]) => [
      `#1=IFCPROJECT('${guid(`p${tag}_ord`)}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCSITE('${guid(`site${tag}_ord`)}',$,'Site ${tag}',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#5=IFCRELAGGREGATES('${guid(`ra${tag}_ord`)}',$,$,$,#1,(#4));`,
      ...walls,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(`rc${tag}_ord`)}',$,$,$,(${walls.map(w => w.slice(0, w.indexOf('='))).join(',')}),#4);`,
    ];
    const wall = (id: number, gid: string, name: string) => `#${id}=IFCWALL('${gid}',$,'${name}',$,$,$,$,'W-1',.STANDARD.);`;
    // B lists #9 (X) before #6 (Y), both repeating A's WALL: X is re-stamped J and Y is re-stamped K.
    const b = site('b', [wall(9, WALL, 'Wall X'), wall(6, WALL, 'Wall Y'), wall(10, guid('h_ord'), 'Other')]);
    for (const [repeated, name] of [[k, 'Wall Y'], [j, 'Wall X']]) {
      const inputs = [await model('a', building('a')), await model('b', b), await model('c', site('c', [wall(6, repeated, name)]))];
      for (const dropEmptyContainers of [false, true]) {
        const options = { schema: 'IFC4' as const, dropEmptyContainers, mergeSites: 'by-name' as const };
        const content = await mergeBothWriters(inputs, options);
        const walls = linesOf(content, 'IFCWALL');
        const guidNamed = (n: string) => walls.filter(line => line.includes(`'${n}'`)).map(guidOf);
        expect(guidNamed('Wall X')).toEqual([j]);
        expect(guidNamed('Wall Y')).toEqual([k]);
        expect(walls).toHaveLength(4); // C's wall unifies onto B's copy carrying its GlobalId
        expect(content.includes(guid('sitec_ord'))).toBe(!dropEmptyContainers);
        expect(dangling(content)).toEqual([]);
      }
    }
  });

  it('re-stamps a relationship and a wall repeating A\'s GlobalId in source order, as Rust does (#12719)', async () => {
    // Twin of the Rust gate's `re_stamps_a_relationship_and_a_wall_repeating_a_global_id_in_source_order`.
    const j = deterministicGlobalId(`${WALL}#b`), k = deterministicGlobalId(`${WALL}#b#0`);
    const rel = (id: number, wall: number) => `#${id}=IFCRELASSOCIATESMATERIAL('${WALL}',$,$,$,(#${wall}),#10);`;
    const wall = (id: number) => `#${id}=IFCWALL('${WALL}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`;
    const head = building('b').slice(0, 5), material = "#10=IFCMATERIAL('M',$,$);";
    // An aggregation carrying the same GlobalId that names only an empty, dropped site: withheld, so it takes no mint.
    const withheld = [`#11=IFCSITE('${guid('siteb_rel')}',$,'Site B',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`, `#12=IFCRELAGGREGATES('${WALL}',$,$,$,#1,(#11));`];
    // Source order rel, wall, material: with ascending ids, with the rel's id above the wall's, and behind a withheld rel.
    for (const [b, dropEmptyContainers] of [
      [[...head, rel(6, 9), wall(9), material], false], [[...head, rel(9, 6), wall(6), material], false],
      [[...head, ...withheld, rel(6, 9), wall(9), material], true],
    ] as const) {
      const inputs = [await model('a', building('a')), await model('b', [...b])];
      const options = { schema: 'IFC4' as const, dropEmptyContainers, mergeSites: 'by-name' as const };
      const content = await mergeBothWriters(inputs, options);
      expect(linesOf(content, 'IFCRELASSOCIATESMATERIAL').map(guidOf)).toEqual([j]);
      expect(linesOf(content, 'IFCWALL').filter(line => line.includes("'Wall (edited)'")).map(guidOf)).toEqual([k]);
      expect(content).not.toContain(guid('siteb_rel'));
      expect(dangling(content)).toEqual([]);
    }
  });

  it('reserves no GlobalId for a container dropEmptyContainers drops, as Rust does (#12719)', async () => {
    // Twin of the Rust gate's `reserves_no_global_id_for_a_dropped_container`.
    const s = deterministicGlobalId(`${WALL}#b`), next = deterministicGlobalId(`${WALL}#b#0`);
    // B's empty site carries S, the first mint candidate for the wall B re-stamps. It comes after the wall, so a
    // kept site is still unwritten when the wall is re-stamped and only the reservation keeps S off the wall.
    const b = [
      ...building('b').slice(0, 3),
      `#9=IFCWALL('${WALL}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
      `#10=IFCSITE('${s}',$,'Site B',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#11=IFCRELAGGREGATES('${guid('rab_drop')}',$,$,$,#1,(#10));`,
    ];
    const inputs = [await model('a', building('a')), await model('b', b)];
    for (const [dropEmptyContainers, wallGuid, siteGuids] of [[false, next, [s]], [true, s, []]] as const) {
      const content = await mergeBothWriters(inputs, { schema: 'IFC4', dropEmptyContainers, mergeSites: 'by-name' });
      expect(linesOf(content, 'IFCWALL').filter(line => line.includes("'Wall (edited)'")).map(guidOf)).toEqual([wallGuid]);
      expect(linesOf(content, 'IFCSITE').map(guidOf)).toEqual(siteGuids);
      expect(dangling(content)).toEqual([]);
    }
  });

  it('orders intra-model kept-apart copies by source byte offset so emit and planner unify C onto the same contained copy (#12719)', async () => {
    const a = await model('a', building('a'));
    // Model B repeats WALL twice with identical edited content, out of expressId order:
    // #9 (in Site B) appears before #6 (uncontained) in source bytes.
    const b = [
      `#1=IFCPROJECT('${guid('pb_ed2')}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCSITE('${guid('siteb_ed2')}',$,'Site B',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#5=IFCRELAGGREGATES('${guid('rab_ed2')}',$,$,$,#1,(#4));`,
      `#9=IFCWALL('${WALL}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
      `#6=IFCWALL('${WALL}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rcb_ed2')}',$,$,$,(#9),#4);`,
    ];
    // Model C carries the same edited wall in Site C, with a property set attached to C's wall.
    const c = [
      `#1=IFCPROJECT('${guid('pc_ed2')}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCSITE('${guid('sitec_ed2')}',$,'Site C',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
      `#5=IFCRELAGGREGATES('${guid('rac_ed2')}',$,$,$,#1,(#4));`,
      `#6=IFCWALL('${WALL}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
      `#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('rcc_ed2')}',$,$,$,(#6),#4);`,
      "#20=IFCPROPERTYSINGLEVALUE('Tag',$,IFCLABEL('fromC'),$);",
      `#30=IFCPROPERTYSET('${guid('psetc_ed2')}',$,'Pset_FromC',$,(#20));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid('rdpc_ed2')}',$,$,$,(#6),#30);`,
    ];
    const { content } = await merge([a, await model('b', b), await model('c', c)], { dropEmptyContainers: true, mergeSites: 'by-name' });
    expect(content).toContain(guid('siteb_ed2'));
    expect(content).not.toContain(guid('sitec_ed2'));
    expect(linesOf(content, 'IFCWALL')).toHaveLength(3);
    // C's property-set relation must point to the exact wall contained in Site B (B's #9, not uncontained B's #6).
    const siteBContainment = linesOf(content, 'IFCRELCONTAINEDINSPATIALSTRUCTURE').find(l => l.includes(guid('rcb_ed2')))!;
    const containedWallRef = /\(#(\d+)\)/.exec(siteBContainment)![1];
    const rdpC = linesOf(content, 'IFCRELDEFINESBYPROPERTIES').find(l => l.includes(guid('rdpc_ed2')))!;
    expect(rdpC).toContain(`(#${containedWallRef})`);
    expect(dangling(content)).toEqual([]);
  });

  it('does not emit a container-diff warning for an excluded or dropped empty container (#12661)', async () => {
    const withSpace = (tag: string, spaceName: string) => [
      ...building(tag),
      `#14=IFCSPACE('${guid('space1')}',$,'${spaceName}',$,$,$,$,'Office',.ELEMENT.,.INTERNAL.,$);`,
      `#15=IFCRELAGGREGATES('${guid(`ra2${tag}`)}',$,$,$,#4,(#14));`,
    ];
    // Hiding #14 (IfcSpace) in B excludes it from visibility, so #14 emits no #12661 warning.
    const hidden = await merge(
      [await model('a', withSpace('a', 'Room A')), await model('b', withSpace('b', 'Room B'))],
      { visibleOnly: true, hiddenEntityIdsByModel: new Map([['b', new Set([14])]]) },
    );
    expect(hidden.warnings.filter(w => w.includes('(#12661)'))).toEqual([]);

    // Kept, the shared empty storey reports its Name diff; dropped by dropEmptyContainers, it is never
    // written, so no later storey unifies onto an emitted record and none is reported.
    const emptyStorey = (tag: string, name: string) => [
      `#1=IFCPROJECT('${guid(`pe${tag}`)}',$,'P',$,$,$,$,$,#3);`,
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#3=IFCUNITASSIGNMENT((#2));',
      `#4=IFCBUILDINGSTOREY('${guid('emptystorey')}',$,'${name}',$,$,$,$,$,.ELEMENT.,0.);`,
      `#5=IFCRELAGGREGATES('${guid(`rae${tag}`)}',$,$,$,#1,(#4));`,
    ];
    const emptyModels = async () => [await model('a', emptyStorey('a', 'Empty A')), await model('b', emptyStorey('b', 'Empty B'))];
    const kept = await merge(await emptyModels(), {});
    expect(kept.warnings.filter(w => w.includes('(#12661)'))).toEqual([
      `1 spatial container(s) unified by GlobalId with differing attributes; the earlier model's attributes were kept (#12661): IfcBuildingStorey ${guid('emptystorey')} from model b`,
    ]);
    const dropped = await merge(await emptyModels(), { dropEmptyContainers: true });
    expect(linesOf(dropped.content, 'IFCBUILDINGSTOREY')).toHaveLength(0);
    expect(dropped.warnings.filter(w => w.includes('(#12661)'))).toEqual([]);
  });
});
