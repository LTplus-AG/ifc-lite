/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A record withheld by the export counts as missing for every record that
 * names it, across multiple steps, created records, cycles, schema
 * conversions, and merged exports (#15065).
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';
import type { IfcSchemaVersion } from './schema-converter.js';

const BASE_DATA = [
  "#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);",
  "#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);",
  '#3=IFCAXIS2PLACEMENT3D(#4,$,$);',
  '#4=IFCCARTESIANPOINT((0.,0.,0.));',
  "#5=IFCSPACE('0OSuGGYUFyIf0LtE29OSu5',$,'Space',$,$,$,$,$,.ELEMENT.,$,$);",
  "#6=IFCRELSPACEBOUNDARY('0OSuGGYUFyIf0LtE29OSu6',$,$,$,#5,$,$,.VIRTUAL.,.NOTDEFINED.);",
  "#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);",
  '#10=IFCCARTESIANPOINT((0.,0.,0.));',
  '#11=IFCCARTESIANPOINT((1.,0.,0.));',
  '#12=IFCSTYLEDITEM(#10,(#13),$);',
  "#13=IFCSURFACESTYLE('S',.BOTH.,(#14));",
  '#14=IFCSURFACESTYLESHADING(#15,$);',
  '#15=IFCCOLOURRGB($,1.,0.,0.);',
  "#16=IFCPRESENTATIONLAYERASSIGNMENT('Layer',$,(#12,#11),$);",
];

function makeStep(schema: string, dataLines: readonly string[]): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    ...dataLines,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

async function openModel(schema: string, dataLines: readonly string[]): Promise<{ store: IfcDataStore; view: MutablePropertyView }> {
  const bytes = new TextEncoder().encode(makeStep(schema, dataLines));
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'model');
  view.setExpressIdWatermark(100);
  return { store, view };
}

/** Return every `#N` reference in the DATA section that has no `#N=` definition. */
function danglingRefs(stepText: string): string[] {
  const dataStart = stepText.indexOf('DATA;');
  const body = dataStart >= 0 ? stepText.slice(dataStart) : stepText;
  const lines = body.split('\n').filter((line) => line.startsWith('#'));
  const defined = new Set<string>();
  for (const line of lines) {
    const eq = line.indexOf('=');
    if (eq > 0) defined.add(line.slice(0, eq).trim());
  }
  const found: string[] = [];
  for (const line of lines) {
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    let inString = false;
    for (let i = eq + 1; i < line.length; i++) {
      const ch = line[i];
      if (ch === "'") {
        if (inString && line[i + 1] === "'") {
          i++;
        } else {
          inString = !inString;
        }
        continue;
      }
      if (inString) continue;
      if (ch === '/' && line[i + 1] === '*') {
        const end = line.indexOf('*/', i + 2);
        i = end < 0 ? line.length : end + 1;
        continue;
      }
      if (ch === '#') {
        let j = i + 1;
        while (j < line.length && line[j] >= '0' && line[j] <= '9') j++;
        if (j > i + 1) {
          const ref = line.slice(i, j);
          if (!defined.has(ref)) found.push(`${ref} in ${line}`);
          i = j - 1;
        }
      }
    }
  }
  return found;
}

const PAIRS: ReadonlyArray<readonly [from: IfcSchemaVersion, to: IfcSchemaVersion]> = [
  ['IFC4', 'IFC4'],
  ['IFC4', 'IFC2X3'],
  ['IFC4X3', 'IFC4'],
  ['IFC4X3', 'IFC2X3'],
  ['IFC2X3', 'IFC4'],
  ['IFC2X3', 'IFC4X3'],
];

