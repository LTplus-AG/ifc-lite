/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the viewer says while a file is opened, and why one was not, reads in the user's language (#14777). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, it } from 'node:test';
import { act } from 'react';
import { registerLocale, setLocale } from '@/i18n/registry';
import { getToasts, dismiss } from '@/components/ui/toast-store';
import { loadFederatedIfcxFiles } from '@/hooks/ingest/federatedIfcxActions';
import { installModelLoadCanceller } from '@/hooks/modelLoadCanceller';
import { serverModelProperties } from '@/hooks/ingest/useServerModelProperties';
import { ACTIVITY_STORAGE_KEY, cancelActivity, clearFinishedActivity, updateActivity, useActivityJournal } from '@/lib/activity/activity-journal';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { reportFileOpenRejected } from '@/hooks/ingest/fileOpenRejected';
import { prepareModelFiles } from '@/hooks/ingest/usePreparedModelFileRoute';
import { ifcxLoadProgress } from '@/hooks/ingest/viewerModelIngest';
import { loadPhase, type LoadProgress } from '@/lib/file-opening-text';
import { formatLoadError } from '@/lib/load-error-message';
import { refusalFrom, shownRefusal } from '@/lib/refusal';
import { useViewerStore } from '@/store';
import { cleanup, render, settle } from '@/test/render.js';
import { ActivityTrayList } from './activity/ActivityTrayList.js';
import { StatusBar } from './StatusBar.js';

// The build defines the version that the status bar shows.
Object.assign(globalThis, { __APP_VERSION__: '0.0.0-test' });
const TAGS = ['de', 'fr', 'it', 'ru'] as const;
const state = () => useViewerStore.getState();

before(async () => {
  for (const tag of TAGS) registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default);
});
afterEach(() => {
  cleanup();
  act(() => { setLocale('en'); state().setLoading(false); state().setProgress(null); state().setError(null); });
  for (const { id } of getToasts()) dismiss(id);
});

it('#14777 the progress of a load follows the language, and scripts read English', async () => {
  const root = render(<StatusBar />);
  act(() => { state().setLoading(true); state().setProgress({ ...loadPhase('processedMeshes', { count: 3 }), percent: 20 }); });
  await settle();
  const said = {
    en: 'Processing geometry (3 meshes)', de: 'Geometrie wird verarbeitet (3 Netze)', fr: 'Traitement de la géométrie (3 maillages)',
    it: 'Elaborazione della geometria (3 mesh)', ru: 'Обработка геометрии (3 сетки)',
  };
  for (const [tag, text] of Object.entries(said)) {
    act(() => setLocale(tag));
    assert.ok(root.textContent?.includes(text), `${tag}: ${root.textContent}`);
  }
  assert.equal(state().progress?.phase, said.en);
});

it('#14777 the activity list follows the language while a step is running', async () => {
  const root = render(<ActivityTrayList />), before = state();
  let release = () => {};
  try {
    act(() => {
      setLocale('de');
      useViewerStore.setState(fixtureModels(fixtureModel('house')));
      release = installModelLoadCanceller('federated', () => {}, () => null, { subject: 'a.ifc', published: false, result: () => ({ outcome: 'completed' }) });
      state().setProgress({ ...loadPhase('processedMeshes', { count: 3 }), percent: 20 });
      serverModelProperties.start('house', undefined, () => new Promise(() => {})); // no answer yet
    });
    await settle();
    for (const [tag, texts] of [
      ['de', ['Geometrie wird verarbeitet (3 Netze)', 'Eigenschaften vom Server (die Geometrie bleibt verfügbar)']],
      ['en', ['Processing geometry (3 meshes)', 'Server properties (geometry remains available)']],
    ] as const) {
      act(() => setLocale(tag)); // nothing is reported in between
      for (const text of texts) assert.ok(root.textContent?.includes(text), `${tag}: ${root.textContent}`);
    }
    const stored = sessionStorage.getItem(ACTIVITY_STORAGE_KEY) ?? '';
    assert.ok(stored.includes('Server properties') && !stored.includes('phaseMessage'), `a reload keeps the English step only: ${stored}`);
    const { id } = useActivityJournal.getState().jobs[1];
    act(() => { setLocale('de'); updateActivity(id, { phase: 'Server properties (geometry remains available)' }); });
    await settle();
    assert.ok(root.textContent?.includes('Server properties'), `the same words without a message are shown as they are: ${root.textContent}`);
    act(() => { state().setProgress({ phase: 'Something new', percent: 30 }); updateActivity(id, { phase: 'Another step' }); });
    await settle();
    for (const text of ['Something new', 'Another step']) assert.ok(root.textContent?.includes(text), `a step without a text of its own does not keep the one before: ${root.textContent}`);
    act(() => { release(); cancelActivity(id); });
    assert.deepEqual(useActivityJournal.getState().jobs.map(({ outcome, phase, phaseMessage }) => [outcome === 'running', phase, phaseMessage]), [[false, undefined, undefined], [false, undefined, undefined]]);
  } finally {
    act(() => { release(); serverModelProperties.cancel('house'); clearFinishedActivity(); useViewerStore.setState(before); });
  }
});

