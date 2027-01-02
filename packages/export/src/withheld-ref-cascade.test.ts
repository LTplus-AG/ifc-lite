/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Withheld-record cascade across source/created records, schemas and merges (#15065). */

import { describe, expect, it } from 'vitest';
import { extractPropertiesOnDemand, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { stepRecordHead, stepRecordId } from './step-record-frame.js';
import { forEachExpressRef } from './step-ref-scan.js';
import { parseStep } from './step-subset.js';
import { refsOutsideStrings, splitTopLevelArgs } from './step-subset-relations.js';

const BASE_DATA = [
  "#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);",
  "#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);",
  '#3=IFCAXIS2PLACEMENT3D(#4,$,$);', '#4=IFCCARTESIANPOINT((0.,0.,0.));',
  "#5=IFCSPACE('0OSuGGYUFyIf0LtE29OSu5',$,'Space',$,$,$,$,$,.ELEMENT.,$,$);",
  "#6=IFCRELSPACEBOUNDARY('0OSuGGYUFyIf0LtE29OSu6',$,$,$,#5,$,$,.VIRTUAL.,.NOTDEFINED.);",
  "#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);",
  '#10=IFCCARTESIANPOINT((0.,0.,0.));', '#11=IFCCARTESIANPOINT((1.,0.,0.));',
  '#12=IFCSTYLEDITEM(#10,(#13),$);', "#13=IFCSURFACESTYLE('S',.BOTH.,(#14));",
  '#14=IFCSURFACESTYLESHADING(#15,$);', '#15=IFCCOLOURRGB($,1.,0.,0.);',
  "#16=IFCPRESENTATIONLAYERASSIGNMENT('Layer',$,(#12,#11),$);",
];

const makeStep = (schema: string, dataLines: readonly string[]): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${dataLines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;

async function openModel(schema: string, dataLines: readonly string[]): Promise<{ store: IfcDataStore; view: MutablePropertyView }> {
  const bytes = new TextEncoder().encode(makeStep(schema, dataLines));
  const store = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor((id, current = view, occurrenceId = id) => extractPropertiesOnDemand(store, id, current, occurrenceId));
  view.setExpressIdWatermark(100);
  return { store, view };
}

function danglingRefs(stepText: string): string[] {
  const body = stepText.includes('DATA;') ? stepText.slice(stepText.indexOf('DATA;')) : stepText;
  const records = body.split('\n').flatMap((line) => {
    const id = stepRecordId(line), head = stepRecordHead(line);
    return id === null || head === null ? [] : [{ line, id, args: line.slice(head.open + 1) }];
  });
  const defined = new Set(records.map(({ id }) => id));
  const found: string[] = [];
  for (const { line, args } of records) {
    forEachExpressRef(args, (id) => { if (!defined.has(id)) found.push(`#${id} in ${line}`); return false; });
  }
  return found;
}

const PAIRS: ReadonlyArray<readonly [IfcSchemaVersion, IfcSchemaVersion]> = [
  ['IFC4', 'IFC4'], ['IFC4', 'IFC2X3'], ['IFC4X3', 'IFC4'], ['IFC4X3', 'IFC2X3'], ['IFC2X3', 'IFC4'], ['IFC2X3', 'IFC4X3'],
];

describe('withheld record cascade (#15065)', () => {
  it('keeps the quoted layer name #12 while removing the reference to withheld style #12', async () => {
    const { store, view } = await openModel('IFC4', BASE_DATA.map((l) => (l.startsWith('#16=') ? l.replace("'Layer'", "'#12'") : l)));
    view.deleteEntity(10);
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4' });
    const text = new TextDecoder().decode(content);
    const { instances } = parseStep(text);
    expect(instances.has(10) || instances.has(12)).toBe(false);
    const layer = instances.get(16);
    if (!layer) throw new Error('Layer #16 must survive');
    expect(splitTopLevelArgs(layer.body)).toEqual(["'#12'", '$', '(#11)', '$']);
    expect(refsOutsideStrings(layer.body)).not.toContain(12);
    expect(danglingRefs(text)).toEqual([]);
    expect(stats.warnings.filter((w) => w.includes('Entity #12 (IfcStyledItem) was withheld'))).toHaveLength(1);
  });

  it('withholds a material definition whose only style is unreadable, and narrows a layer that also names a point', async () => {
    const { store, view } = await openModel('IFC4', [
      ...BASE_DATA,
      "#50=IFCMATERIAL('Other',$,$);",
      '#51=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#53),#50);',
      '#52=IFCSTYLEDITEM($,(#13),.0.);', // .0. is not a STEP value, so the record does not scan
      "#53=IFCSTYLEDREPRESENTATION(#2,'Style','Material',(#52));",
      "#54=IFCPRESENTATIONLAYERASSIGNMENT('Mixed',$,(#52,#11),$);",
    ]);
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4' });
    const text = new TextDecoder().decode(content);
    expect(danglingRefs(text)).toEqual([]);
    expect(text).toContain("#50=IFCMATERIAL('Other',$,$);");
    expect(text).toContain("#54=IFCPRESENTATIONLAYERASSIGNMENT('Mixed',$,(#11),$);");
    for (const [id, type] of [[51, 'IfcMaterialDefinitionRepresentation'], [52, 'IfcStyledItem'], [53, 'IfcStyledRepresentation']] as const) {
      expect(text).not.toContain(`#${id}=`);
      expect(stats.warnings.filter(w => w.includes(`Entity #${id} (${type}) was withheld`))).toHaveLength(1);
    }
  });

  it('reports one material downgrade warning for source and created users of a withheld relationship (#10911)', async () => {
    const { store, view } = await openModel('IFC4', [
      "#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);",
      "#5=IFCMATERIALPROPERTIES('Pset_x',$,(#6),#8);",
      "#6=IFCPROPERTYSINGLEVALUE('p',$,IFCLABEL('v'),$);",
      "#8=IFCMATERIAL('Concrete',$,$);",
      "#9=IFCMATERIAL('Steel',$,$);",
    ]);
    const created = view.createEntity('IfcMaterialProperties', ['Q', null, ['#6'], '#8']).expressId;
    view.setEntityType(8, 'IfcRelAggregates');
    view.setPositionalAttribute(8, 4, '#9');
    view.setPositionalAttribute(8, 5, '(#1)');
    view.deleteEntity(9);
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC2X3', applyMutations: true });
    const text = new TextDecoder().decode(content);
    expect(danglingRefs(text)).toEqual([]);
    for (const id of [5, 8, created]) expect(text).not.toContain(`#${id}=`);
    expect(stats.warnings.filter(w => w.includes('Relationship #8 (IfcRelAggregates) was withheld'))).toHaveLength(1);
    expect(stats.warnings.filter(w => w.includes(' (IfcMaterialProperties) was withheld'))).toHaveLength(0);
    const listEn = `#5 (an unread record), #${created} (an unread record)`;
    const messages = stats.warnings.filter(w => w.includes('IfcMaterialProperties record(s) were not written'));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(listEn);
    expect(stats.warningDetails?.filter(d => d.code === 'materialProperties')).toMatchObject([
      { message: messages[0], params: { count: 2, ids: `#5, #${created}`, listEn } },
    ]);
  });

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

  it.each([['IFC4', 'IFC4'], ['IFC4', 'IFC2X3'], ['IFC4X3', 'IFC4'], ['IFC4X3', 'IFC2X3']] as const)(
    '%s -> %s: created layers drop or withhold after a created or source style is withheld', async (from, to) => {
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
      expect(stats.warnings.some((w) => w.includes(`Entity #${emptyLayer} (IfcPresentationLayerAssignment) was withheld`))).toBe(true);
      expect(stats.newEntityCount).toBe(2);
    },
  );

  // Same lower bounds as the Rust writer's layer_styles_may_be_empty_but_assigned_items_may_not_15065.
  it.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('%s keeps an empty LayerStyles list but requires AssignedItems', async schema => {
    const { store, view } = await openModel(schema, [
      ...BASE_DATA,
      "#21=IFCPRESENTATIONLAYERWITHSTYLE('Keep',$,(#11),$,.T.,.F.,.F.,(#13));",
      "#22=IFCPRESENTATIONLAYERWITHSTYLE('Drop',$,(#12),$,.T.,.F.,.F.,(#13));",
    ]);
    view.deleteEntity(13);
    const { content, stats } = new StepExporter(store, view).export({ schema });
    const text = new TextDecoder().decode(content);
    expect(danglingRefs(text)).toEqual([]);
    expect(text).toContain("#21=IFCPRESENTATIONLAYERWITHSTYLE('Keep',$,(#11),$,.T.,.F.,.F.,());");
    expect(text).not.toContain('#22=');
    expect(stats.warnings.filter(w => w.includes('Entity #22 (IfcPresentationLayerWithStyle) was withheld'))).toHaveLength(1);
  });

  it('counts only the edited layer that keeps an assigned item', async () => {
    const { store, view } = await openModel('IFC4', [
      ...BASE_DATA, "#17=IFCPRESENTATIONLAYERASSIGNMENT('Only',$,(#12),$);",
    ]);
    view.setPositionalAttribute(16, 0, 'Survivor');
    view.setPositionalAttribute(17, 0, 'Lost');
    view.deleteEntity(10);
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4' });
    const text = new TextDecoder().decode(content);
    expect(danglingRefs(text)).toEqual([]);
    expect(text).toContain("#16=IFCPRESENTATIONLAYERASSIGNMENT('Survivor',$,(#11),$);");
    expect(text).not.toContain('#17=');
    expect(stats.modifiedEntityCount).toBe(1);
    expect(text).toContain('Re-exported by ifc-lite, 1 modification');
  });

  function visibilityModel(extra: readonly string[] = [], guidPrefix = '0OSu') {
    return openModel('IFC4', [
      "#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSu1',$,'P',$,$,$,$,(#4),$);", "#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);",
      '#6=IFCAXIS2PLACEMENT3D(#9,$,$);', '#9=IFCCARTESIANPOINT((0.,0.,0.));', '#7=IFCCARTESIANPOINT((0.,0.));', '#8=IFCCARTESIANPOINT((1.,0.));',
      '#5=IFCPOLYLINE((#7,#8));', '#10=IFCPOLYLINE((#8,#7));', '#2=IFCPRODUCTDEFINITIONSHAPE($,$,(#3,#16));',
      "#3=IFCSHAPEREPRESENTATION(#4,'Axis','Curve2D',(#5));", "#16=IFCSTYLEDREPRESENTATION(#4,'Style','Style',(#14));",
      "#20=IFCWALL('0OSuGGYUFyIf0LtE29OSu2',$,'Visible',$,$,$,#2,$,.NOTDEFINED.);", '#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));',
      "#22=IFCSHAPEREPRESENTATION(#4,'Axis','Curve2D',(#10));", "#23=IFCWALL('0OSuGGYUFyIf0LtE29OSu3',$,'Hidden',$,$,$,#21,$,.NOTDEFINED.);",
      '#11=IFCCOLOURRGB($,1.,0.,0.);', '#12=IFCSURFACESTYLESHADING(#11,$);', "#13=IFCSURFACESTYLE('S',.BOTH.,(#12));",
      '#14=IFCSTYLEDITEM(#5,(#13),$);', '#15=IFCSTYLEDITEM(#10,(#13),$);',
      "#24=IFCPRESENTATIONLAYERASSIGNMENT('Shared',$,(#15,#5),$);", "#25=IFCPRESENTATIONLAYERASSIGNMENT('OnlyHiddenStyle',$,(#15),$);",
      ...extra,
    ].map(line => line.replace("'0OSu", `'${guidPrefix}`)));
  }

  it('direct visibility-filtered merge cascades a withheld styled item across sync and async export', async () => {
    const { store } = await visibilityModel();
    const exporter = new MergedExporter([{ id: 'm', name: 'M', dataStore: store }]);
    const opts = { schema: 'IFC4' as const, visibleOnly: true, hiddenEntityIdsByModel: new Map([['m', new Set([23])]]) };
    for (const { content, stats } of [exporter.export(opts), await exporter.exportAsync(opts)]) {
      const text = new TextDecoder().decode(content);
      expect(danglingRefs(text)).toEqual([]);
      expect(text).not.toContain('#15=');
      expect(text).toContain("#24=IFCPRESENTATIONLAYERASSIGNMENT('Shared',$,(#5),$);");
      expect(text).not.toContain("'OnlyHiddenStyle'");
      for (const [id, type] of [[15, 'IfcStyledItem'], [25, 'IfcPresentationLayerAssignment']] as const) {
        const message = stats.warnings.find(w => w.includes(`M: Entity #${id} (${type}) was withheld`));
        expect(message).toBeDefined();
        expect(stats.warningDetails?.find(d => d.message === message)).toMatchObject({
          code: 'styleWithheld', model: 'M', params: { id, type },
        });
      }
    }
  });

  it('reports source IDs for direct and cascaded omissions in the second model (#15065)', async () => {
    // A ends at #25. Its walls occupy both IDs that B loses, so they must survive.
    const a = await openModel('IFC4', [
      "#1=IFCPROJECT('1OSuGGYUFyIf0LtE29OSu1',$,'First',$,$,$,$,$,$);",
      "#15=IFCWALL('1OSuGGYUFyIf0LtE29OSu2',$,'First wall',$,$,$,$,$,.NOTDEFINED.);",
      "#25=IFCWALL('1OSuGGYUFyIf0LtE29OSu3',$,'Second wall',$,$,$,$,$,.NOTDEFINED.);",
    ]);
    const b = await visibilityModel();
    const exporter = new MergedExporter([
      { id: 'a', name: 'A', dataStore: a.store },
      { id: 'b', name: 'B', dataStore: b.store },
    ]);
    const opts = { schema: 'IFC4' as const, visibleOnly: true, hiddenEntityIdsByModel: new Map([['b', new Set([23])]]) };
    for (const { content, stats } of [exporter.export(opts), await exporter.exportAsync(opts)]) {
      const text = new TextDecoder().decode(content);
      expect(danglingRefs(text)).toEqual([]);
      expect(text).toContain('#15=IFCWALL(');
      expect(text).toContain('#25=IFCWALL(');
      expect(text).toContain("#49=IFCPRESENTATIONLAYERASSIGNMENT('Shared',$,(#30),$);");
      for (const [id, mergedId, type] of [[15, 40, 'IfcStyledItem'], [25, 50, 'IfcPresentationLayerAssignment']] as const) {
        expect(text).not.toContain(`#${mergedId}=`);
        const message = stats.warnings.find(w => w.startsWith(`B: Entity #${id} (${type}) was withheld`));
        expect(message).toBeDefined();
        expect(stats.warnings.some(w => w.startsWith(`B: Entity #${mergedId} (`))).toBe(false);
        expect(stats.warningDetails?.find(d => d.message === message)).toMatchObject({
          code: 'styleWithheld', model: 'B', params: { id, type },
        });
      }
    }
  });

  it('splits multi-set relations while a visible-only IFC2X3 merge withholds a style (#14665, #15065)', async () => {
    const sets = (definition: string): string[] => [
      "#30=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);", "#32=IFCPROPERTYSET('0OSuGGYUFyIf0LtE29OS32',$,'Pset_A',$,(#30));",
      "#34=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('o'),$);", "#36=IFCPROPERTYSET('0OSuGGYUFyIf0LtE29OS36',$,'Pset_B',$,(#34));",
      `#40=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OS40',$,'both',$,(#20,#23),${definition});`,
      `#41=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OS41',$,'hidden',$,(#23),${definition});`,
    ];
    const a = await visibilityModel(sets('IFCPROPERTYSETDEFINITIONSET((#32,#36))'));
    const b = await visibilityModel(sets('(#32,#36)'), '1OSu');
    const exporter = new MergedExporter([{ id: 'a', name: 'A', dataStore: a.store }, { id: 'b', name: 'B', dataStore: b.store }]);
    const opts = { schema: 'IFC2X3' as const, visibleOnly: true, hiddenEntityIdsByModel: new Map([['a', new Set([23])], ['b', new Set([23])]]) };
    for (const { content, stats } of [exporter.export(opts), await exporter.exportAsync(opts)]) {
      const text = new TextDecoder().decode(content);
      expect(danglingRefs(text)).toEqual([]);
      const saved = await new IfcParser().parseColumnar(content.slice().buffer, { disableWorkerScan: true });
      // B follows A, whose last ID is #41. Each visible wall keeps both sets, one relation per set.
      const pairs = [...text.matchAll(/=IFCRELDEFINESBYPROPERTIES\(.*,\((.*)\),(.*)\);/g)].map(m => `${m[1]} ${m[2]}`);
      expect(pairs.sort()).toEqual(['#20 #32', '#20 #36', '#61 #73', '#61 #77']);
      for (const wall of [20, 61]) {
        expect(extractPropertiesOnDemand(saved, wall).map(set => set.name).sort()).toEqual(['Pset_A', 'Pset_B']);
      }
      for (const line of ['#5', '#46']) expect(text).toContain(`=IFCPRESENTATIONLAYERASSIGNMENT('Shared',$,(${line}),$);`);
      expect(text).not.toContain("'OnlyHiddenStyle'");
      expect(stats.warnings.filter(w => w.includes('was withheld')).map(w => w.split(' was withheld')[0]).sort()).toEqual([
        'A: Entity #15 (IfcStyledItem)', 'A: Entity #25 (IfcPresentationLayerAssignment)',
        'B: Entity #15 (IfcStyledItem)', 'B: Entity #25 (IfcPresentationLayerAssignment)',
      ]);
    }
  });

  it('keeps both attachments during a multi-set edit alongside a withheld style (#15532)', async () => {
    const data = [
      "#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAA1',#5,'Wall 1',$,$,$,$,$,$);", "#2=IFCWALL('1AAAAAAAAAAAAAAAAAAAA2',#5,'Wall 2',$,$,$,$,$,$);",
      '#5=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);', "#10=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);",
      "#11=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('kept'),$);", "#12=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDDD12',#5,'Pset_A',$,(#10,#11));",
      "#20=IFCPROPERTYSINGLEVALUE('Drop',$,IFCLABEL('d'),$);", "#22=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDDD22',#5,'Pset_B',$,(#20));",
      '#50=IFCCARTESIANPOINT((0.,0.,0.));', '#51=IFCSTYLEDITEM(#50,(#53),$);',
      "#52=IFCPRESENTATIONLAYERASSIGNMENT('Style',$,(#51),$);",
      "#53=IFCSURFACESTYLE('S',.BOTH.,(#54));", '#54=IFCSURFACESTYLESHADING(#55,$);', '#55=IFCCOLOURRGB($,1.,0.,0.);',
      "#40=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',#5,'defs',$,(#1,#2),IFCPROPERTYSETDEFINITIONSET((#12,#22)));",
    ];
    for (const schema of ['IFC4', 'IFC2X3'] as const) {
      const { store, view } = await openModel('IFC4', data);
      view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
      view.deleteEntity(50);
      const { content, stats } = new StepExporter(store, view).export({ schema });
      const text = new TextDecoder().decode(content);
      expect(danglingRefs(text)).toEqual([]);
      expect(text).not.toContain('#52=');
      expect(stats.warnings.some(w => w.includes('Entity #52 (IfcPresentationLayerAssignment) was withheld'))).toBe(true);
      const saved = await new IfcParser().parseColumnar(content.slice().buffer, { disableWorkerScan: true });
      for (const id of [1, 2]) {
        const sets = extractPropertiesOnDemand(saved, id);
        expect(sets.map(set => set.name).sort()).toEqual(['Pset_A', 'Pset_B']);
        expect(sets.find(set => set.name === 'Pset_A')?.properties.find(p => p.name === 'Fire')?.value).toBe(id === 1 ? 'EI90' : 'EI60');
        expect(sets.find(set => set.name === 'Pset_B')?.properties[0]?.value).toBe('d');
      }
    }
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
      // The direct filter withholds #30. Its user #31 can clear the optional Item and keep the cycle.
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
    expect(text).toContain('#31=IFCSTYLEDITEM($,(#32),$);');
    expect(text).toContain("#32=IFCPRESENTATIONLAYERASSIGNMENT('Loop',$,(#31),$);");
    for (const id of [31, 32]) expect(stats.warnings.filter(w => w.includes(`#${id} (`))).toHaveLength(0);
    for (const id of [30, 40, 41]) {
      expect(text).not.toContain(`#${id}=`);
      expect(stats.warnings.filter(w => w.includes(`#${id} (`))).toHaveLength(1);
    }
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

  it('handles a deep reverse-ordered chain inside a large model', async () => {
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
      // Same required-operand cycle as the Rust writer (#15560). Losing #12 invalidates both.
      '#30=IFCBOOLEANRESULT(.UNION.,#31,#12);',
      '#31=IFCBOOLEANRESULT(.UNION.,#30,#11);',
    ];
    const { store, view } = await openModel('IFC2X3', data);
    view.deleteEntity(10);
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC2X3', timeStamp: '2026-01-01T00:00:00' });
    const text = new TextDecoder().decode(content);

    expect(danglingRefs(text)).toEqual([]);
    expect(text).toContain('#21=IFCGEOMETRICSET((#11));');
    for (const id of [30, 31]) {
      expect(text).not.toContain(`#${id}=`);
      expect(stats.warnings.filter(w => w.includes(`Entity #${id} (IfcBooleanResult) was withheld`))).toHaveLength(1);
    }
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

// Exercise every combination of item, surviving sibling and style deletion (#15065).
it('keeps only defined references and reports each collateral omission after mixed deletions', async () => {
  for (let trial = 0; trial < 16; trial++) {
    const { store, view } = await openModel('IFC4', BASE_DATA);
    const style = view.createEntity('IfcStyledItem', ['#10', ['#13'], null]).expressId;
    const layer = view.createEntity('IfcPresentationLayerAssignment', ['Mixed', null, [`#${style}`, '#12', '#11'], null]).expressId;
    const deleted = [10, 11, 13].filter((_, i) => trial & (2 << i));
    for (const id of deleted) view.deleteEntity(id);
    const { content, stats } = new StepExporter(store, view).export({ schema: trial % 2 ? 'IFC2X3' : 'IFC4' });
    const text = new TextDecoder().decode(content);
    expect(danglingRefs(text), String(deleted)).toEqual([]);
    const lost = new Set(deleted);
    if (lost.has(10) || lost.has(13)) { lost.add(12); lost.add(style); }
    if (lost.has(12) && lost.has(11)) { lost.add(16); lost.add(layer); }
    for (const id of [10, 11, 12, 13, 14, 15, 16, style, layer]) {
      expect(text.includes(`#${id}=`), String(deleted)).toBe(!lost.has(id));
      if (lost.has(id) && !deleted.includes(id)) {
        expect(stats.warnings.filter(w => w.includes(`#${id} (`)), String(deleted)).toHaveLength(1);
      }
    }
  }
});

it.each(['IFC4', 'IFC2X3'] as const)('settles an edited source layer pointing to a new style before saving %s', async schema => {
  const { store, view } = await openModel('IFC4', BASE_DATA);
  const style = view.createEntity('IfcStyledItem', ['#10', ['#13'], null]).expressId;
  view.setPositionalAttribute(16, 2, [`#${style}`]);
  view.deleteEntity(10);
  const { content, stats } = new StepExporter(store, view).export({ schema });
  const text = new TextDecoder().decode(content);
  expect(danglingRefs(text)).toEqual([]);
  expect(text).not.toContain('#16=');
  expect(stats.warnings.join('\n')).toContain('Entity #16 (IfcPresentationLayerAssignment) was withheld');
  expect(stats.newEntityCount).toBe(0);
  expect(stats.modifiedEntityCount).toBe(0);
});
