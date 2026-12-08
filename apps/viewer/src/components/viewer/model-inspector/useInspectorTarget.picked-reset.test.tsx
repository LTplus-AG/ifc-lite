/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12305: the inspector's hand-picked Defaults/Selection tab is dropped when
 * the selection or the running command changes. That reset ran in an effect,
 * so the first commit after the change still showed the old pick.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { cleanup, renderCommits, settle } from '@/test/render.js';
import { MESH_WALL, ROTATED_BEAM, seedModelingSession } from '@/test/modeling-session-fixture';
import '@/lib/commands/modeling/builtin';
import { useInspectorTarget, type InspectorTarget } from './useInspectorTarget';

const seen: { target: InspectorTarget | null } = { target: null };
function Probe() {
  seen.target = useInspectorTarget();
  return <output>{`${seen.target.mode}|both:${seen.target.both}`}</output>;
}
const read = (container: HTMLElement) => container.querySelector('output')?.textContent;

beforeEach(async () => {
  await seedModelingSession();
  useViewerStore.getState().enterModelWorkspace();
});
afterEach(() => { cleanup(); useViewerStore.getState().exitModelWorkspace(); });

/** A running wall command with a wall selected, and the user's pick set to "Selection". */
async function pickSelection() {
  const ui = renderCommits(<Probe />, read);
  await settle();
  act(() => useViewerStore.getState().startCommand('wall.place'));
  act(() => useViewerStore.getState().setSelectedEntityId(MESH_WALL));
  await settle();
  assert.equal(read(ui.container), 'defaults|both:true', 'a running command puts Defaults first');
  act(() => seen.target!.setMode('selection'));
  assert.equal(read(ui.container), 'selection|both:true');
  return ui;
}

it('#12305 useInspectorTarget drops the picked tab on the first commit after the selection changes', async () => {
  const ui = await pickSelection();
  assert.equal(ui.during(() => useViewerStore.getState().setSelectedEntityId(ROTATED_BEAM))[0], 'defaults|both:true');
  await settle();
});

it('#12305 useInspectorTarget drops the picked tab on the first commit after the running command changes', async () => {
  const ui = await pickSelection();
  const next = ui.during(() => {
    useViewerStore.getState().endCommand('cancel');
    useViewerStore.getState().startCommand('beam.place');
  });
  assert.equal(next[0], 'defaults|both:true');
  await settle();
});