it('#14777 the steps of the IFCX parser are named in the language of the user', async () => {
  const root = render(<StatusBar />);
  act(() => { setLocale('de'); state().setLoading(true); });
  const seen: LoadProgress[] = [];
  const report = ifcxLoadProgress((progress) => { seen.push(progress); act(() => state().setProgress(progress)); });
  for (const [step, text] of [['parse', 'IFCX: Datei lesen'], ['compose-merge', 'IFCX: Ebenen zusammensetzen'], ['hierarchy', 'IFCX: Hierarchie'], ['something new', 'IFCX something new']] as const) {
    report({ phase: step, percent: 50 });
    await settle();
    assert.ok(root.textContent?.includes(text), `${step}: ${root.textContent}`);
  }
  assert.deepEqual(seen.map(({ phase, percent }) => [phase, percent]), [['IFCX parse', 50], ['IFCX compose-merge', 50], ['IFCX hierarchy', 50], ['IFCX something new', 50]]);
});

it('#14777 why a load failed is said in every language, with and without a file name', () => {
  const failure = new Error('odd bytes');
  const said = {
    en: ['Failed to load "a.ifc": odd bytes', 'Failed to load the model: odd bytes'],
    de: ['"a.ifc": Laden fehlgeschlagen: odd bytes', 'Modell: Laden fehlgeschlagen: odd bytes'],
    fr: ['"a.ifc" : échec du chargement : odd bytes', 'Modèle : échec du chargement : odd bytes'],
    it: ['"a.ifc": caricamento non riuscito: odd bytes', 'Modello: caricamento non riuscito: odd bytes'],
    ru: ['"a.ifc": не удалось загрузить: odd bytes', 'Модель: не удалось загрузить: odd bytes'],
  };
  for (const [tag, texts] of Object.entries(said)) {
    setLocale(tag);
    assert.deepEqual([formatLoadError(failure, 'a.ifc'), formatLoadError(failure)], texts);
  }
});

it('#14777 files that cannot be opened are explained in the language of the user', async () => {
  setLocale('de');
  reportFileOpenRejected([new File(['x'], 'house.skp')]);
  assert.deepEqual(getToasts().map(({ message }) => message), ['house.skp: SketchUp-Modell, keine Punktwolke.']);

  const never = async () => { throw new Error('not to be called'); };
  assert.equal(await loadFederatedIfcxFiles(never, [new File(['ISO-10303-21;'], 'house.ifc')]), 'failed');
  assert.equal(state().error, 'Die Datei „house.ifc“ ist keine IFCX-Datei. Das gemeinsame Laden unterstützt nur IFCX-Dateien.');

  const error = await prepareModelFiles([new File(['x'], 'mesh.bin')], [], () => assert.fail('nothing to open')).then(() => null, (reason: unknown) => reason);
  assert.equal((error as Error).message, 'Select the .gltf document together with its .bin and texture files.', 'scripts read English');
  assert.equal(shownRefusal(refusalFrom(error)), 'Die .gltf-Datei zusammen mit ihren .bin- und Texturdateien auswählen.');
});

it('#14777 a glTF document that cannot be packed says why in the language of the user', async () => {
  const cases = [
    ['{', 'house.gltf: invalid glTF JSON.', 'house.gltf: Das glTF-JSON ist ungültig.'],
    [JSON.stringify({ asset: { version: '1.0' } }), 'house.gltf: only glTF 2.0 is supported.', 'house.gltf: Nur glTF 2.0 wird unterstützt.'],
    [JSON.stringify({ asset: { version: '2.0' }, buffers: [{ byteLength: 4, uri: 'house.bin' }] }),
      'glTF bundle is missing “house.bin”. Select the .gltf, .bin and texture files together.',
      'Zur glTF-Datei fehlt „house.bin“. Die .gltf-, .bin- und Texturdateien zusammen auswählen.'],
  ];
  setLocale('de');
  for (const [text, english, german] of cases) {
    const error = await prepareModelFiles([new File([text], 'house.gltf')], [], () => assert.fail('nothing to open')).then(() => null, (reason: unknown) => reason);
    assert.equal((error as Error).message, english, 'scripts read English');
    assert.equal(shownRefusal(refusalFrom(error)), german);
  }
});
