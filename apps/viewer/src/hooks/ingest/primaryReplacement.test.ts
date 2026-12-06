/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12218: the recorded scene replays the load options that shaped each model.
 * A LandXML source with no declared <Units> loaded only under the unit the user
 * chose; reopening it without that unit would hit the units refusal again.
 */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { FederatedModel } from '@/store/types';
import { useViewerStore } from '@/store';
import { attachLoadCorrelation, clearLoadReport, dismissErrorReport, getReportPrompt, offerErrorReport, openErrorReport, type ReportContext } from '@/lib/error-reports/context';
import type { ReportCorrelation } from '@ifc-lite/report-contract';
import { installModelLoadCanceller } from '../modelLoadCanceller.js';
import { captureReplacedScene, planReplacedSceneRestore } from './primaryReplacement.js';

const landXml = (units: { linearUnit: string; assumed: boolean }) => ({
  id: 'terrain', name: 'terrain.xml', visible: true, collapsed: false, loadedAt: 1, idOffset: 0, loadState: 'complete',
  sourceFile: new File(['<LandXML/>'], 'terrain.xml'), ifcDataStore: null,
  landXmlDocument: { units: { ...units, elevationUnit: units.linearUnit, linearScaleToMeters: 1, elevationScaleToMeters: 1 } },
}) as unknown as FederatedModel;

it('a LandXML model loaded under an assumed unit reopens with that unit; a declared unit adds nothing', () => {
  const assumed = captureReplacedScene(new Map([['terrain', landXml({ linearUnit: 'USSurveyFoot', assumed: true })]]));
  assert.equal(assumed?.[0].options.assumedLinearUnit, 'USSurveyFoot');
  const declared = captureReplacedScene(new Map([['terrain', landXml({ linearUnit: 'meter', assumed: false })]]));
  assert.equal(declared?.[0].options.assumedLinearUnit, undefined);
});

it('a LandXML model reopens under the georeference assumptions it applied, not the standing settings', () => {
  const model = { ...landXml({ linearUnit: 'meter', assumed: false }), landXmlAssumptionsApplied: ['sharedVerticalDatum'] } as unknown as FederatedModel;
  assert.deepEqual(captureReplacedScene(new Map([['terrain', model]]))?.[0].options.landXmlAssumptions, { sharedVerticalDatum: true, epsgFromName: false });
  const none = landXml({ linearUnit: 'meter', assumed: false });
  assert.deepEqual(captureReplacedScene(new Map([['terrain', none]]))?.[0].options.landXmlAssumptions, { sharedVerticalDatum: false, epsgFromName: false },
    'an explicit empty set, so the standing settings do not stand in for it');
});

/** A failed primary row the failed load's discard kept, with a federated add still in flight, and a recorded scene. */
function failedWithJoinedAdd() {
  const store = useViewerStore.getState();
  store.clearAllModels();
  store.addModel({ ...landXml({ linearUnit: 'meter', assumed: false }), id: 'replacement', loadState: 'error' } as unknown as FederatedModel);
  const releaseAdd = installModelLoadCanceller('federated', () => {});
  const scene = captureReplacedScene(new Map([['terrain', landXml({ linearUnit: 'meter', assumed: false })]]));
  const reopened: string[] = [];
  const restore = planReplacedSceneRestore(scene, { initialized: true, current: true, cancelled: false, modelId: 'replacement', file: undefined },
    async (source) => { reopened.push('file' in source ? source.file.name : source.name); });
  assert.ok(restore, 'a failed primary with nothing else loaded plans a restore');
  return { restore, releaseAdd, reopened };
}

it('a kept failed row the user removes while a joined add loads is not answered with a reopen (#12218 review)', async () => {
  const { restore, releaseAdd, reopened } = failedWithJoinedAdd();
  try {
    const restoring = restore();
    useViewerStore.getState().removeModel('replacement');
    releaseAdd();
    await restoring;
  } finally { releaseAdd(); }
  assert.deepEqual(reopened, []);
});

/**
 * A failed primary whose card offers `original` (none when null), then a restore whose reopen raises
 * `during` (given the reopened file) and then loads or fails. Returns the offer left on screen.
 */
