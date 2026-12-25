/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot workplane-resolver regression test: entering the Model workspace
 * and launching `wall.place` (directly via `launchModelCommand` or via
 * `startBlankModel`) must succeed on the first call even when
 * `builtin-resolvers.ts` has not been imported yet.
 *
 * Imports only modules that exist on `main` at top level for revert-oracle
 * compatibility.
 */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { seedModelingSession } from '@/test/modeling-session-fixture';
import { fixtureModel } from '@/test/store-fixture';
import { startBlankModel } from '@/hooks/startBlankModel';
import { retryWebGPU } from '@/hooks/useWebGPU';
import { launchModelCommand } from './keys-workspace.js';
import { loadEditCommand } from './lazy-edit-commands.js';
import * as registry from './registry.js';

const initialState = useViewerStore.getState();

afterEach(() => {
  useViewerStore.getState().exitModelWorkspace();
  useViewerStore.setState(initialState, true);
});

async function waitForActiveCommand(commandId: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (useViewerStore.getState().session?.activeCommandId === commandId) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('cold-boot workplane resolver for launchModelCommand and startBlankModel', () => {
  it('launches wall.place on first call after enterModelWorkspace before builtin-resolvers loads', async () => {
    const hasResolver = (registry as { hasWorkplaneResolver?: () => boolean }).hasWorkplaneResolver;
    if (hasResolver) {
      assert.equal(hasResolver(), false, 'test must start before builtin-resolvers is imported');
    }

    await seedModelingSession();
    const viewer = useViewerStore.getState();
    assert.equal(viewer.enterModelWorkspace(), true);

    // Immediate launch before async builtin-resolvers import settles.
    assert.equal(launchModelCommand('wall.place'), true, 'first launchModelCommand call must not be refused while workplane resolver loads');
    await loadEditCommand('wall.place');
    await waitForActiveCommand('wall.place');

    assert.equal(useViewerStore.getState().session?.activeCommandId, 'wall.place');
    if (hasResolver) assert.equal(hasResolver(), true);
  });

  it('startBlankModel enters Model workspace and starts wall.place on first call', async () => {
    const prevGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
    const prevSecure = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
    Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: async () => ({}) } });
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    try {
      const gpuStatus = await retryWebGPU();
      assert.equal(gpuStatus.supported, true);

      const loadFile = async (file: File, target?: { kind?: string; modelId?: string }) => {
        const modelId = target?.modelId ?? 'blank-model';
        const dataStore = await new IfcParser().parseColumnar(await file.arrayBuffer());
        const model = {
          ...fixtureModel(modelId, { idOffset: 0 }),
          name: file.name,
          ifcDataStore: dataStore,
          loadState: 'complete' as const,
        };
        useViewerStore.setState({
          models: new Map([[modelId, model]]),
          activeModelId: modelId,
          ifcDataStore: dataStore,
          loading: false,
        });
      };

      const askBeforeReplacing: Parameters<typeof startBlankModel>[1] = async (_files, proceed) => {
        await proceed({ beforePrimaryReset: () => {}, onPrimaryReset: () => {} });
        return true;
      };

      await startBlankModel(
        loadFile as Parameters<typeof startBlankModel>[0],
        askBeforeReplacing,
      );
      await waitForActiveCommand('wall.place');

      const state = useViewerStore.getState();
      assert.equal(state.workspaceMode, 'model');
      assert.equal(state.session?.activeCommandId, 'wall.place');
    } finally {
      if (prevGpu) Object.defineProperty(navigator, 'gpu', prevGpu);
      else Reflect.deleteProperty(navigator, 'gpu');
      if (prevSecure) Object.defineProperty(window, 'isSecureContext', prevSecure);
      else Reflect.deleteProperty(window, 'isSecureContext');
    }
  });
});