describe('withheld record cascade (#15065)', () => {
  it.each(PAIRS)('%s -> %s: a presentation layer drops a style withheld after a deletion', async (from, to) => {
    const { store, view } = await openModel(from, BASE_DATA);
    view.deleteEntity(10);
    const { content, stats } = new StepExporter(store, view).export({ schema: to, timeStamp: '2026-01-01T00:00:00' });
    const text = new TextDecoder().decode(content);

    expect(danglingRefs(text)).toEqual([]);
    expect(text).not.toContain('#12=');
    expect(text).toContain("#16=IFCPRESENTATIONLAYERASSIGNMENT('Layer',$,(#11),$);");
    expect(stats.warnings.some((w) => w.includes('Entity #12 (IfcStyledItem) was withheld'))).toBe(true);
  });

  it.each([
    ['IFC4', 'IFC4'],
    ['IFC4', 'IFC2X3'],
    ['IFC4X3', 'IFC4'],
    ['IFC4X3', 'IFC2X3'],
  ] as const)('%s -> %s: created layers drop or withhold after a created or source style is withheld', async (from, to) => {
    const { store, view } = await openModel(from, BASE_DATA);
    view.deleteEntity(10);
    const createdStyle = view.createEntity('IfcStyledItem', ['#10', ['#13'], null]).expressId;
    const keptLayer = view.createEntity('IfcPresentationLayerAssignment', ['New', null, [`#${createdStyle}`, '#11'], null]).expressId;
    const emptyLayer = view.createEntity('IfcPresentationLayerAssignment', ['OnlyWithheld', null, [`#${createdStyle}`], null]).expressId;
    const mixedLayer = view.createEntity('IfcPresentationLayerAssignment', ['FromSourceStyle', null, ['#12', '#11'], null]).expressId;

    const { content, stats } = new StepExporter(store, view).export({ schema: to, timeStamp: '2026-01-01T00:00:00' });
    const text = new TextDecoder().decode(content);

    expect(danglingRefs(text)).toEqual([]);
    expect(text).not.toContain(`#${createdStyle}=`);
    expect(text).not.toContain(`#${emptyLayer}=`);
    expect(text).toContain(`#${keptLayer}=IFCPRESENTATIONLAYERASSIGNMENT('New',$,(#11),$);`);
    expect(text).toContain(`#${mixedLayer}=IFCPRESENTATIONLAYERASSIGNMENT('FromSourceStyle',$,(#11),$);`);
    expect(stats.warnings.some((w) => w.includes(`Entity #${createdStyle} (IfcStyledItem) was withheld`))).toBe(true);
    expect(stats.warnings.some((w) => w.includes(`Entity #${emptyLayer} (IfcPresentationLayerAssignment) was withheld`))).toBe(true);
    expect(stats.newEntityCount).toBe(2);
  });

  it.each([
    ['IFC4', 'IFC4'],
    ['IFC4', 'IFC2X3'],
  ] as const)('%s -> %s: multi-step reverse-ordered chain cascades through layers, rels, and non-style records', async (from, to) => {
    const data = [
      "#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);",
      "#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);",
      '#3=IFCAXIS2PLACEMENT3D(#4,$,$);',
      '#4=IFCCARTESIANPOINT((0.,0.,0.));',
      "#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,#25,$,$);",
      '#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#19));',
      "#19=IFCSTYLEDREPRESENTATION(#2,'Style','Style',(#12));",
      "#17=IFCRELASSOCIATESDOCUMENT('0OSuGGYUFyIf0LtE29OS17',$,$,$,(#16),#18);",
      "#18=IFCDOCUMENTREFERENCE($,$,'Doc',$,$);",
      "#16=IFCPRESENTATIONLAYERASSIGNMENT('Layer',$,(#12),$);",
      '#12=IFCSTYLEDITEM(#10,(#13),$);',
      "#13=IFCSURFACESTYLE('S',.BOTH.,(#14));",
      '#14=IFCSURFACESTYLESHADING(#15,$);',
      '#15=IFCCOLOURRGB($,1.,0.,0.);',
      '#10=IFCCARTESIANPOINT((0.,0.,0.));',
    ];
    const { store, view } = await openModel(from, data);
    view.deleteEntity(10);
    const { content, stats } = new StepExporter(store, view).export({ schema: to, timeStamp: '2026-01-01T00:00:00' });
    const text = new TextDecoder().decode(content);

    expect(danglingRefs(text)).toEqual([]);
    for (const id of [10, 12, 16, 17, 19, 25]) {
      expect(text).not.toContain(`#${id}=`);
    }
    expect(text).toMatch(/#8=IFCWALL\('0OSuGGYUFyIf0LtE29OSuH',[^,]+,'Wall',\$,\$,\$,\$,\$(?:,\$)?\);/);
    expect(stats.warnings.some((w) => w.includes('Entity #12 (IfcStyledItem) was withheld'))).toBe(true);
    expect(stats.warnings.some((w) => w.includes('Entity #16 (IfcPresentationLayerAssignment) was withheld'))).toBe(true);
    expect(stats.warnings.some((w) => w.includes('Relationship #17 (IfcRelAssociatesDocument) was withheld'))).toBe(true);
    expect(stats.warnings.some((w) => w.includes('Entity #19 (IfcStyledRepresentation) was withheld'))).toBe(true);
    expect(stats.warnings.some((w) => w.includes('Entity #25 (IfcProductDefinitionShape) was withheld'))).toBe(true);
    if (to === 'IFC2X3') {
      // Only surviving rooted records (#1, #8) lack OwnerHistory — cascade-withheld #17 must not be counted.
      expect(stats.warnings.some((w) => w.includes('2 record(s) keep $ in OwnerHistory'))).toBe(true);
    }
  });

  it('terminates on cycles (untouched, partially narrowed, and fully withheld)', async () => {
    const data = [
      ...BASE_DATA,
      "#18=IFCDOCUMENTREFERENCE($,$,'Doc',$,$);",
      // Untouched live cycle
      "#20=IFCPRESENTATIONLAYERASSIGNMENT('LiveA',$,(#21,#11),$);",
      "#21=IFCPRESENTATIONLAYERASSIGNMENT('LiveB',$,(#20,#11),$);",
      // Partially narrowed cycle (drops #12, survives via #23)
      "#22=IFCPRESENTATIONLAYERASSIGNMENT('HitA',$,(#12,#23),$);",
      "#23=IFCPRESENTATIONLAYERASSIGNMENT('HitB',$,(#22),$);",
      // Fully withheld cycle (#30 -> #31 -> #32 -> #31)
      '#30=IFCSTYLEDITEM(#10,(#31),$);',
      '#31=IFCSTYLEDITEM(#30,(#32),$);',
      "#32=IFCPRESENTATIONLAYERASSIGNMENT('Loop',$,(#31),$);",
      // Mutual relationship cycle (#40 names deleted #10; #41 names only #40)
      "#40=IFCRELASSOCIATESDOCUMENT('0OSuGGYUFyIf0LtE29OS40',$,$,$,(#41),#10);",
      "#41=IFCRELASSOCIATESDOCUMENT('0OSuGGYUFyIf0LtE29OS41',$,$,$,(#40),#18);",
    ];
    const { store, view } = await openModel('IFC4', data);
    view.deleteEntity(10);
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', timeStamp: '2026-01-01T00:00:00' });
    const text = new TextDecoder().decode(content);

    expect(danglingRefs(text)).toEqual([]);
    expect(text).toContain("#20=IFCPRESENTATIONLAYERASSIGNMENT('LiveA',$,(#21,#11),$);");
    expect(text).toContain("#21=IFCPRESENTATIONLAYERASSIGNMENT('LiveB',$,(#20,#11),$);");
    expect(text).toContain("#22=IFCPRESENTATIONLAYERASSIGNMENT('HitA',$,(#23),$);");
    expect(text).toContain("#23=IFCPRESENTATIONLAYERASSIGNMENT('HitB',$,(#22),$);");
    for (const id of [30, 31, 32, 40, 41]) {
      expect(text).not.toContain(`#${id}=`);
    }
    expect(stats.warnings.filter((w) => w.includes('#31 (')).length).toBe(1);
    expect(stats.warnings.filter((w) => w.includes('#32 (')).length).toBe(1);
    expect(stats.warnings.filter((w) => w.includes('#41 (')).length).toBe(1);
  });

  it.each([
    ['IFC2X3', 'IFC4'],
    ['IFC2X3', 'IFC4X3'],
  ] as const)('%s -> %s: cascades past a withheld relationship naming an omitted space boundary', async (from, to) => {
    const { store, view } = await openModel(from, BASE_DATA);
    const doc = view.createEntity('IfcDocumentReference', [null, null, 'Doc', null, null]).expressId;
    const rel1 = view.createEntity('IfcRelAssociatesDocument', ['0OSuGGYUFyIf0LtE29OS60', null, null, null, ['#6'], `#${doc}`]).expressId;
    const rel2 = view.createEntity('IfcRelAssociatesDocument', ['0OSuGGYUFyIf0LtE29OS62', null, null, null, [`#${rel1}`], `#${doc}`]).expressId;

    const { content, stats } = new StepExporter(store, view).export({ schema: to, timeStamp: '2026-01-01T00:00:00' });
    const text = new TextDecoder().decode(content);

    expect(danglingRefs(text)).toEqual([]);
    expect(text).not.toContain(`#${rel1}=`);
    expect(text).not.toContain(`#${rel2}=`);
    expect(stats.warnings.some((w) => w.includes(`Relationship #${rel1} (IfcRelAssociatesDocument) was withheld`))).toBe(true);
    expect(stats.warnings.some((w) => w.includes(`Relationship #${rel2} (IfcRelAssociatesDocument) was withheld`))).toBe(true);
  });

  it.each(['IFC4', 'IFC2X3'] as const)('merge to %s: cascades withheld styles and forwards warnings with model label', async (targetSchema) => {
    const first = await openModel('IFC4', BASE_DATA);
    const secondData = BASE_DATA.map((line) => line.replace(/0OSu/g, '1OSu'));
    const second = await openModel('IFC4', secondData);
    second.view.deleteEntity(10);
    const createdStyle = second.view.createEntity('IfcStyledItem', ['#10', ['#13'], null]).expressId;
    const keptLayer = second.view.createEntity('IfcPresentationLayerAssignment', ['New', null, [`#${createdStyle}`, '#11'], null]).expressId;
    const emptyLayer = second.view.createEntity('IfcPresentationLayerAssignment', ['OnlyWithheld', null, [`#${createdStyle}`], null]).expressId;

    const { content, stats } = await new MergedExporter([
      { id: 'a', name: 'First', dataStore: first.store },
      { id: 'b', name: 'Second', dataStore: second.store, mutationView: second.view },
    ]).exportAsync({ schema: targetSchema });
    const text = new TextDecoder().decode(content);

    expect(danglingRefs(text)).toEqual([]);
    expect(text).not.toContain("'OnlyWithheld'");
    expect(text).toContain("'New'");
    expect(keptLayer).toBeGreaterThan(0);
    expect(stats.warnings.some((w) => w.includes(`Second: Entity #12 (IfcStyledItem) was withheld`))).toBe(true);
    expect(stats.warnings.some((w) => w.includes(`Second: Entity #${createdStyle} (IfcStyledItem) was withheld`))).toBe(true);
    expect(stats.warnings.some((w) => w.includes(`Second: Entity #${emptyLayer} (IfcPresentationLayerAssignment) was withheld`))).toBe(true);
  });

  it('handles a deep reverse-ordered chain inside a large model linearly', async () => {
    const data = [...BASE_DATA];
    const chainLen = 400;
    const chainBase = 2000;
    // Reverse order: #2000 -> #2001 -> ... -> #2399 -> #12 -> #10 (deleted)
    for (let i = 0; i < chainLen; i++) {
      const id = chainBase + i;
      const target = i === chainLen - 1 ? 12 : id + 1;
      data.push(`#${id}=IFCPRESENTATIONLAYERASSIGNMENT('C${i}',$,(#${target}),$);`);
    }
    for (let i = 0; i < 1500; i++) {
      data.push(`#${5000 + i}=IFCCARTESIANPOINT((${i}.,0.,0.));`);
    }
    const { store, view } = await openModel('IFC4', data);
    view.deleteEntity(10);
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', timeStamp: '2026-01-01T00:00:00' });
    const text = new TextDecoder().decode(content);

    expect(danglingRefs(text)).toEqual([]);
    expect(text).not.toContain(`#${chainBase}=`);
    expect(text).not.toContain(`#${chainBase + chainLen - 1}=`);
    expect(text).toContain('#5000=IFCCARTESIANPOINT((0.,0.,0.));');
    expect(text).toContain('#6499=IFCCARTESIANPOINT((1499.,0.,0.));');
    expect(stats.warnings.filter((w) => w.includes('was withheld from the export')).length).toBe(chainLen + 1);
  });

  it('IFC2X3: narrows SELECT-typed aggregate and withholds when empty', async () => {
    const data = [
      ...BASE_DATA,
      '#21=IFCGEOMETRICSET((#12,#11));',
      '#22=IFCGEOMETRICSET((#12));',
    ];
    const { store, view } = await openModel('IFC2X3', data);
    view.deleteEntity(10);
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC2X3', timeStamp: '2026-01-01T00:00:00' });
    const text = new TextDecoder().decode(content);

    expect(danglingRefs(text)).toEqual([]);
    expect(text).toContain('#21=IFCGEOMETRICSET((#11));');
    expect(text).not.toContain('#22=');
    expect(stats.warnings.some((w) => w.includes('Entity #22 (IfcGeometricSet) was withheld'))).toBe(true);
  });

  it('cascades an unedited retype-withheld IFCRELDEFINESBYTYPE without deletions', async () => {
    const data = [
      "#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);",
      "#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);",
      "#9=IFCWALLTYPE('0OSuGGYUFyIf0LtE29OSu9',$,'WT',$,$,$,$,$,$,.STANDARD.);",
      "#18=IFCDOCUMENTREFERENCE($,$,'Doc',$,$);",
      "#20=IFCRELDEFINESBYTYPE('0OSuGGYUFyIf0LtE29OS20',$,$,$,(#8),#9);",
      "#22=IFCRELASSOCIATESDOCUMENT('0OSuGGYUFyIf0LtE29OS22',$,$,$,(#20),#18);",
    ];
    const { store, view } = await openModel('IFC4', data);
    view.setEntityType(8, 'IfcSlab');
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', timeStamp: '2026-01-01T00:00:00' });
    const text = new TextDecoder().decode(content);

    expect(danglingRefs(text)).toEqual([]);
    expect(text).not.toContain('#20=');
    expect(text).not.toContain('#22=');
    expect(stats.warnings.some((w) => w.includes('Relationship #22 (IfcRelAssociatesDocument) was withheld'))).toBe(true);
  });

  it('drops rounded-value warnings for a cascade-withheld record on non-converting export', async () => {
    const { store, view } = await openModel('IFC4', BASE_DATA);
    view.deleteEntity(10);
    const map = view.createEntity('IfcIndexedTriangleTextureMap', [['#13'], '#12', '#11', [[2.5, 1, 2]]]).expressId;
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', timeStamp: '2026-01-01T00:00:00' });
    const text = new TextDecoder().decode(content);

    expect(danglingRefs(text)).toEqual([]);
    expect(text).not.toContain(`#${map}=`);
    expect(stats.warnings.some((w) => w.includes(`Entity #${map} (IfcIndexedTriangleTextureMap) was withheld`))).toBe(true);
    expect(stats.warnings.filter((w) => w.includes('was written as'))).toEqual([]);
    expect(stats.changedValues ?? []).toEqual([]);
  });
});
