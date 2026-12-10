/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { useViewerStore } from '@/store';
import { seedModelingSession, UPPER_STOREY } from '@/test/modeling-session-fixture';
import { getCommandRuntime } from '@/lib/commands/modeling/runtime';

it('#13037 a pending wall command survives a layout change but another command is cancelled on a storey change', async () => {
  const previous = useViewerStore.getState();
  try {
    await seedModelingSession();
    const viewer = useViewerStore.getState();
    assert.ok(viewer.enterModelWorkspace());
    const wall = viewer.startCommand('wall.place');
    assert.ok(wall instanceof Promise, 'the wall command is pending on its first use');
    assert.equal(getCommandRuntime().command, null);
    viewer.setModelLayout('3d');
    await wall;
    assert.equal(useViewerStore.getState().modelLayout, '3d');
    assert.equal(getCommandRuntime().command?.id, 'wall.place');

    const mirror = viewer.startCommand('element.mirror');
    assert.ok(mirror instanceof Promise, 'mirror has a separate lazy command module');
    viewer.setSessionStorey(UPPER_STOREY);
    await mirror;
    assert.equal(getCommandRuntime().command, null);
    assert.equal(useViewerStore.getState().activeTool, 'select');
    assert.equal(useViewerStore.getState().session?.storeyId, UPPER_STOREY);
  } finally {
    useViewerStore.getState().exitModelWorkspace();
    useViewerStore.setState(previous, true);
  }
});
