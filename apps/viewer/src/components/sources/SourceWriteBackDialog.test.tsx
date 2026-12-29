/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import { PropertyValueType } from '@ifc-lite/data';
import { PLUGIN_API_VERSION, type FileSourceProvider } from '@ifc-lite/plugin-api';
import { cleanup, click, render, waitFor } from '@/test/render';
import { editedRegistryModel } from '@/test/registry-model-fixture';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { useViewerStore } from '@/store';
import { SourceWriteBackDialog } from './SourceWriteBackDialog';

afterEach(() => {
  cleanup();
  useViewerStore.setState({ models: new Map(), sourceTags: new Map(), mutationViews: new Map() });
});

const provider: FileSourceProvider = {
  manifest: {
    name: 'writeback-dialog-test', title: 'Test source', api: PLUGIN_API_VERSION, auth: 'preferences', preferences: [],
    permissions: { network: [] }, contributes: { fileSources: ['./provider.ts'] },
    capabilities: {
      containerListing: 'direct-children', listFilesIsRecursive: false, revisionHistory: false,
      downloadHistoricalRevisions: false, changeDetection: false, search: false, writeBack: ['new-version'],
    },
  },
  listProjects: async () => ({ items: [] }), listContainers: async () => ({ items: [] }), listFiles: async () => ({ items: [] }),
  download: async () => { throw new Error('No download in a write-back test'); },
  uploadFile: async () => ({
    ok: true, file: { id: 'file', containerId: 'folder', name: 'edited.ifc', currentRevisionId: 'v2' },
    revision: { id: 'v2', label: '2', createdAt: '2026-11-15' },
  }),
};

for (const unit of ['furlong', undefined]) test(`Save to source ${unit ? 'lists a value saved without its unit' : 'shows no warnings for a clean save'} (#14672)`, async () => {
  const model = await editedRegistryModel();
  model.view.setProperty(model.wall, 'Pset_New', 'A', 2, PropertyValueType.Real, unit, false, 'IFCLENGTHMEASURE');
  useViewerStore.setState({ sourceTags: new Map([[model.id, {
    provider: provider.manifest.name, projectId: 'project', containerId: 'folder', fileId: 'file', revisionId: 'v1', loadedAt: 1,
  }]]) });
  render(<SourceHostProvider additionalProviders={[() => provider]}><SourceWriteBackDialog modelId={model.id} onClose={() => {}} /></SourceHostProvider>);
  const dialog = () => document.querySelector('[role="dialog"]');
  await waitFor(() => dialog()?.querySelector('form') != null, 'the write-back form opens');
  const confirm = dialog()?.querySelector('input[type="checkbox"]');
  assert.ok(confirm);
  click(confirm);
  const form = dialog()?.querySelector('form');
  assert.ok(form);
  act(() => form.requestSubmit());
  await waitFor(() => dialog()?.querySelector('form') === null, 'the save completes');
  const listed = [...dialog()?.querySelectorAll('details li') ?? []].map(item => item.textContent ?? '');
  assert.equal(listed.length, unit ? 1 : 0);
  if (unit) assert.match(listed[0], /^The unit "furlong" could not be written for Pset_New\.A of IfcWall/);
});
