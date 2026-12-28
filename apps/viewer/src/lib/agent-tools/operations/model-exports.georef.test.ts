/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { useViewerStore } from '@/store';
import { registerLocale, setLocale } from '@/i18n/registry';
import { resetFeaturesForTest } from '@/lib/features';
import { model, ok, parseOther, seed, viewerHost } from '@/test/agent-tools-fixture';
import { dispatchMainViewerTool } from '../main-viewer-dispatch';

const initial = useViewerStore.getState();
afterEach(() => { setLocale('en'); useViewerStore.setState(initial); resetFeaturesForTest(); });

test('exports.changedModels delivers the file with its georeferencing warnings as English text (#14777)', async () => {
  resetFeaturesForTest();
  registerLocale('de', (await import('@/i18n/locales/de')).default);
  seed([model('A', await parseOther(), { schemaVersion: 'IFC4' })]);
  useViewerStore.getState().getMutationView('A')!.setAttribute(50, 'Name', 'Renamed');
  useViewerStore.setState({ mutationVersion: 1, georefMutations: new Map([['A', {
    projectedCRS: { name: 'EPSG:2056', mapUnit: 'VENDOR UNIT' }, mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 },
  }]]) });
  setLocale('de');
  // The dispatcher checks the answer against the output schema of the operation.
  const { structured } = ok(await dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute',
    { operation_id: 'exports.changedModels', input: {} }, { canEdit: () => true }));
  const { artifact, files } = (structured as { result: { artifact: { bytes: number }; files: { warnings: unknown[] }[] } }).result;
  assert.ok(artifact.bytes > 0);
  assert.deepEqual(files.map(({ warnings }) => warnings), [[
    'Cannot express map unit "VENDOR UNIT" as an IfcNamedUnit: only metres (with any SI prefix), INCH, FOOT, YARD, MILE, US SURVEY FOOT and the survey units EPSG names (such as CLARKE\'S LINK) are supported. IfcProjectedCRS.MapUnit was left unset rather than declared as metres.',
  ]]);
});

test('exports.changedModels tells an agent in English why the export of a model was refused (#14777)', async () => {
  resetFeaturesForTest();
  registerLocale('de', (await import('@/i18n/locales/de')).default);
  seed([model('A', await parseOther(), { schemaVersion: 'IFC4' }), model('B', await parseOther(), { schemaVersion: 'IFC4' })]);
  const run = () => dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute',
    { operation_id: 'exports.changedModels', input: {} }, { canEdit: () => true });
  const why = 'Georeferencing was not exported: Cannot create IfcMapConversion: no IfcProjectedCRS was requested and none exists in the file to reference as TargetCRS. Nothing was written.';
  useViewerStore.getState().getMutationView('A')!.setAttribute(50, 'Name', 'Renamed');
  useViewerStore.setState({ mutationVersion: 1, georefMutations: new Map([['A', {
    mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 },
  }]]) });
  setLocale('de');
  const nothing = JSON.stringify(await run());
  assert.ok(nothing.includes(why), nothing);
  assert.doesNotMatch(nothing, /Georeferenzierung/);

  useViewerStore.getState().getMutationView('B')!.setAttribute(50, 'Name', 'Renamed');
  useViewerStore.setState({ mutationVersion: 2 });
  const { files, skipped } = (ok(await run()).structured as { result: { files: { model_id: string }[]; skipped: { reason: string }[] } }).result;
  assert.deepEqual([files.map((file) => file.model_id), skipped.map(({ reason }) => reason)], [['B'], [why]]);
});
