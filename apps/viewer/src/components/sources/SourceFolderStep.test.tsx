/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { cleanup, render } from '@/test/render.js';
import { SourceFolderStep } from './SourceFolderStep.js';

afterEach(cleanup);

function catalog(gateEmptyFolders: boolean) {
  const area = { id: 'area', name: 'Files' };
  let reads = 0;
  const sortedFolders = [
    { id: 'work', name: 'Work', get parentId() { reads++; return area.id; } },
    { id: 'a', name: 'North', parentId: 'work' },
    { id: 'b', name: 'South', parentId: 'work' },
    { id: 'empty', name: 'Empty', parentId: area.id },
    { id: 'cycle', name: 'Cycle', parentId: 'cycle' },
  ];
  const allFiles = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i), name: `${i}.ifc`, currentRevisionId: 'r1',
    containerId: i === 0 ? 'cycle' : i % 2 ? 'a' : 'b',
  }));
  const noop = () => {};
  const ui = render(<SourceFolderStep
    providerName="fixture" selectedProject={null} selectedFileArea={area} selectedContainer={area}
    onSelectContainer={noop} sortedFolders={sortedFolders} favouriteFolders={[]} allFiles={allFiles}
    gateEmptyFolders={gateEmptyFolders} loadingFolders={false} loadingFiles={false}
    sortedFiles={[]} selectedFiles={new Map()} onToggleFile={noop} downloadedRecords={new Map()}
    loadedModelNamesByFileId={new Map()} syncingFileIds={new Set()} syncStatesByFileId={new Map()}
    onSyncLoadedFile={noop} downloadStates={new Map()} busy={false} onLoad={noop}
    foldersHaveMore={false} onLoadMoreFolders={noop} filesHaveMore={false} onLoadMoreFiles={noop}
    loadingMore={false} searchEnabled={false} searchQuery="" searchActive={false}
    onSearchQueryChange={noop} onSearchSubmit={noop} onSearchClear={noop}
    isFolderFavourite={() => false} onToggleFolderFavourite={noop}
    isFileFavourite={() => false} onToggleFileFavourite={noop}
  />);
  const buttons = [...ui.querySelectorAll('button')];
  const disabled = (name: string) => buttons.filter(button => button.textContent === name).map(b => b.disabled);
  return { reads, disabled };
}

it('marks shared ancestors once for the tree and subfolder buttons (#15259)', () => {
  const { reads, disabled } = catalog(true);
  assert.deepEqual(disabled('Work'), [false, false]);
  assert.deepEqual(disabled('Empty'), [true, true]);
  // The tree and child list also read parentId, independently of file count.
  assert.ok(reads < 20, `read the shared parent ${reads} times`);
});

it('keeps apparently empty folders selectable in a partial catalog (#15259)', () => {
  assert.deepEqual(catalog(false).disabled('Empty'), [false, false]);
});
