/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot cancellation regression test for `launchModelCommand`: if a user
 * switches to another tool (such as `measure`) while `builtin-resolvers` is
 * still loading asynchronously, the deferred command launch must be cancelled
 * instead of replacing the newly selected tool.
 *
 * Kept in its own test file so Node runs it in a fresh module graph before
 * `builtin-resolvers.ts` has been imported. Imports only pre-existing `main`
 * modules at top level for revert-oracle compatibility.
 */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { useViewerStore } from '@/store';
import { seedModelingSession } from '@/test/modeling-session-fixture';
import { launchModelCommand } from './keys-workspace.js';
import * as registry from './registry.js';

const initialState = useViewerStore.getState();

afterEach(() => {
  useViewerStore.getState().exitModelWorkspace();
  useViewerStore.setState(initialState, true);
});

describe('cold-boot launchModelCommand cancels on tool switch', () => {
  it('does not replace Measure if the user switches tools while builtin-resolvers loads', async () => {
    const hasResolver = (registry as { hasWorkplaneResolver?: () => boolean }).hasWorkplaneResolver;
    if (hasResolver) {
      assert.equal(hasResolver(), false, 'test must start before builtin-resolvers is imported');
    }

    await seedModelingSession();
    const viewer = useViewerStore.getState();
    assert.equal(viewer.enterModelWorkspace(), true);

    assert.equal(launchModelCommand('wall.place'), true);
    // User switches to Measure before the async builtin-resolvers import settles.
    useViewerStore.getState().setActiveTool('measure');

    // Wait for the dynamic import and any queued microtasks/timers to settle.
    await import('./builtin-resolvers.js');
    await new Promise((resolve) => setTimeout(resolve, 30));

    const latest = useViewerStore.getState();
    assert.equal(latest.activeTool, 'measure', 'deferred wall.place must not replace Measure');
    assert.equal(latest.session?.activeCommandId, null, 'deferred wall.place must stay cancelled');
  });
});
