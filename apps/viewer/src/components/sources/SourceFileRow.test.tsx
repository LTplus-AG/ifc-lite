/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A source file row: each control does its own job, once (#13381). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { cleanup, click, press, render } from '@/test/render.js';
import { SourceFileRow } from './SourceFileRow.js';
import { LoadMoreRow, SourceEntityList } from './SourceEntityList.js';
import { Folder } from 'lucide-react';

afterEach(cleanup);

it('toggles once per click or Space, and keeps the favourite and sync actions apart', () => {
  const calls: string[] = [];
  const ui = render(<ul><SourceFileRow file={{ id: 'f', name: 'tower.ifc', containerId: 'c', currentRevisionId: 'r1' }} selected={false}
    onToggle={() => calls.push('toggle')} loadedModelNames={['tower']} syncingFile={false} onSyncLoadedFile={() => calls.push('sync')}
    downloadedStatus="loaded-current" favourited onToggleFavourite={() => calls.push('favourite')} /></ul>);
  const box = ui.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  click(box);
  press(box, ' ');
  const star = ui.querySelector('button[aria-pressed="true"]')!;
  assert.match(star.getAttribute('aria-label')!, /tower\.ifc/);
  click(star);
  click(ui.querySelector('button[aria-label]:not([aria-pressed])')!);
  assert.deepEqual(calls, ['toggle', 'toggle', 'favourite', 'sync']);
});

it('opens an entry and loads more without submitting a host form', () => {
  const calls: string[] = [];
  const ui = render(<form onSubmit={(event) => { event.preventDefault(); calls.push('submit'); }}>
    <SourceEntityList loading={false} items={[{ id: 'a', name: 'Area A' }]} icon={Folder} emptyLabel="" onSelect={(item) => calls.push(item.name)} />
    <LoadMoreRow hasMore loading={false} label="More" onLoadMore={() => calls.push('more')} />
  </form>);
  for (const button of ui.querySelectorAll('button')) click(button);
  assert.deepEqual(calls, ['Area A', 'more']);
});
