// SPDX-License-Identifier: MPL-2.0
import { useViewerStore } from '@/store';
import type { NativeCompositionHost } from '@/services/coordination-loader.js';
import { files } from './session.js';

// Stored layers do not include native edits. A primary reset discards the whole scene.
function requireCleanScene() {
  const state = useViewerStore.getState();
  if (state.dirtyModels.size || [...state.undoStacks.values()].some(stack => stack.length)
      || [...state.models.keys()].some(id => state.hasChanges(id))) {
    throw new Error('Save or undo pending viewer edits before replacing the product.');
  }
}

export async function installProductLayers(
  host: NativeCompositionHost,
  target: string[],
  revert: boolean,
  guard: () => void,
) {
  requireCleanScene();
  // A property can still change while the loader reads the replacement.
  const beforePrimaryReset = () => {
    requireCleanScene();
    guard();
  };
  return revert
    ? host.loadFederatedIfcx(files(target), beforePrimaryReset, undefined, false)
    : host.addIfcxOverlays(files(target.slice(-1)), { beforePrimaryReset, offerRetry: false });
}
