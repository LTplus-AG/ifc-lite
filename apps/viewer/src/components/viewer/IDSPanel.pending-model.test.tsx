/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12305: the federation model picker holds the user's in-flight choice in
 * `pendingModelId` and drops it once the run settles. That reset ran in an
 * effect, so the picker committed once more with the old choice.
 */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, renderCommits } from '@/test/render.js';
import { installLayout } from '@/test/dom-layout.js';
import { useViewerStore } from '@/store';
import type { IDSDocument, IDSValidationReport } from '@ifc-lite/ids';
import { IDSPanel } from './IDSPanel.js';

const initial = useViewerStore.getState();
installLayout();

const documentFixture: IDSDocument = {
  info: { title: 'Fixture IDS', version: '1.0' },
  specifications: [{ id: 'spec-a', name: 'Wall requirements', ifcVersions: ['IFC4'], applicability: { facets: [] }, requirements: [] }],
};

const reportFixture: IDSValidationReport = {
  source: { kind: 'ids', document: documentFixture },
  modelInfo: [{ modelId: 'model-a', schemaVersion: 'IFC4', entityCount: 2 }],
  timestamp: new Date(0),
  summary: {
    totalSpecifications: 1, passedSpecifications: 0, failedSpecifications: 1,
    totalEntitiesChecked: 2, totalEntitiesPassed: 1, totalEntitiesFailed: 1, overallPassRate: 50,
  },
  specificationResults: [{
    specification: documentFixture.specifications[0],
    status: 'fail', applicableCount: 2, passedCount: 1, failedCount: 1, passRate: 50, entityResults: [],
  }],
};

afterEach(() => {
  cleanup();
  useViewerStore.setState({ ...initial, idsDocument: null, idsValidationReport: null, idsLoading: false, idsProgress: null, idsError: null });
});

const pickerValue = (container: HTMLElement) =>
  container.querySelector<HTMLSelectElement>('select[aria-label="Model to validate"]')?.value;

it('#12305 IDSPanel picker falls back to the report model on the commit that ends the run', () => {
  const model = (id: string) => [id, { id, name: id, ifcDataStore: {} }] as const;
  useViewerStore.setState({
    // No document: choosing a model sets the pending id, then the run refuses without starting.
    idsDocument: null,
    idsValidationReport: reportFixture,
    idsLoading: false,
    models: new Map([model('model-a'), model('model-b')]) as never,
  });
  const ui = renderCommits(<IDSPanel />, pickerValue);
  const select = ui.container.querySelector<HTMLSelectElement>('select[aria-label="Model to validate"]');
  assert.ok(select, 'the federation picker is shown');
  ui.during(() => {
    select.value = 'model-b';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  assert.equal(pickerValue(ui.container), 'model-b', 'the in-flight choice is held');
  ui.during(() => useViewerStore.setState({ idsLoading: true }));
  assert.equal(pickerValue(ui.container), 'model-b', 'and held while the run is active');
  assert.deepEqual(ui.during(() => useViewerStore.setState({ idsLoading: false })), ['model-a']);
});
