/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createElement } from 'react';
import { ExportChangesButton } from '@/components/viewer/ExportChangesButton';
import { resolve } from '@/i18n/registry.js';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { cleanup, click, render, waitFor } from '@/test/render';
import { useViewerStore } from '@/store';
import { model, OTHER, parseStep, seed } from '@/test/agent-tools-fixture';
import { collectChangedModels, hasChangesToReview } from './model-changes.js';
import { buildChangedArtifacts, exportableChangeCount, withGeorefNotes } from './changed-artifacts.js';
import { defaultBuildArtifactsDeps } from './changed-model-export.js';

const source = OTHER.replace('IFC4', 'IFC5').replace('#40=', `#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);
#36=IFCMAPCONVERSION(#20,#35,2600000.,1200000.,400.,1.,0.,0.001);
#40=`);

for (const mode of ['positional', 'named', 'both'] as const) {
  for (const wall of [false, true]) {
    it(`#14804 IFCX excludes ${mode} overrides on #36 ${wall ? 'beside a wall edit' : 'alone'}`, async (t) => {
      const initial = useViewerStore.getState();
      t.after(() => { useViewerStore.setState(initial); });
      const store = await parseStep(new TextEncoder().encode(source));
      seed([model('A', store, { schemaVersion: 'IFC5' })]);
      const state = useViewerStore.getState();
      const view = state.mutationViews.get('A')!;
      if (mode !== 'named') view.setPositionalAttribute(36, 2, 2600500);
      if (mode === 'named') view.setAttribute(36, 'Eastings', '2600500');
      if (mode === 'both') view.setAttribute(36, 'Northings', '1200500');
      if (wall) view.setAttribute(50, 'Name', 'Edited wall');

      const pending = collectChangedModels(state);
      assert.ok(hasChangesToReview(pending, state));
      const { models } = withGeorefNotes(pending, state);
      assert.deepEqual(models.map(exportableChangeCount), [wall ? 1 : 0]);
      assert.equal(models[0].georefLeftOut, 'exportDialog.ifcxGeoref.recordEdits');

      const { files, skipped } = await buildChangedArtifacts(state, defaultBuildArtifactsDeps);
      assert.deepEqual(files.map(file => file.changeCount), wall ? [1] : []);
      if (wall) assert.equal(files[0].georefLeftOut, models[0].georefLeftOut);
      else assert.equal(skipped[0].deliberate, true);
    });
  }
}

it('#14804 omits the whole conversion even with a property beside its raw override', async (t) => {
  const initial = useViewerStore.getState();
  t.after(() => { useViewerStore.setState(initial); });
  const store = await parseStep(new TextEncoder().encode(source));
  seed([model('A', store, { schemaVersion: 'IFC5' })]);
  const state = useViewerStore.getState();
  const view = state.mutationViews.get('A')!;
  view.setPositionalAttribute(36, 2, 2600500);
  view.setProperty(36, 'Survey', 'Status', 'Checked');
  const { models } = withGeorefNotes(collectChangedModels(state), state);
  assert.deepEqual(models.map(exportableChangeCount), [0]);
  const { files, skipped } = await buildChangedArtifacts(state, defaultBuildArtifactsDeps);
  assert.equal(files.length, 0);
  assert.deepEqual(skipped.map(item => item.deliberate), [true]);
  assert.equal(models[0].georefLeftOut, 'exportDialog.ifcxGeoref.recordEdits');
});

it('#14804 reviews A’s omitted Eastings but promises and downloads only B', async (t) => {
  const initial = useViewerStore.getState();
  t.after(() => {
    cleanup();
    clearDownloads();
    useViewerStore.setState(initial);
  });
  const parse = (text: string) => parseStep(new TextEncoder().encode(text));
  seed([
    model('A', await parse(source), { schemaVersion: 'IFC5' }),
    model('B', await parse(OTHER.replace('IFC4', 'IFC5')), { schemaVersion: 'IFC5', idOffset: 1_000_000 }),
  ]);
  const { mutationViews } = useViewerStore.getState();
  mutationViews.get('A')!.setPositionalAttribute(36, 2, 2600500);
  mutationViews.get('B')!.setAttribute(50, 'Name', 'Edited wall');

  const root = render(createElement(ExportChangesButton, { surface: 'ribbon' }));
  const opener = root.querySelector('button');
  assert.ok(opener);
  assert.match(opener.textContent ?? '', /1$/);
  click(opener);
  const shell = document.querySelector('[data-export-dialog-shell]');
  assert.ok(shell);
  const summary = resolve('exportChangesReviewDialog.changesSummaryOneFile', {
    count: 1, models: resolve('exportChangesReviewDialog.modelsCount', { count: 1 }),
  });
  assert.ok(shell.textContent?.includes(summary), shell.textContent ?? '');
  const a = shell.querySelector('[title="A.ifc"]')?.parentElement;
  assert.ok(a?.textContent?.includes(resolve('exportDialog.ifcxGeoref.recordEdits')));
  const confirm = [...shell.querySelectorAll('button')]
    .find(button => button.textContent?.trim() === resolve('exportChangesReviewDialog.exportButton'));
  assert.ok(confirm);
  click(confirm);
  await waitFor(() => downloadedNames().length > 0, 'B was not downloaded');
  assert.equal(downloadedNames().length, 1);
  assert.match(downloadedNames()[0], /^B_.*\.ifcx$/);
});
