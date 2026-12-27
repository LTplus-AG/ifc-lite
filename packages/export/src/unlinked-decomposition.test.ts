// SPDX-License-Identifier: MPL-2.0
import { expect, it } from 'vitest';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

// #15350. The group deliberately contains a bad reference to the relationship
// alongside a real member. Saving must not leave a reference to the omitted id.
const file = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'P',$,$,$,$,$,$);
#2=IFCBUILDINGSTOREY('0Storey000000000000002',$,'S',$,$,$,$,$,.ELEMENT.,0.);
#3=IFCWALL('0Wall00000000000000003',$,'A',$,$,$,$,$,$);
#4=IFCRELAGGREGATES('0Relation0000000000004',$,$,$,#2,(#3));
#5=IFCGROUP('0Group0000000000000005',$,'G',$,$);
#6=IFCRELASSIGNSTOGROUP('0Relation0000000000006',$,$,$,(#4,#3),$,#5);
ENDSEC;
END-ISO-10303-21;`;

const parse = (bytes: Uint8Array) => new IfcParser().parseColumnar(
  Uint8Array.from(bytes).buffer, { disableWorkerScan: true },
);

it('omits an explicit last unlink even without edit history and narrows incoming lists (#15350)', async () => {
  const store = await parse(new TextEncoder().encode(file));
  const view = new MutablePropertyView(store.properties, 'owner');
  view.setAttributeSource(store);
  const save = () => parse(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);

  view.setPositionalAttribute(4, 5, [], true);
  const saved = await save();
  expect(saved.getEntity(4)).toBeFalsy();
  expect(saved.getEntity(6)?.attributes[4]).toEqual([3]);
  expect(saved.getEntity(3)).toBeTruthy();

  view.removePositionalMutation(4, 5);
  view.setAttribute(4, 'RelatedObjects', '()');
  expect((await save()).getEntity(4)?.attributes[5]).toEqual([3]);

  // The same refusal after an explicit unlink must preserve that unlink.
  view.setPositionalAttribute(4, 5, [], true);
  view.setAttribute(4, 'RelatedObjects', '()');
  const unlinked = await save();
  expect(unlinked.getEntity(4)).toBeFalsy();
  expect(unlinked.getEntity(6)?.attributes[4]).toEqual([3]);
  view.setAttribute(4, 'RelatedObjects', '(#3)');
  const restored = await save();
  expect(restored.getEntity(4)?.attributes[5]).toEqual([3]);
  expect(restored.getEntity(6)?.attributes[4]).toEqual([4, 3]);
});

it('withholds a created nesting only while its child list is explicitly empty (#15350)', async () => {
  const store = await parse(new TextEncoder().encode(file));
  const view = new MutablePropertyView(store.properties, 'owner');
  const editor = new StoreEditor(store, view);
  const id = editor.addEntity('IfcRelNests', ['0Relation0000000000007', null, null, null, '#2', ['#3']]).expressId;
  const save = () => parse(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  view.setAttribute(id, 'RelatedObjects', '()');
  expect((await save()).getEntity(id)?.attributes[5]).toEqual([3]);
  view.setPositionalAttribute(id, 5, [], true);
  expect((await save()).getEntity(id)).toBeFalsy();
  view.setAttribute(id, 'RelatedObjects', '()');
  expect((await save()).getEntity(id)).toBeFalsy();
  view.setPositionalAttribute(id, 5, ['#3']);
  expect((await save()).getEntity(id)?.attributes[5]).toEqual([3]);
});
