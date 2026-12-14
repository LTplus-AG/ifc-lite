// SPDX-License-Identifier: MPL-2.0
import { useViewerStore } from '@/store';
import type { NativeCompositionHost } from '@/services/coordination-loader.js';
import { maxLayers } from './pair.js';
import { files } from './session.js';

// Stored layers do not include native edits. A primary reset discards the whole scene.
function requireCleanScene() {
  const state = useViewerStore.getState();
  if (state.collabSession) {
    const baseline = state.collabDraftBaseline;
    const current = state.collabSession.captureDocState();
    if (!baseline || baseline.length !== current.length || !baseline.every((byte, i) => byte === current[i])) {
      throw new Error('Resolve pending collaboration edits before replacing the product.');
    }
  }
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
  onPrimaryReset?: () => void,
) {
  if (target.length > maxLayers) throw new Error('Product stack full. Reopen the saved snapshot to continue.');
  requireCleanScene();
  // A property can still change while the loader reads the replacement.
  const beforePrimaryReset = () => {
    requireCleanScene();
    guard();
  };
  return revert
    ? host.loadFederatedIfcx(files(target), beforePrimaryReset, undefined, false, { requireIdle: true, onPrimaryReset })
    : host.addIfcxOverlays(files(target.slice(-1)), { beforePrimaryReset, requireIdle: true, onPrimaryReset, offerRetry: false });
}

// A pending replacement can still expose the old store and selection. Keep
// the last committed snapshot without attempting to supersede that load.
export function productRecovery(canRestore: boolean, unchanged: boolean) {
  const state = useViewerStore.getState();
  if (state.loading) return 'retain';
  if (canRestore && !state.models.size && !state.ifcDataStore) return 'restore';
  return unchanged ? 'none' : 'retain';
}
