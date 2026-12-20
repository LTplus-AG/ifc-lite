/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Every folder in the tree can be a favourite, however deep it sits (#13381). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { cleanup, click, render } from '@/test/render.js';
import { SourceFolderTree } from './SourceFolderTree.js';

afterEach(cleanup);

const containers = [
  { id: 'root', name: 'Files' },
  { id: 'a', name: 'Architecture', parentId: 'root' },
  { id: 'b', name: 'Level one', parentId: 'a' },
  { id: 'c', name: 'Facade', parentId: 'b' },
];

it('shows and toggles the star on nested folders', () => {
  const toggled: string[] = [];
  // Selecting the deepest folder opens its ancestors.
  const ui = render(<SourceFolderTree containers={containers} rootId="root" selectedId="c" onSelect={() => assert.fail('a star press must not select')}
    isFavourite={(id) => id === 'c'} onToggleFavourite={(container) => toggled.push(container.id)} />);
  const stars = [...ui.querySelectorAll('button[aria-pressed]')];
  assert.deepEqual(stars.map((star) => star.getAttribute('aria-pressed')), ['false', 'false', 'true']);
  for (const star of stars) click(star);
  assert.deepEqual(toggled, ['a', 'b', 'c']);
});

it('shows no stars at any depth outside a favouritable context', () => {
  const ui = render(<SourceFolderTree containers={containers} rootId="root" selectedId="c" onSelect={() => {}} />);
  assert.match(ui.textContent!, /Facade/);
  assert.equal(ui.querySelectorAll('button[aria-pressed]').length, 0);
});
