/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Manual information-validation failures carry their refusal message into the
 * activity tray so switching languages translates both the panel error and the
 * activity tray row while keeping English in the journal (#14777).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, it } from 'node:test';
import { act } from 'react';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { RuleSetFile } from '@ifc-lite/rules';
import { ActivityTrayList } from '@/components/viewer/activity/ActivityTrayList';
import { registerLocale, setLocale } from '@/i18n/registry';
import { ACTIVITY_STORAGE_KEY, clearFinishedActivity, useActivityJournal } from '@/lib/activity/activity-journal';
import { useViewerStore } from '@/store';
import { cleanup, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useInformationValidation } from './useInformationValidation';

const initialState = useViewerStore.getState();

before(async () => {
  registerLocale('de', (await import('@/i18n/locales/de')).default);
});

afterEach(() => {
  cleanup();
  act(() => {
    setLocale('en');
    clearFinishedActivity();
    useActivityJournal.setState({ jobs: [] });
    useViewerStore.setState(initialState, true);
  });
  sessionStorage.clear();
});

it('#14777 failed manual validation translates in both the panel and the activity tray across a language switch', async () => {
  const baseModel = fixtureModel('model-42');
  const unexportableStore = { ...baseModel.ifcDataStore, schemaVersion: 'IFC4', source: new Uint8Array(0) } as unknown as IfcDataStore;
  const mutationView = new MutablePropertyView(null, 'model-42');
  mutationView.setProperty(1, 'Pset_WallCommon', 'FireRating', 'F90', PropertyValueType.String);
  const ruleSet: RuleSetFile = { version: 1, name: 'Edited Check', rules: [] };
  const model = { ...baseModel, ifcDataStore: unexportableStore };

  useViewerStore.setState({
    ...fixtureModels(model),
    validationRuleSetDraft: ruleSet,
    mutationViews: new Map([['model-42', mutationView]]),
  });

  let api: ReturnType<typeof useInformationValidation> | null = null;
  function Harness() {
    api = useInformationValidation();
    return (
      <div>
        <div data-panel-error>{api.error ?? ''}</div>
        <ActivityTrayList />
      </div>
    );
  }

  const root = render(<Harness />);
  await settle();
  assert.ok(api, 'hook mounted');

  await act(async () => {
    await api!.run();
  });
  await settle();

  const english = 'Cannot validate edited model model-42: canonical STEP mutation export is unavailable';
  const german = 'Das bearbeitete Modell model-42 kann nicht geprüft werden: Der kanonische STEP-Änderungsexport ist nicht verfügbar.';

  const panelText = () => root.querySelector('[data-panel-error]')?.textContent ?? '';
  const trayText = () => root.querySelector('ul')?.textContent ?? '';

  assert.equal(panelText(), english);
  assert.ok(trayText().includes(english), `expected English in tray: ${trayText()}`);

  const stored = sessionStorage.getItem(ACTIVITY_STORAGE_KEY) ?? '';
  assert.ok(stored.includes(english) && !stored.includes('detailMessage'), `journal keeps English only: ${stored}`);

  await act(async () => { setLocale('de'); });
  await settle();

  assert.equal(panelText(), german);
  assert.ok(trayText().includes(german), `expected German in tray: ${trayText()}`);
  assert.ok(!trayText().includes(english), `English must not remain in tray: ${trayText()}`);
});
