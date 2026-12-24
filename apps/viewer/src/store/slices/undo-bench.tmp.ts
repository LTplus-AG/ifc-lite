import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import * as mutations from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
const { MutablePropertyView } = mutations;
if (('replayPropertyMutation' in mutations) !== (process.argv[2] !== 'main')) throw new Error(`the sources loaded are not those of ${process.argv[2]}`);
const { Label } = PropertyValueType, N = Number(process.env.BENCH_N ?? 10_000), EDITS = Number(process.env.BENCH_EDITS ?? 1000);
function setup() {
  const view = new MutablePropertyView(null, 'A');
  view.setOnDemandExtractor(id => [{ name: 'Pset_A', globalId: `g${id}`, properties: [{ expressId: 1_000_000 + id, name: 'Note', type: Label, value: 'good' }] as never }]);
  useViewerStore.setState({ models: new Map([['A', fixtureModel('A')]]), activeModelId: 'A', mutationViews: new Map([['A', view]]),
    undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(), mutationVersion: 0, editEnabled: true, collabRoomId: null });
  return view;
}
const time = (run: () => void) => { const t = performance.now(); run(); return performance.now() - t; };
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];
const state = () => useViewerStore.getState();
const must = (ok: boolean, what: string) => { if (!ok) throw new Error(what); };
const batch = { undo: [] as number[], redo: [] as number[] };
for (let round = 0; round < 5 && !process.env.BENCH_ONE; round++) {
  const view = setup();
  state().recordMutationBatch('A', Array.from({ length: N }, (_, i) => view.setProperty(i + 1, 'Pset_A', 'Note', 'new', Label)));
  const undo = time(() => state().undo('A')); must(view.getPropertyValue(N, 'Pset_A', 'Note') === 'good', 'undo');
  const redo = time(() => state().redo('A')); must(view.getPropertyValue(N, 'Pset_A', 'Note') === 'new', 'redo');
  if (round) { batch.undo.push(undo); batch.redo.push(redo); }
}
// One rename over all elements, then its undo and redo.
const rename = { rename: [] as number[], renameUndo: [] as number[], renameRedo: [] as number[] };
const wrong = new Set<string>();
for (let round = 0; round < 4 && !process.env.BENCH_ONE; round++) {
  const view = setup(), ids = Array.from({ length: N }, (_, i) => i + 1);
  const shows = (name: string, when: string) => {
    if (view.getPropertyValue(N, 'Pset_A', name) !== 'good') wrong.add(when);
  };
  const forward = time(() => {
    view.renameProperty(ids, { psetName: 'Pset_A', propName: 'Note' }, { psetName: 'Pset_A', propName: 'Remark' });
    state().recordMutationBatch('A', view.getMutations());
  }); shows('Remark', 'rename');
  const undo = time(() => state().undo('A')); shows('Note', 'undo');
  const redo = time(() => state().redo('A')); shows('Remark', 'redo');
  if (round) { rename.rename.push(forward); rename.renameUndo.push(undo); rename.renameRedo.push(redo); }
}
const deep: Record<string, number> = {};
// One more write through the store while the journal holds N edits: in effect, then undone.
if (!process.env.BENCH_ONE) {
  const view = setup();
  state().recordMutationBatch('A', Array.from({ length: N }, (_, i) => view.setProperty(i + 1, 'Pset_A', 'Note', 'new', Label)));
  const one = (i: number) => time(() => state().setProperty('A', N + i, 'Pset_A', 'Note', 'more', Label));
  deep.oneWriteAmongN = median(Array.from({ length: 101 }, (_, i) => one(i + 1)));
  must(view.getPropertyValue(N + 101, 'Pset_A', 'Note') === 'more', 'one write');
  for (let i = 0; i < 102; i++) state().undo('A');
  must(view.getPropertyValue(1, 'Pset_A', 'Note') === 'good', 'undo before one write');
  deep.oneWriteAmongNUndone = median(Array.from({ length: 101 }, (_, i) => one(i + 201)));
}
// BENCH_ONE: only this case, with that many edits of one element, undone one by one.
const ONE = Number(process.env.BENCH_ONE ?? 0);
for (const edits of ONE ? [ONE] : [EDITS / 4, EDITS / 2, EDITS]) {
  const view = setup();
  for (let i = 0; i < edits; i++) state().setProperty('A', 1, 'Pset_A', 'Note', `v${i}`, Label);
  deep[`undo${edits}`] = time(() => { for (let i = 0; i < edits; i++) state().undo('A'); }); must(view.getPropertyValue(1, 'Pset_A', 'Note') === 'good', 'deep undo');
  deep[`redo${edits}`] = time(() => { for (let i = 0; i < edits; i++) state().redo('A'); }); must(view.getPropertyValue(1, 'Pset_A', 'Note') === `v${edits - 1}`, 'deep redo');
}
// One more unrecorded write on an element with many quantities and as many undone edits of one of them.
const { Length } = QuantityType;
for (const edits of ONE ? [] : [EDITS / 2, EDITS, EDITS * 2]) {
  const view = new MutablePropertyView(null, 'A'), quantities = Array.from({ length: edits }, (_, i) => ({ name: `N${i}`, type: Length, value: 1 }));
  view.setOnDemandExtractor(() => []);
  view.setQuantityExtractor(() => [{ name: 'Qto_A', globalId: 'q', quantities }]);
  const remove = () => view.removeQuantityMutation(1, 'Qto_A', 'New');
  const again = () => { const t = time(() => view.setQuantity(1, 'Qto_A', 'New', 1, Length, undefined, true)); remove(); return t; };
  deep[`fill${edits}`] = time(() => { for (let i = 0; i < edits; i++) { view.setQuantity(1, 'Qto_A', 'New', i, Length); remove(); } });
  deep[`write${edits}`] = median(Array.from({ length: 21 }, again));
}
console.log(`${ONE ? 'ONEELEMENT' : 'BENCH'} ${process.argv[2]} ${JSON.stringify({ undo: median(batch.undo), redo: median(batch.redo),
  ...Object.fromEntries(Object.entries(rename).map(([name, values]) => [name, median(values)])), ...deep })}`);
if (wrong.size) console.log(`BENCHNOTE ${process.argv[2]} the renamed property does not show after: ${[...wrong].join(', ')}`);
process.exit(0);
