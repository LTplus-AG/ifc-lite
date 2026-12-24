/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Undo and Redo of a property edit save the value, type and unit of that state (#14668). */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PropertyValueType as Type } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, replayPropertyMutation, type Mutation } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { useViewerStore } from '@/store/index.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

const WALL = 101;
const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('undo.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,#5);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#5=IFCUNITASSIGNMENT((#2));
#6=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);
#${WALL}=IFCWALL('0Wall00000000000000101',$,'Wall',$,$,$,$,'T1',$);
#110=IFCPROPERTYSINGLEVALUE('Count',$,IFCINTEGER(5),$);
#111=IFCPROPERTYSINGLEVALUE('Gap',$,IFCLENGTHMEASURE(20.),#3);
#112=IFCPROPERTYSINGLEVALUE('Load',$,IFCMASSMEASURE(7.),#4);
#113=IFCPROPERTYSINGLEVALUE('Known',$,IFCLOGICAL(.U.),$);
#114=IFCPROPERTYBOUNDEDVALUE('Range',$,IFCREAL(9.),IFCREAL(1.),$,$);
#115=IFCPROPERTYLISTVALUE('List',$,(IFCLABEL('a'),IFCLABEL('b')),$);
#116=IFCPROPERTYENUMERATEDVALUE('State',$,(IFCLABEL('NEW')),#117);
#117=IFCPROPERTYENUMERATION('States',(IFCLABEL('NEW'),IFCLABEL('OLD')),$);
#120=IFCPROPERTYSET('0Pset00000000000000120',$,'Pset_A',$,(#110,#111,#112,#113,#114,#115,#116));
#121=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000121',$,$,$,(#${WALL}),#120);
ENDSEC;
END-ISO-10303-21;
`;

type Actions = ReturnType<typeof useViewerStore.getState>;
type Edit = (state: Actions, view: MutablePropertyView) => void;
/** The property panel saves through the store; it passes no unit, so an edit with one goes through the view. */
const inPanel = (name: string, value: string | number | boolean | null, type: Type, set = 'Pset_A'): Edit =>
  state => { assert.ok(state.setProperty('m', WALL, set, name, value, type)); };
const inCode = (name: string, value: number, unit?: string, set = 'Pset_A', dataType?: string): Edit =>
  (state, view) => { state.recordMutationBatch('m', [view.setProperty(WALL, set, name, value, Type.Real, unit, false, dataType)]); };
const remove = (name: string, set = 'Pset_A'): Edit => state => { assert.ok(state.deleteProperty('m', WALL, set, name)); };
const rename = (from: string, to: string): Edit => (_state, view) => { view.renameProperty([WALL], { psetName: 'Pset_A', propName: from }, { psetName: 'Pset_A', propName: to }); };

const initial = useViewerStore.getState();
afterEach(() => useViewerStore.setState(initial));

async function session() {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }), mutationViews: new Map([['m', view]]),
    undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(), editEnabled: true, collabRoomId: null,
  });
  const state = useViewerStore.getState;
  const file = (of = view) => {
    const { content } = new StepExporter(store, of).export({ schema: 'IFC4', applyMutations: true });
    return typeof content === 'string' ? content : new TextDecoder().decode(content);
  };
  /** What a reader finds in the saved file, without record numbers and the order in a rewritten set. */
  const reopened = async () => {
    const again = await new IfcParser().parseColumnar(new TextEncoder().encode(file()).buffer as ArrayBuffer);
    return extractPropertiesOnDemand(again, WALL).map(set => [set.name, ...set.properties
      .map(p => JSON.stringify([p.name, p.value, p.type, p.unit, p.unitSiScale, p.dataType, p.structure, p.values])).sort()]).sort();
  };
  /** The saved property records without their numbers, in a fixed order: a rewritten set lists them anew. */
  const saved = (of = view) => {
    return file(of).split('\n')
      .flatMap(line => /^#\d+=\s*(IFCPROPERTY(?:SINGLE|BOUNDED|LIST|ENUMERATED)VALUE.*)$/.exec(line)?.[1] ?? []).sort();
  };
  /** The same file with the exported journal, or the view's own records, replayed on it. */
  const replays = () => [(fresh: MutablePropertyView) => fresh.importMutations(view.exportMutations()), (fresh: MutablePropertyView) => fresh.applyMutations(view.getMutations())].map(replay => {
    const fresh = new MutablePropertyView(null, 'm');
    fresh.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
    replay(fresh);
    return fresh;
  });
  return { view, state, saved, reopened, replays, edit: (change: Edit) => change(state(), view) };
}

/** What is there before, the edit, and the record it saves (null for a deletion). */
const CASES: Record<string, { before?: Edit[]; edit: Edit; writes: string | null }> = {
  'a whole number changed to text': { edit: inPanel('Count', 'many', Type.Label), writes: "IFCPROPERTYSINGLEVALUE('Count',$,IFCLABEL('many'),$);" },
  'a whole number changed to a real one': { edit: inPanel('Count', 7.5, Type.Real), writes: "IFCPROPERTYSINGLEVALUE('Count',$,IFCREAL(7.5),$);" },
  'a whole number changed to true': { edit: inPanel('Count', true, Type.Boolean), writes: "IFCPROPERTYSINGLEVALUE('Count',$,IFCBOOLEAN(.T.),$);" },
  'an unknown value changed to text': { edit: inPanel('Known', 'x', Type.Label), writes: "IFCPROPERTYSINGLEVALUE('Known',$,IFCLABEL('x'),$);" },
  'a length with another unit': { edit: inCode('Gap', 1, 'METRE'), writes: "IFCPROPERTYSINGLEVALUE('Gap',$,IFCLENGTHMEASURE(1.),#2);" },
  'a deleted property with a unit': { edit: remove('Load'), writes: null },
  'a deleted property that was edited before': { before: [inPanel('Load', 8, Type.Real)], edit: remove('Load'), writes: null },
  'a range changed to text': { edit: inPanel('Range', 'x', Type.Label), writes: "IFCPROPERTYSINGLEVALUE('Range',$,IFCLABEL('x'),$);" },
  'a list changed to text': { edit: inPanel('List', 'x', Type.Label), writes: "IFCPROPERTYSINGLEVALUE('List',$,IFCLABEL('x'),$);" },
  'an enumerated value changed to a number': { edit: inPanel('State', 5, Type.Integer), writes: "IFCPROPERTYSINGLEVALUE('State',$,IFCINTEGER(5),$);" },
  'a second edit without the unit of the first': { before: [inCode('Gap', 1, 'METRE')], edit: inPanel('Gap', 30, Type.Real), writes: "IFCPROPERTYSINGLEVALUE('Gap',$,IFCLENGTHMEASURE(30.),#3);" },
  'a property added with a unit': { edit: inCode('L', 1, 'METRE', 'Pset_New', 'IFCLENGTHMEASURE'), writes: "IFCPROPERTYSINGLEVALUE('L',$,IFCLENGTHMEASURE(1.),#2);" },
  'an added property changed in type and unit': {
    before: [inCode('L', 20, 'METRE', 'Pset_New', 'IFCLENGTHMEASURE')], edit: inPanel('L', 'long', Type.Label, 'Pset_New'),
    writes: "IFCPROPERTYSINGLEVALUE('L',$,IFCLABEL('long'),$);",
  },
  'a renamed range changed to text': { before: [rename('Range', 'Span')], edit: inPanel('Span', 'x', Type.Label), writes: "IFCPROPERTYSINGLEVALUE('Span',$,IFCLABEL('x'),$);" },
  'a renamed list changed to a number': { before: [rename('List', 'Items')], edit: inPanel('Items', 5, Type.Integer), writes: "IFCPROPERTYSINGLEVALUE('Items',$,IFCINTEGER(5),$);" },
  'a renamed range, deleted': { before: [rename('Range', 'Span')], edit: remove('Span'), writes: null },
  'a renamed property with another unit': {
    before: [rename('Load', 'Mass')], edit: inCode('Mass', 8, 'GRAM'), writes: "IFCPROPERTYSINGLEVALUE('Mass',$,IFCMASSMEASURE(8.),#6);",
  },
};

describe('Undo and Redo of a property edit in the saved file (#14668)', () => {
  for (const [name, { before = [], edit, writes }] of Object.entries(CASES)) {
    it(`${name}`, async () => {
      const { view, state, saved, edit: apply } = await session();
      before.forEach(apply);
      const old = saved(), sets = structuredClone(view.getForEntity(WALL));
      apply(edit);
      const changed = saved();
      assert.notDeepEqual(changed, old);
      if (writes === null) assert.equal(changed.length, old.length - 1);
      else assert.ok(changed.includes(writes), changed.join('\n'));
      for (let round = 0; round < 2; round++) {
        state().undo('m');
        assert.deepEqual(saved(), old, 'after Undo');
        assert.deepEqual(byName(view), byName(view, sets), 'shown after Undo');
        state().redo('m');
        assert.deepEqual(saved(), changed, 'after Redo');
      }
    });
  }

  for (const target of ['Pset_A', 'Pset_New']) for (const edited of [false, true]) for (const order of ['removal first', 'write first']) {
    for (const name of ['Count', 'Gap', 'Load', 'Range', 'List', 'State']) {
      it(`${name} renamed into ${target}, ${edited ? 'edited before' : 'as in the file'}, undone ${order}, saved and read again (#14640)`, async () => {
        const { view, saved, reopened } = await session();
        if (edited) view.setProperty(WALL, 'Pset_A', name, 7, Type.Real, 'METRE');
        const old = saved(), sets = await reopened();
        assert.ok(sets.flat().some(property => property.startsWith(`["${name}"`)), 'the file has it');
        view.renameProperty([WALL], { psetName: 'Pset_A', propName: name }, { psetName: target, propName: 'Moved' });
        const pair = view.getMutations().slice(-2), changed = saved(), renamed = await reopened();
        assert.notDeepEqual(renamed, sets);
        for (let round = 0; round < 2; round++) {
          for (const row of order === 'removal first' ? [...pair].reverse() : pair) replayPropertyMutation(view, row, 'undo', true);
          assert.deepEqual(saved(), old, 'after Undo');
          assert.deepEqual(await reopened(), sets, 'read again after Undo');
          if (!edited) assert.equal(view.hasPendingChanges(), false);
          for (const row of pair) replayPropertyMutation(view, row, 'redo', true);
          assert.deepEqual(saved(), changed, 'after Redo');
          assert.deepEqual(await reopened(), renamed, 'read again after Redo');
        }
      });
    }
  }

  it('undoes the first of two edits and redoes both, in the session, the saved file and a replay (#14640)', async () => {
    const { view, saved, replays } = await session();
    const first = view.setProperty(WALL, 'Pset_A', 'Count', 6, Type.Integer), second = view.setProperty(WALL, 'Pset_A', 'Count', 7, Type.Integer);
    const check = (value: number, when: string) => {
      assert.equal(view.getPropertyValue(WALL, 'Pset_A', 'Count'), value, when);
      assert.ok(saved().includes(`IFCPROPERTYSINGLEVALUE('Count',$,IFCINTEGER(${value}),$);`), `saved: ${when}`);
      for (const fresh of replays()) {
        assert.equal(fresh.getPropertyValue(WALL, 'Pset_A', 'Count'), value, `replay: ${when}`);
        assert.deepEqual(saved(fresh), saved(), `replay, saved: ${when}`);
      }
    };
    check(7, 'both edits');
    for (let round = 0; round < 2; round++) {
      replayPropertyMutation(view, first, 'undo', true); check(5, 'the first one undone, and the second one with it');
      replayPropertyMutation(view, first, 'redo', true); check(6, 'the first one redone');
      replayPropertyMutation(view, second, 'redo', true); check(7, 'the second one redone');
    }
  });

  it('undoes a history of an earlier version, which names no type or unit', async () => {
    const { state, saved, edit } = await session(), old = saved();
    edit(inPanel('Count', 6, Type.Integer));
    edit(inPanel('Load', 8, Type.Real));
    const history = state().undoStacks.get('m')!.map(({ oldValueType: _type, oldUnit: _unit, oldFromFile: _file, ...row }): Mutation => row);
    useViewerStore.setState({ undoStacks: new Map([['m', history]]) });
    state().undo('m');
    state().undo('m');
    assert.deepEqual(saved(), old);
    assert.equal(state().undoStacks.get('m')!.length, 0);
  });
});

function byName(view: MutablePropertyView, sets = view.getForEntity(WALL)) {
  return sets.map(set => [set.name, ...set.properties.map(p => JSON.stringify([p.name, p.value, p.type, p.unit])).sort()]);
}
