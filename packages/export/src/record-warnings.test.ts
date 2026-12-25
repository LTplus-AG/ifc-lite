/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which records a line of `stats.warnings` is about (#14968). */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter, type StepExportOptions } from './step-exporter.js';

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('a.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',#5,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);
#10=IFCDOOR('0000000000000000000010',#5,'Door #11',$,$,$,$,$,2.,1.,$,$,$);
#11=IFCDOOR('0000000000000000000011',#5,'Other',$,$,$,$,$,2.,1.,$,$,$);
#12=IFCDOORTYPE('0000000000000000000012',#5,'Type',$,$,(#60),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#13=IFCRELDEFINESBYTYPE('0000000000000000000013',#5,$,$,(#10,#11),#12);
#20=IFCMATERIAL('Oak',$,$);
#21=IFCRELASSOCIATESMATERIAL('0000000000000000000021',#5,$,$,(#10,#11),#20);
#30=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCCARTESIANPOINT((1.,0.,0.));
#40=IFCSTYLEDITEM(#31,(#41),$);
#31=IFCDIRECTION((0.,0.,1.));
#41=IFCSURFACESTYLE('Paint',.BOTH.,(#42));
#42=IFCSURFACESTYLESHADING(#43,$);
#43=IFCCOLOURRGB($,1.,0.,0.);
#50=IFCWALLTYPE('0000000000000000000050',#5,'Cut short');
#60=IFCELEMENTQUANTITY('0000000000000000000060',#5,'Qto_Type',$,$,(#61));
#61=IFCQUANTITYLENGTH('Depth',$,$,1.,$);
ENDSEC;
END-ISO-10303-21;
`;

/** The warnings with the records each is about, after `edit`. */
async function warningsOf(edit: (view: MutablePropertyView, editor: StoreEditor) => void, options: Partial<StepExportOptions> = {}) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(SOURCE).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties ?? null, 'model');
  edit(view, new StoreEditor(store, view));
  const { stats } = new StepExporter(store, view).export({ schema: 'IFC4', ...options });
  for (const { message } of stats.recordWarnings ?? []) expect(stats.warnings).toContain(message);
  return stats.warnings.map((message) => ({
    message, ids: [...new Set(stats.recordWarnings?.filter((entry) => entry.message === message).map(({ recordId }) => recordId))],
  }));
}
/** The ids of the one warning that has `text`. */
function idsOf(warnings: Awaited<ReturnType<typeof warningsOf>>, text: string): number[] {
  const hits = warnings.filter(({ message }) => message.includes(text));
  expect(hits.map(({ message }) => message)).toHaveLength(1);
  return hits[0].ids;
}

describe('records behind the warnings of a STEP export (#14968)', () => {
  it('names the edited record for an attribute that was not written', async () => {
    let created = 0;
    const warnings = await warningsOf((view, editor) => {
      view.setAttribute(10, 'OverallHeight', 'tall');
      created = editor.addEntity('IfcDoor', ['0000000000000000000099', null, 'New']).expressId;
      view.setAttribute(created, 'OverallWidth', 'wide');
    });
    expect(idsOf(warnings, 'attribute OverallHeight')).toEqual([10]);
    expect(idsOf(warnings, 'attribute OverallWidth')).toEqual([created]);
  });

  it('names what a withheld relation connected, without the owner history', async () => {
    const warnings = await warningsOf((view, editor) => {
      view.deleteEntity(20);
      editor.addEntity('IfcRelAssociatesMaterial', ['0000000000000000000098', '#5', null, null, ['#11'], '#20']);
    });
    expect(idsOf(warnings, 'Relationship #21 ')).toEqual([10, 11]);
    expect(warnings.filter(({ message }) => message.startsWith('Relationship #')).map(({ ids }) => ids)).toEqual([[10, 11], [11]]);
  });

  it('names the element that lost its type, not the relation that stays', async () => {
    const warnings = await warningsOf((view) => {
      view.importMutations(JSON.stringify({ mutations: [{ type: 'UPDATE_ENTITY_TYPE', entityId: 10, entityType: 'IfcWall' }] }));
    });
    expect(idsOf(warnings, 'lost its type assignment')).toEqual([10]);
  });

  it('names a record the source holds twice', async () => {
    expect(idsOf(await warningsOf(() => {}), 'appears more than once')).toEqual([30]);
  });

  it('names the style a withheld styled item pointed at', async () => {
    const warnings = await warningsOf((view, editor) => {
      view.deleteEntity(31);
      editor.addEntity('IfcStyledItem', ['#31', ['#41'], null]);
    });
    const withheld = warnings.filter(({ message }) => /^Entity #\d+ \(IfcStyledItem\) was withheld/i.test(message));
    expect(withheld.map(({ ids }) => ids)).toEqual([[41], [41]]);
  });

  it('names the type whose property sets could not be changed', async () => {
    const warnings = await warningsOf((view) => view.setProperty(50, 'Pset_New', 'Mark', 'A'));
    expect(idsOf(warnings, 'so its property-set change was not applied')).toEqual([50]);
  });

  it('names the edited record for an attribute its class does not have', async () => {
    expect(idsOf(await warningsOf((view) => view.setAttribute(10, 'NoSuchName', 'x')), 'attribute NoSuchName')).toEqual([10]);
  });

  it('names the type as well for a quantity set the export writes as a copy', async () => {
    const warnings = await warningsOf((view) => {
      view.setAttribute(60, 'NoSuchName', 'x');
      view.setQuantity(12, 'Qto_Type', 'Depth', 2, QuantityType.Length);
    });
    const lines = warnings.filter(({ message }) => message.includes('attribute NoSuchName'));
    expect(lines.length).toBeGreaterThan(0);
    for (const { ids } of lines) expect([...ids].sort()).toEqual([12, 60]);
  });

  it('names the element for a quantity the target has no class for, and for the set and relation it empties', async () => {
    const warnings = await warningsOf((view) => {
      for (const id of [10, 11]) view.createQuantitySet(id, `Qto_${id}`, [{ name: 'Ratio', value: 0.5, quantityType: QuantityType.Number }]);
    });
    expect(idsOf(warnings, "'Ratio' in 'Qto_10'")).toEqual([10]);
    expect(idsOf(warnings, "'Ratio' in 'Qto_11'")).toEqual([11]);
    for (const type of ['IFCELEMENTQUANTITY', 'IFCRELDEFINESBYPROPERTIES']) {
      const lines = warnings.filter(({ message }) => message.includes(`(${type}) was omitted`));
      expect(lines.map(({ ids }) => ids)).toEqual([[10], [11]]);
    }
  });

  it('names every owner when one omitted IfcQuantityNumber is shared across sets directly or via a complex quantity', async () => {
    const sharedSource = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('a.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCDOOR('0000000000000000000010',$,'DoorA',$,$,$,$,$,$,$,$,$,$);
#11=IFCDOOR('0000000000000000000011',$,'DoorB',$,$,$,$,$,$,$,$,$,$);
#70=IFCQUANTITYNUMBER('SharedDirect',$,$,1.5,$);
#71=IFCQUANTITYNUMBER('SharedNested',$,$,2.5,$);
#72=IFCPHYSICALCOMPLEXQUANTITY('ComplexA',$,(#71),'Part',$,$);
#73=IFCPHYSICALCOMPLEXQUANTITY('ComplexB',$,(#71),'Part',$,$);
#74=IFCELEMENTQUANTITY('0000000000000000000074',$,'Qto_DoorA',$,$,(#70,#72));
#75=IFCELEMENTQUANTITY('0000000000000000000075',$,'Qto_DoorB',$,$,(#70,#73));
#76=IFCRELDEFINESBYPROPERTIES('0000000000000000000076',$,$,$,(#10),#74);
#77=IFCRELDEFINESBYPROPERTIES('0000000000000000000077',$,$,$,(#11),#75);
ENDSEC;
END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(sharedSource).buffer, { disableWorkerScan: true });
    const entries = new StepExporter(store).export({ schema: 'IFC4' }).stats.recordWarnings ?? [];
    const ownersOf = (needle: string) => entries.filter(({ message }) => message.includes(needle)).map(({ recordId }) => recordId);
    expect(ownersOf("'SharedDirect'")).toEqual([10, 11]);
    expect(ownersOf("'SharedNested'")).toEqual([10, 11]);
  });

  it('keeps reachable owners iteratively through a deep complex-quantity chain and a complex cycle', async () => {
    const depth = 5000;
    const base = 100;
    const chainLines: string[] = [
      `#${base}=IFCQUANTITYNUMBER('DeepLeaf',$,$,3.5,$);`,
    ];
    for (let i = 1; i <= depth; i++) {
      chainLines.push(`#${base + i}=IFCPHYSICALCOMPLEXQUANTITY('Layer${i}',$,(#${base + i - 1}),'Part',$,$);`);
    }
    const topChain = base + depth;
    const cycA = topChain + 1;
    const cycB = topChain + 2;
    const cycLeaf = topChain + 3;
    const qsetDeep = topChain + 4;
    const qsetCycle = topChain + 5;
    const relDeep = topChain + 6;
    const relCycle = topChain + 7;
    const deepAndCycleSource = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('a.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCDOOR('0000000000000000000010',$,'DoorDeep',$,$,$,$,$,$,$,$,$,$);
#11=IFCDOOR('0000000000000000000011',$,'DoorCycle',$,$,$,$,$,$,$,$,$,$);
${chainLines.join('\n')}
#${cycLeaf}=IFCQUANTITYNUMBER('CycleLeaf',$,$,4.5,$);
#${cycA}=IFCPHYSICALCOMPLEXQUANTITY('CycA',$,(#${cycB}),'Part',$,$);
#${cycB}=IFCPHYSICALCOMPLEXQUANTITY('CycB',$,(#${cycA},#${cycLeaf}),'Part',$,$);
#${qsetDeep}=IFCELEMENTQUANTITY('0000000000000000000074',$,'Qto_Deep',$,$,(#${topChain}));
#${qsetCycle}=IFCELEMENTQUANTITY('0000000000000000000075',$,'Qto_Cycle',$,$,(#${cycA}));
#${relDeep}=IFCRELDEFINESBYPROPERTIES('0000000000000000000076',$,$,$,(#10),#${qsetDeep});
#${relCycle}=IFCRELDEFINESBYPROPERTIES('0000000000000000000077',$,$,$,(#11),#${qsetCycle});
ENDSEC;
END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(deepAndCycleSource).buffer, { disableWorkerScan: true });
    const entries = new StepExporter(store).export({ schema: 'IFC4' }).stats.recordWarnings ?? [];
    const ownersOf = (needle: string) => entries.filter(({ message }) => message.includes(needle)).map(({ recordId }) => recordId);
    expect(ownersOf("'DeepLeaf'")).toEqual([10]);
    expect(ownersOf(`#${base + 1} (IFCPHYSICALCOMPLEXQUANTITY)`)).toEqual([10]);
    expect(ownersOf(`#${topChain} (IFCPHYSICALCOMPLEXQUANTITY)`)).toEqual([10]);
    expect(ownersOf("'CycleLeaf'")).toEqual([11]);
  });

  it('deduplicates and preserves owner order when many sets for one owner share a deep suffix with a second owner', async () => {
    const suffixDepth = 1000;
    const fanout = 500;
    const base = 100;
    const lines: string[] = [
      `#${base}=IFCQUANTITYNUMBER('SharedSuffixLeaf',$,$,6.5,$);`,
    ];
    for (let i = 1; i <= suffixDepth; i++) {
      lines.push(`#${base + i}=IFCPHYSICALCOMPLEXQUANTITY('Suffix${i}',$,(#${base + i - 1}),'Part',$,$);`);
    }
    const suffixTop = base + suffixDepth;
    let nextId = suffixTop + 1;
    for (let i = 0; i < fanout; i++) {
      const qsetId = nextId++;
      const guid = String(qsetId).padStart(22, '0');
      lines.push(`#${qsetId}=IFCELEMENTQUANTITY('${guid}',$,'Qto_Many_${i}',$,$,(#${suffixTop}));`);
      lines.push(`#${nextId++}=IFCRELDEFINESBYPROPERTIES('${String(nextId).padStart(22, '0')}',$,$,$,(#10),#${qsetId});`);
    }
    const doorBSet = nextId++;
    lines.push(`#${doorBSet}=IFCELEMENTQUANTITY('${String(doorBSet).padStart(22, '0')}',$,'Qto_Second',$,$,(#${suffixTop}));`);
    lines.push(`#${nextId++}=IFCRELDEFINESBYPROPERTIES('${String(nextId).padStart(22, '0')}',$,$,$,(#11),#${doorBSet});`);
    const sharedSuffixSource = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('a.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCDOOR('0000000000000000000010',$,'DoorA',$,$,$,$,$,$,$,$,$,$);
#11=IFCDOOR('0000000000000000000011',$,'DoorB',$,$,$,$,$,$,$,$,$,$);
${lines.join('\n')}
ENDSEC;
END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(sharedSuffixSource).buffer, { disableWorkerScan: true });
    const entries = new StepExporter(store).export({ schema: 'IFC4' }).stats.recordWarnings ?? [];
    const ownersOf = (needle: string) => entries.filter(({ message }) => message.includes(needle)).map(({ recordId }) => recordId);
    expect(ownersOf("'SharedSuffixLeaf'")).toEqual([10, 11]);
    expect(ownersOf(`#${base + 1} (IFCPHYSICALCOMPLEXQUANTITY)`)).toEqual([10, 11]);
    expect(ownersOf(`#${suffixTop} (IFCPHYSICALCOMPLEXQUANTITY)`)).toEqual([10, 11]);
    // First-holder wording still names the first containing set for DoorA.
    const leafMessage = entries.find(({ message }) => message.includes("'SharedSuffixLeaf'"))?.message ?? '';
    expect(leafMessage).toContain("'Qto_Many_0' of #10");
  });

  it('preserves per-warning first-reach owner order when an earlier set for another quantity belongs to the second owner', async () => {
    const orderSource = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('a.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCDOOR('0000000000000000000010',$,'Door10',$,$,$,$,$,$,$,$,$,$);
#11=IFCDOOR('0000000000000000000011',$,'Door11',$,$,$,$,$,$,$,$,$,$);
#20=IFCQUANTITYNUMBER('UnrelatedQ0',$,$,1.5,$);
#21=IFCQUANTITYNUMBER('SharedQ1',$,$,2.5,$);
#30=IFCELEMENTQUANTITY('0000000000000000000030',$,'Qto_S0',$,$,(#20));
#31=IFCELEMENTQUANTITY('0000000000000000000031',$,'Qto_S1',$,$,(#21));
#32=IFCELEMENTQUANTITY('0000000000000000000032',$,'Qto_S2',$,$,(#21));
#40=IFCRELDEFINESBYPROPERTIES('0000000000000000000040',$,$,$,(#11),#30);
#41=IFCRELDEFINESBYPROPERTIES('0000000000000000000041',$,$,$,(#10),#31);
#42=IFCRELDEFINESBYPROPERTIES('0000000000000000000042',$,$,$,(#11),#32);
ENDSEC;
END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(orderSource).buffer, { disableWorkerScan: true });
    const entries = new StepExporter(store).export({ schema: 'IFC4' }).stats.recordWarnings ?? [];
    const ownersOf = (needle: string) => entries.filter(({ message }) => message.includes(needle)).map(({ recordId }) => recordId);
    expect(ownersOf("'UnrelatedQ0'")).toEqual([11]);
    expect(ownersOf("'SharedQ1'")).toEqual([10, 11]);
    const q1Message = entries.find(({ message }) => message.includes("'SharedQ1'"))?.message ?? '';
    expect(q1Message).toContain("'Qto_S1' of #10");
  });

  it('names every element of a unit that was not written, also those the line only counts', async () => {
    const created: number[] = [];
    const warnings = await warningsOf((view, editor) => {
      for (const n of [1, 2, 3]) created.push(editor.addEntity('IfcDoor', [`000000000000000000009${n}`, null, 'New']).expressId);
      for (const id of [10, 11, ...created]) view.setProperty(id, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
      view.setProperty(10, 'Pset_New', 'B', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
      view.setQuantity(12, 'Qto_Type', 'Width', 2, QuantityType.Length, 'cubit');
    });
    expect(idsOf(warnings, 'The unit "furlong" could not be written for 6 values: ').sort((a, b) => a - b)).toEqual([10, 11, ...created]);
    expect(idsOf(warnings, 'The unit "cubit" could not be written for Qto_Type.Width of ')).toEqual([12]);
  });

  it('names no record for a warning about the whole file', async () => {
    const warnings = await warningsOf(() => {}, { georefMutations: {
      projectedCRS: { name: 'EPSG:2056', mapUnit: 'FURLONG' },
      mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 },
    } });
    expect(warnings.length).toBeGreaterThan(1);
    expect(warnings.filter(({ ids }) => ids.length > 0).map(({ ids }) => ids)).toEqual([[30]]);
  });
});