async function restoreOffering(original: ReportContext | null, during: (reopened: File) => ReportContext | null, { reopenLoads = false, processed = false, loadFailure = !reopenLoads, after }: { reopenLoads?: boolean; processed?: boolean; loadFailure?: boolean; after?: () => Promise<void> | void } = {}) {
  const store = useViewerStore.getState();
  store.clearAllModels();
  store.setError('the new file could not be read');
  offerErrorReport({ errorCode: 'reset', sourceFile: new File([], 'reset') }, true);
  clearLoadReport();
  if (original) offerErrorReport(original, true);
  assert.equal(getReportPrompt()?.context ?? null, original, 'the card starts with the original offer');
  store.addModel({ ...landXml({ linearUnit: 'meter', assumed: false }), id: 'replacement', loadState: 'error' } as unknown as FederatedModel);
  const open = landXml({ linearUnit: 'meter', assumed: false });
  const scene = captureReplacedScene(new Map([['terrain', processed ? { ...open, sourceFile: undefined, processedModel: {} } as unknown as FederatedModel : open]]));
  const restore = planReplacedSceneRestore(scene, { initialized: true, current: true, cancelled: false, modelId: 'replacement', file: undefined },
    async (source, _target, options) => {
      const state = useViewerStore.getState();
      state.clearAllModels();
      clearLoadReport(); // the reopen's reset clears the card and the offer
      state.setError(null);
      // As reportLoadFailure: the load's onLoadError, its card, then its offer, in one turn.
      if (loadFailure) { options.onLoadError?.('the new file could not be read'); state.setError('the new file could not be read'); }
      const offer = during('file' in source ? source.file : new File([], 'none'));
      if (offer) offerErrorReport(offer, true);
      await after?.();
      if (reopenLoads) state.addModel(landXml({ linearUnit: 'meter', assumed: false }));
    });
  try {
    await restore!();
    return getReportPrompt()?.context ?? null;
  } finally { store.setError(null); store.clearAllModels(); }
}

it('the restored card offers the report for its own failure, over the one a failed reopen made (#12218 review)', async () => {
  const original = { errorCode: 'case-a', sourceFile: new File(['x'], 'broken.ply') };
  assert.equal(await restoreOffering(original, (file) => ({ errorCode: 'reopen-a', sourceFile: file })), original);
  const processed = { errorCode: 'case-b' }; // no source file: the offer guard must not keep the reopen's
  assert.equal(await restoreOffering(processed, (file) => ({ errorCode: 'reopen-b', sourceFile: file })), processed);
  const overProcessedReopen = { errorCode: 'case-c', sourceFile: new File(['x'], 'broken.ply') };
  assert.equal(await restoreOffering(overProcessedReopen, () => ({ errorCode: 'reopen-c' }), { processed: true }), overProcessedReopen, 'a processed reopen offers no file');
  assert.equal(await restoreOffering(null, (file) => ({ errorCode: 'reopen-d', sourceFile: file })), null, 'with no original offer, the reopen\'s goes too');
  assert.equal(await restoreOffering(null, () => ({ errorCode: 'reopen-f' }), { processed: true }), null, 'a fileless one as well');
  // The card text is the same as the original's (both say the file could not be read): still the reopen's.
  const sameText = { errorCode: 'case-i', sourceFile: new File(['x'], 'broken.ply') };
  assert.equal(await restoreOffering(sameText, (file) => ({ errorCode: 'reopen-i', sourceFile: file })), sameText);
  // A correlation attached to the reopen's offer later keeps it the reopen's.
  const correlatedLater = { errorCode: 'case-j', sourceFile: new File(['x'], 'broken.ply') };
  assert.equal(await restoreOffering(correlatedLater, (file) => ({ errorCode: 'reopen-j', sourceFile: file }),
    { after: () => attachLoadCorrelation(getReportPrompt()!.context.sourceFile!, {} as ReportCorrelation) }), correlatedLater);
});

