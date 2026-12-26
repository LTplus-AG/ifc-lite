// SPDX-License-Identifier: MPL-2.0
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView, changeSetToOps, recordsInEffect, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from '@ifc-lite/export';
import { buildDeltaNodes } from '@/lib/layers/publish.js';
import { useViewerStore } from '@/store/index.js';

const guid = '0GUID00000000000000020';
const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('history.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#20=IFCSLAB('${guid}',$,'Slab',$,$,$,$,$,.FLOOR.);
ENDSEC;
END-ISO-10303-21;`;

for (const order of ['ATC', 'ACT', 'TAC', 'TCA', 'CAT', 'CTA', 'TF', 'AA', 'legacy TF']) {
  it(`undo and redo keep the session, file and layer aligned for ${order} (#15380)`, async t => {
    const initial = useViewerStore.getState();
    t.after(() => useViewerStore.setState(initial));
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
    let view = new MutablePropertyView(null, 'm');
    const choices: Array<string | undefined> = [undefined];
    for (const edit of order.replace('legacy ', '')) {
      const value = edit === 'A' ? (choices.length === 1 ? 'ROOF' : 'FLOOR')
        : edit === 'T' ? 'BASESLAB' : edit === 'F' ? 'FLOOR' : undefined;
      if (edit === 'A') view.setAttribute(20, 'PredefinedType', value!);
      else view.setEntityType(20, 'IfcSlab', value, 'IfcSlab');
      choices.push(value ?? choices.at(-1));
    }
    if (order.startsWith('legacy')) {
      const options = { sourceContentHash: 'b'.repeat(64) };
      const dto = JSON.parse(snapshotOverlay(view, options));
      for (const row of dto.journal) delete row.predefinedBefore;
      view = new MutablePropertyView(null, 'm');
      restoreOverlay(view, JSON.stringify(dto), options);
    }
    useViewerStore.setState({
      mutationViews: new Map([['m', view]]), undoStacks: new Map([['m', view.getMutations()]]),
      redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(), changeSets: new Map(),
      activeChangeSetId: null, collabRoomId: null, editEnabled: true,
    });
    const verify = (at: number) => {
      const expected = choices[at];
      const mutations = recordsInEffect(view.getMutations());
      const { ops } = changeSetToOps({ id: 'c', name: 'edits', createdAt: 0, applied: false, mutations }, { globalIdOf: () => guid });
      const node = buildDeltaNodes(ops, []).find(item => item.path === guid);
      assert.equal(node?.attributes?.['bsi::ifc::prop::PredefinedType'], expected, 'published layer');
      assert.equal(view.getAttributeMutationsForEntity(20).find(row => row.name === 'PredefinedType')?.value, expected, 'session');
      const saved = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
      assert.ok(new TextDecoder().decode(saved.content).includes(`#20=IFCSLAB('${guid}',$,'Slab',$,$,$,$,$,.${expected ?? 'FLOOR'}.);`));
      if (at === 0) assert.equal(view.getEntityTypeMutation(20), null);
    };
    verify(choices.length - 1);
    for (let i = choices.length - 2; i >= 0; i--) { useViewerStore.getState().undo('m'); verify(i); }
    for (let i = 1; i < choices.length; i++) { useViewerStore.getState().redo('m'); verify(i); }
  });
}
