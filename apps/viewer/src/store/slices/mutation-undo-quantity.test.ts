/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Undo of a quantity that was deleted and written again (#14666), and of a member added to a replaced set (#14667). */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { QuantityType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { useViewerStore } from '@/store/index.js';
import { changeOperations } from '@/lib/changes/change-operations.js';
import { revertChangeOperation } from '@/lib/changes/revert-change-operation.js';
import { inverseMutationTargets } from './mutation-inverse-registry.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

const WALL = 101, { Length } = QuantityType;
const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('undo.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,#5);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCUNITASSIGNMENT((#2));
#${WALL}=IFCWALL('0Wall00000000000000101',$,'Wall',$,$,$,$,'T1',$);
#110=IFCQUANTITYLENGTH('Width',$,$,0.3,$);
#111=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#120=IFCELEMENTQUANTITY('0Qset00000000000000120',$,'Qto_A',$,$,(#110,#111));
#121=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000121',$,$,$,(#${WALL}),#120);
ENDSEC;
END-ISO-10303-21;
`;

const initial = useViewerStore.getState();
afterEach(() => useViewerStore.setState(initial));

async function session() {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }), mutationViews: new Map([['m', view]]),
    undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(), editEnabled: true, collabRoomId: null,
  });
  /** The values of the saved file, and the ones the properties panel shows. */
  const state = () => {
    const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const saved = (typeof content === 'string' ? content : new TextDecoder().decode(content)).split('\n')
      .flatMap(line => /^#\d+=\s*(IFC(?:QUANTITY|PROPERTYSINGLEVALUE).*)$/.exec(line)?.[1] ?? []).sort();
    return { saved, shown: [
      ...view.getQuantitiesForEntity(WALL).map(set => [set.name, set.quantities.map(q => [q.name, q.value])]),
      ...view.getForEntity(WALL).map(set => [set.name, set.properties.map(p => [p.name, p.value])]),
    ] };
  };
  const edit = (change: () => Mutation | null) => {
    const mutation = change();
    assert.ok(mutation);
    useViewerStore.getState().recordMutationBatch('m', [mutation]);
  };
  return { view, state, edit };
}

describe('Undo of a deleted quantity that was written again (#14666)', () => {
  for (const [name, set] of [['a quantity of the file', 'Qto_A'], ['a quantity added in the session', 'Qto_New']]) {
    it(`deletes it again: ${name}`, async () => {
      const { view, state, edit } = await session();
      if (set === 'Qto_New') edit(() => view.createQuantitySet(WALL, set, ['Width', 'Height'].map(q => ({ name: q, value: 0.3, quantityType: Length }))));
      const start = state();
      edit(() => view.deleteQuantity(WALL, set, 'Width'));
      const deleted = state();
      edit(() => view.setQuantity(WALL, set, 'Width', 0.5, Length));
      const written = state();
      assert.ok(written.saved.some(line => line.startsWith("IFCQUANTITYLENGTH('Width',$,$,0.5")));
      assert.notDeepEqual(deleted, start);

      const { undo, redo } = useViewerStore.getState();
      undo('m');
      assert.deepEqual(state(), deleted);
      redo('m');
      assert.deepEqual(state(), written);
      undo('m'); undo('m');
      assert.deepEqual(state(), start);
    });
  }

  it('removes a quantity that was added to a set of the file', async () => {
    const { view, state, edit } = await session(), start = state();
    edit(() => view.setQuantity(WALL, 'Qto_A', 'Depth', 1, Length));
    useViewerStore.getState().undo('m');
    assert.deepEqual(state(), start);
  });

  it('reverts a rewritten quantity from the changes drawer when it is not the latest edit', async () => {
    const { view, state, edit } = await session();
    edit(() => view.deleteQuantity(WALL, 'Qto_A', 'Width'));
    const rewrite = view.setQuantity(WALL, 'Qto_A', 'Width', 0.5, Length);
    useViewerStore.getState().recordMutationBatch('m', [rewrite]);
    // Push an unrelated newer edit so the rewrite is no longer on top of the undo stack.
    edit(() => view.setQuantity(WALL, 'Qto_A', 'Height', 4, Length));
    const afterHeight = state();
    assert.ok(afterHeight.saved.some(line => line.startsWith("IFCQUANTITYLENGTH('Width',$,$,0.5")));
    assert.ok(afterHeight.saved.some(line => line.startsWith("IFCQUANTITYLENGTH('Height',$,$,4")));

    const { undoStacks, mutationBatchTags } = useViewerStore.getState();
    const rewriteOp = changeOperations(undoStacks, mutationBatchTags, inverseMutationTargets(useViewerStore))
      .find(op => op.mutations.some(m => m.id === rewrite.id));
    assert.ok(rewriteOp && !rewriteOp.isTop);

    assert.deepEqual(revertChangeOperation(useViewerStore, rewriteOp), { ok: true, mode: 'inverse' });
    const afterRevert = state();
    assert.ok(!afterRevert.saved.some(line => line.startsWith("IFCQUANTITYLENGTH('Width'")));
    assert.ok(afterRevert.saved.some(line => line.startsWith("IFCQUANTITYLENGTH('Height',$,$,4")));

    // Undoing the inverse brings the rewritten quantity back while keeping Height = 4.
    useViewerStore.getState().undo('m');
    assert.deepEqual(state(), afterHeight);
  });
});

describe('Undo after a set added in the session was replaced (#14667)', () => {
  const kinds: Record<string, { replace: (view: MutablePropertyView, names: string[]) => Mutation; add: (view: MutablePropertyView, name: string) => Mutation }> = {
    'property set': {
      replace: (view, names) => view.createPropertySet(WALL, 'New', names.map(name => ({ name, value: name.toLowerCase() }))),
      add: (view, name) => view.setProperty(WALL, 'New', name, 'later'),
    },
    'quantity set': {
      replace: (view, names) => view.createQuantitySet(WALL, 'New', names.map(name => ({ name, value: 1, quantityType: Length }))),
      add: (view, name) => view.setQuantity(WALL, 'New', name, 2, Length),
    },
  };
  for (const [kind, { replace, add }] of Object.entries(kinds)) it(`leaves the values of the old ${kind} out`, async () => {
    const { view, state, edit } = await session();
    edit(() => replace(view, ['A', 'B']));
    const old = state();
    edit(() => replace(view, ['C']));
    const replaced = state();
    edit(() => add(view, 'A'));
    const added = state();
    assert.notDeepEqual(added, replaced);

    const { undo, redo } = useViewerStore.getState();
    undo('m');
    assert.deepEqual(state(), replaced);
    undo('m');
    assert.deepEqual(state(), old, 'undoing the replacement brings the old set back');
    redo('m'); redo('m');
    assert.deepEqual(state(), added);
  });

  it('imports a change file over a target-added set and over a deleted file set without resurrecting old members in saved STEP', async () => {
    // 1. Session-added property & quantity sets replaced by imported change files.
    for (const [kind, { replace }] of Object.entries(kinds)) {
      const sourceSession = await session();
      sourceSession.edit(() => replace(sourceSession.view, ['C']));
      const exported = sourceSession.view.exportMutations();

      const targetSession = await session();
      targetSession.edit(() => replace(targetSession.view, ['A']));
      const beforeImport = targetSession.state();
      targetSession.view.importMutations(exported);
      const afterImport = targetSession.state();
      assert.ok(!afterImport.saved.some(line => line.includes("'A'")), `${kind}: replaced member A must not appear in saved STEP`);
      assert.ok(afterImport.saved.some(line => line.includes("'C'")), `${kind}: imported member C must appear in saved STEP`);

      const imported = targetSession.view.getMutations().at(-1)!;
      targetSession.view.restoreSetOverlay(imported.setOverlay!.before);
      assert.deepEqual(targetSession.state(), beforeImport, `${kind}: undoing import restores target's A`);
      targetSession.view.restoreSetOverlay(imported.setOverlay!.after);
      assert.deepEqual(targetSession.state(), afterImport, `${kind}: redoing import restores C without A`);
    }

    // 2. Deleted file quantity set Qto_A (contains Width=0.3, Height=3 in IFC):
    // target deletes Qto_A, creates session Qto_A = [Width=9], then imports Qto_A = [Depth=2].
    const src = await session();
    src.edit(() => src.view.createQuantitySet(WALL, 'Qto_A', [{ name: 'Depth', value: 2, quantityType: Length }]));
    const dst = await session();
    dst.edit(() => dst.view.deleteQuantitySet(WALL, 'Qto_A'));
    dst.edit(() => dst.view.createQuantitySet(WALL, 'Qto_A', [{ name: 'Width', value: 9, quantityType: Length }]));
    const beforeDeletedImport = dst.state();
    dst.view.importMutations(src.view.exportMutations());
    const afterDeletedImport = dst.state();
    assert.ok(!afterDeletedImport.saved.some(line => line.includes("'Width'")), 'deleted file member Width must stay absent from saved STEP');
    assert.ok(afterDeletedImport.saved.some(line => line.includes("'Depth'")), 'imported member Depth must appear in saved STEP');
    const delImported = dst.view.getMutations().at(-1)!;
    dst.view.restoreSetOverlay(delImported.setOverlay!.before);
    assert.deepEqual(dst.state(), beforeDeletedImport);
    dst.view.restoreSetOverlay(delImported.setOverlay!.after);
    assert.deepEqual(dst.state(), afterDeletedImport);
  });
});
