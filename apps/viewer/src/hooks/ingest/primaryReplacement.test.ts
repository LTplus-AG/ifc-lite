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
import { clearLoadReport, getReportPrompt, offerErrorReport, type ReportContext } from '@/lib/error-reports/context';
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
async function restoreOffering(original: ReportContext | null, during: (reopened: File) => ReportContext, reopenLoads = false) {
  const store = useViewerStore.getState();
  store.clearAllModels();
  store.setError('the new file could not be read');
  offerErrorReport({ errorCode: 'reset', sourceFile: new File([], 'reset') }, true);
  clearLoadReport();
  if (original) offerErrorReport(original, true);
  assert.equal(getReportPrompt()?.context ?? null, original, 'the card starts with the original offer');
  store.addModel({ ...landXml({ linearUnit: 'meter', assumed: false }), id: 'replacement', loadState: 'error' } as unknown as FederatedModel);
  const scene = captureReplacedScene(new Map([['terrain', landXml({ linearUnit: 'meter', assumed: false })]]));
  const restore = planReplacedSceneRestore(scene, { initialized: true, current: true, cancelled: false, modelId: 'replacement', file: undefined },
    async (source) => {
      const state = useViewerStore.getState();
      state.clearAllModels();
      clearLoadReport(); // the reopen's reset clears the offer
      offerErrorReport(during('file' in source ? source.file : new File([], 'none')), true);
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
  assert.equal(await restoreOffering(overProcessedReopen, () => ({ errorCode: 'reopen-c' })), overProcessedReopen, 'a processed reopen offers no file');
  assert.equal(await restoreOffering(null, (file) => ({ errorCode: 'reopen-d', sourceFile: file })), null, 'with no original offer, the reopen\'s goes too');
});

it('an unrelated report offered while the scene reopens stays (#12218 review)', async () => {
  const deviceLoss = { errorCode: 'renderer_device_lost' };
  assert.equal(await restoreOffering({ errorCode: 'case-e', sourceFile: new File(['x'], 'broken.ply') }, () => deviceLoss, true), deviceLoss);
});