it('a reopen offer the user opened stays open (#12218 review)', async () => {
  const opened = await restoreOffering({ errorCode: 'case-k', sourceFile: new File(['x'], 'broken.ply') },
    (file) => ({ errorCode: 'reopen-k', sourceFile: file }), { after: () => openErrorReport() });
  assert.equal(opened?.errorCode, 'reopen-k');
  assert.equal(getReportPrompt()?.open, true);
  dismissErrorReport();
});

it('an unrelated report offered while the scene reopens stays (#12218 review)', async () => {
  const deviceLoss = { errorCode: 'renderer_device_lost' };
  assert.equal(await restoreOffering({ errorCode: 'case-e', sourceFile: new File(['x'], 'broken.ply') }, () => deviceLoss, { reopenLoads: true }), deviceLoss);
  // Raised during a reopen that fails: it is not that reopen's load failure, so it stays too.
  const correlated = { errorCode: 'renderer_device_lost_2', correlation: {} as ReportContext['correlation'] };
  assert.equal(await restoreOffering({ errorCode: 'case-g', sourceFile: new File(['x'], 'broken.ply') }, () => correlated, { loadFailure: false }), correlated);
  // An uncorrelated one during a failed processed reopen (device loss offers before its correlation arrives).
  const uncorrelated = { errorCode: 'renderer_device_lost_3' };
  assert.equal(await restoreOffering({ errorCode: 'case-h', sourceFile: new File(['x'], 'broken.ply') }, () => uncorrelated, { processed: true, loadFailure: false }), uncorrelated);
  // The reopen fails but its own offer is suppressed (a dismissal cooldown); a renderer offer raised after it stays.
  const afterSuppressed = { errorCode: 'renderer_device_lost_4' };
  assert.equal(await restoreOffering({ errorCode: 'case-l', sourceFile: new File(['x'], 'broken.ply') }, () => null,
    { after: async () => { await Promise.resolve(); offerErrorReport(afterSuppressed, true); } }), afterSuppressed);
});

/**
 * A failed primary over a two-model scene whose primary reopen starts another primary load meanwhile:
 * its resource retry (which inherits the reopen's options) or a newer primary the user opened. Returns
 * the reopened ids and the error card after the restore.
 */
async function restoreWithPrimaryStartedDuringReopen(other: 'retry' | 'failed retry' | 'newer' | 'newer, same id, finished') {
  const store = useViewerStore.getState();
  store.clearAllModels();
  store.setError('the new file could not be read');
  store.addModel({ ...landXml({ linearUnit: 'meter', assumed: false }), id: 'replacement', loadState: 'error' } as unknown as FederatedModel);
  const primary = landXml({ linearUnit: 'meter', assumed: false });
  const federated = { ...landXml({ linearUnit: 'meter', assumed: false }), id: 'site', idOffset: 1000, sourceFile: new File(['<LandXML/>'], 'site.xml') } as unknown as FederatedModel;
  const scene = captureReplacedScene(new Map([['terrain', primary], ['site', federated]]));
  const reopened: string[] = [];
  let release = () => {};
  const restore = planReplacedSceneRestore(scene, { initialized: true, current: true, cancelled: false, modelId: 'replacement', file: undefined },
    async (source, target, options) => {
      reopened.push(target.modelId);
      if (target.kind !== 'primary') return;
      const state = useViewerStore.getState();
      state.setError(null); // the reopen's reset
      const retry = other.includes('retry');
      const releaseOther = installModelLoadCanceller('primary', () => {}, undefined, undefined, undefined, true, retry ? options.supersessionExempt : undefined);
      releaseOther.commit(); // the load is admitted and replaces the scene
      if (other === 'newer') { release = releaseOther; return; } // still loading
      releaseOther();
      if (other === 'failed retry') state.setError('the retry ran out of memory too');
      else state.addModel(landXml({ linearUnit: 'meter', assumed: false }));
    });
  try {
    await restore!();
    return { reopened, error: useViewerStore.getState().error };
  } finally { release(); store.setError(null); store.clearAllModels(); }
}

