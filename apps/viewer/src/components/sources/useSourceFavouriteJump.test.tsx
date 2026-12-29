/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A favourited folder missing from the pages loaded so far is only treated as
 * gone once the folder listing is complete. The jump must therefore react when
 * the listing becomes complete, even if nothing else it reads changed (#13381).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { SourceContainer, SourceFile, SourceProject } from '@ifc-lite/plugin-api';
import type { SourceFavourite } from '@/lib/sources/favourites';
import { cleanup, renderCommits } from '@/test/render.js';
import { useSourceFavouriteJump } from './useSourceFavouriteJump';

afterEach(cleanup);

const target: SourceFavourite = {
  providerId: 'fixture', kind: 'folder',
  projectId: 'p1', projectName: 'Project', fileAreaId: 'area', fileAreaName: 'Area',
  containerId: 'archived', containerName: 'Archived', identityId: null, addedAt: 0,
};
const project: SourceProject = { id: 'p1', name: 'Project' };
const area: SourceContainer = { id: 'area', name: 'Area' };
const folders: readonly SourceContainer[] = [{ id: 'other', name: 'Other', parentId: 'area' }];
const files: readonly SourceFile[] = [];
const ignore = () => {};

test('#13381 a folder favourite opens once the folder listing turns out to be complete', () => {
  const opened: SourceContainer[] = [];
  const selectContainer = (container: SourceContainer) => { opened.push(container); };
  function Jump({ foldersHaveMore }: { foldersHaveMore: boolean }) {
    useSourceFavouriteJump({
      target, selectedProject: project, selectedFileArea: area, selectedContainer: area,
      sortedFolders: folders, allFiles: files, loadingFolders: false, loadingFiles: false,
      filesHaveMore: false, foldersHaveMore,
      enterFileArea: ignore, selectContainer, toggleFile: ignore, renameFavourite: ignore,
    });
    return null;
  }

  const ui = renderCommits(<Jump foldersHaveMore />, () => null);
  assert.deepEqual(opened, [], 'an unlisted folder may be on a later page, so the jump waits');

  ui.rerender(<Jump foldersHaveMore={false} />);
  assert.deepEqual(opened, [{ id: 'archived', name: 'Archived', parentId: 'area' }]);

  ui.rerender(<Jump foldersHaveMore />);
  ui.rerender(<Jump foldersHaveMore={false} />);
  assert.equal(opened.length, 1, 'a finished jump never runs again');
});
