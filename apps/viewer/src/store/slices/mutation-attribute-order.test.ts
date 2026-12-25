/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { Ifc5Exporter, MergedExporter, StepExporter } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { mergeAttributeMutations } from '@/components/viewer/properties/overlayAttributes';
import { createElementFieldReader } from '@/lib/charts/element-field-reader';
import { applyRemoteAttribute } from '@/lib/collab/mutation-bridge';
import { effectiveListStringAttribute } from '@/lib/lists/effective-provider-entities';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { configureMutationView } from '@/utils/configureMutationView';

const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('attribute-order.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);
#50=IFCWALL('0Wall00000000000000050',$,'Wall','As drawn',$,$,$,$,$);
#60=IFCMAPCONVERSION(#61,#62,10.,20.,30.,1.,0.,1.5);
#61=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#63,$);
#62=IFCPROJECTEDCRS('EPSG:32632',$,$,$,$,$,$);
#63=IFCAXIS2PLACEMENT3D(#64,$,$);
#64=IFCCARTESIANPOINT((0.,0.,0.));
ENDSEC;
END-ISO-10303-21;
`;
const saved = (store: IfcDataStore, view: MutablePropertyView) =>
  new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
const line = (text: string, id: number) => text.split('\n').find((row) => row.startsWith(`#${id}=`))!;
const slot = (text: string, id: number, index: number) => line(text, id).slice(line(text, id).indexOf('(') + 1, -2).split(',')[index];
const parse = () => new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer, { disableWorkerScan: true });
const initial = useViewerStore.getState();
afterEach(() => useViewerStore.setState(initial));

for (const { id, name, index, byName, bySlot, original, named, positional } of [
  { id: 50, name: 'Description', index: 3, byName: 'Newer', bySlot: 'Peer', original: "'As drawn'", named: "'Newer'", positional: "'Peer'" },
  { id: 50, name: 'Description', index: 3, byName: 'Re-entered', bySlot: null, original: "'As drawn'", named: "'Re-entered'", positional: '$' },
  { id: 50, name: 'Description', index: 3, byName: '$', bySlot: 'Re-entered', original: "'As drawn'", named: '$', positional: "'Re-entered'" },
  { id: 60, name: 'Scale', index: 7, byName: '2.25', bySlot: 3.5, original: '1.5', named: '2.25', positional: '3.5' },
]) {
  for (const namedLast of [true, false]) {
    it(`last attribute edit wins through replay and STEP, ${name} ${String(byName)}/${String(bySlot)} named ${namedLast ? 'last' : 'first'} (#15337)`, async () => {
      const store = await parse(), view = new MutablePropertyView(null, 'm');
      configureMutationView(view, store);
      useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }), mutationViews: new Map([['m', view]]),
        undoStacks: new Map(), redoStacks: new Map(), mutationVersion: 0, mutationBatchTags: new Map(), storeEditors: new Map(), editEnabled: true });
      const state = useViewerStore.getState;
      const writeName = () => state().setAttribute('m', id, name, byName);
      const writeSlot = () => state().setPositionalAttribute('m', id, index, bySlot);
      const check = (expected: string, at: string) => {
        assert.equal(slot(saved(store, view), id, index), expected, at);
        const replayed = new MutablePropertyView(null, 'm');
        configureMutationView(replayed, store);
        replayed.importMutations(view.exportMutations());
        assert.equal(slot(saved(store, replayed), id, index), expected, `journal after ${at}`);
      };
      const first = namedLast ? positional : named, second = namedLast ? named : positional;
      assert.ok((namedLast ? writeSlot : writeName)());
      check(first, 'first edit');
      assert.ok((namedLast ? writeName : writeSlot)());
      check(second, 'second edit');
      state().undo('m'); check(first, 'undo');
      state().undo('m'); check(original, 'undo both');
      state().redo('m'); check(first, 'redo');
      state().redo('m'); check(second, 'redo both');
    });
  }
}

it('the newest room attribute is shown and saved by STEP, merged STEP and IFCX (#15337)', async () => {
  const store = await parse(), view = new MutablePropertyView(null, 'm');
  const checkReaders = (text: string) => {
    const attributes = mergeAttributeMutations([{ name: 'Description', value: 'As drawn' }], view, 50, 'IfcWall');
    assert.equal(attributes.find(({ name }) => name === 'Description')?.value, text);
    assert.equal(effectiveListStringAttribute(store, view, 50, 'Description', () => 'As drawn'), text);
    assert.equal(createElementFieldReader(store, view).read(50, { kind: 'attribute', attributeName: 'Description', valueKind: 'category' }), text);
    assert.equal(slot(saved(store, view), 50, 3), `'${text}'`);
  };
  assert.equal(applyRemoteAttribute(view, store, 50, 'bsi::ifc::prop::Description', 'Peer text'), null);
  view.setAttribute(50, 'Description', 'My newer text', 'Peer text');
  checkReaders('My newer text');
  const merged = await new MergedExporter([{ id: 'm', name: 'Room', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' });
  assert.match(new TextDecoder().decode(merged.content), /IFCWALL\([^\n]*'My newer text'/);
  const ifcx = new Ifc5Exporter(store, undefined, view).export({ includeGeometry: false, applyMutations: true });
  assert.match(ifcx.content, /My newer text/);
  assert.equal(applyRemoteAttribute(view, store, 50, 'Description', 'Peer newest'), null);
  checkReaders('Peer newest');
});