it('a resource retry of the reopened primary does not stop the restore; a newer primary does (#12218 review)', async () => {
  assert.deepEqual(await restoreWithPrimaryStartedDuringReopen('retry'), { reopened: ['terrain', 'site'], error: 'the new file could not be read' });
  assert.deepEqual(await restoreWithPrimaryStartedDuringReopen('failed retry'), { reopened: ['terrain'], error: 'the new file could not be read' },
    'a failed retry: no federated model without the primary, and the original failure back on the card');
  assert.deepEqual((await restoreWithPrimaryStartedDuringReopen('newer')).reopened, ['terrain']);
  assert.deepEqual(await restoreWithPrimaryStartedDuringReopen('newer, same id, finished'), { reopened: ['terrain'], error: null },
    'a newer primary that reused the id and finished is not mistaken for the retry');
});

it('the restore reopens only after the failed load freed its geometry processor (#12218 review)', async () => {
  const store = useViewerStore.getState();
  store.clearAllModels();
  store.addModel({ ...landXml({ linearUnit: 'meter', assumed: false }), id: 'replacement', loadState: 'error' } as unknown as FederatedModel);
  let free!: () => void;
  const freed = new Promise<void>((resolve) => { free = resolve; });
  const reopened: string[] = [];
  const restore = planReplacedSceneRestore(captureReplacedScene(new Map([['terrain', landXml({ linearUnit: 'meter', assumed: false })]])),
    { initialized: true, current: true, cancelled: false, modelId: 'replacement', file: undefined, freed },
    async (_source, target) => { reopened.push(target.modelId); });
  try {
    const restoring = restore!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(reopened, [], 'a parse still holding the failed processor holds the reopen');
    free();
    await restoring;
    assert.deepEqual(reopened, ['terrain']);
  } finally { free(); store.setError(null); store.clearAllModels(); }
});

it('a Cancel while the restore waits for the free stops it (#12218 review)', async () => {
  const store = useViewerStore.getState();
  store.clearAllModels();
  store.addModel({ ...landXml({ linearUnit: 'meter', assumed: false }), id: 'replacement', loadState: 'error' } as unknown as FederatedModel);
  const reopened: string[] = [];
  const restore = planReplacedSceneRestore(captureReplacedScene(new Map([['terrain', landXml({ linearUnit: 'meter', assumed: false })]])),
    { initialized: true, current: true, cancelled: false, modelId: 'replacement', file: undefined, freed: new Promise<void>(() => {}) },
    async (_source, target) => { reopened.push(target.modelId); });
  try {
    const restoring = restore!();
    await new Promise((resolve) => setTimeout(resolve, 5));
    useViewerStore.setState({ loadCancelSeq: useViewerStore.getState().loadCancelSeq + 1 });
    await restoring; // settles although the free never comes
    assert.deepEqual(reopened, []);
  } finally { store.setError(null); store.clearAllModels(); }
});

it('a Cancel while other loads are still in flight ends the restore without waiting for them (#12218 review)', async () => {
  const store = useViewerStore.getState();
  store.clearAllModels();
  store.addModel({ ...landXml({ linearUnit: 'meter', assumed: false }), id: 'replacement', loadState: 'error' } as unknown as FederatedModel);
  const releaseA = installModelLoadCanceller('federated', () => {});
  const releaseB = installModelLoadCanceller('federated', () => {}); // stalls: never ends during the test
  const reopened: string[] = [];
  const restore = planReplacedSceneRestore(captureReplacedScene(new Map([['terrain', landXml({ linearUnit: 'meter', assumed: false })]])),
    { initialized: true, current: true, cancelled: false, modelId: 'replacement', file: undefined },
    async (_source, target) => { reopened.push(target.modelId); });
  try {
    const restoring = restore!().then(() => 'ended' as const);
    await new Promise((resolve) => setTimeout(resolve, 5));
    releaseA();
    useViewerStore.getState().noteLoadCancelled(); // the user cancels; the other add is still in flight
    const stalled = new Promise<'stalled'>((resolve) => setTimeout(() => resolve('stalled'), 2000));
    assert.equal(await Promise.race([restoring, stalled]), 'ended', 'the restore ended on the Cancel, not when the stalled add does');
    assert.deepEqual(reopened, []);
  } finally { releaseA(); releaseB(); store.setError(null); store.clearAllModels(); }
});
