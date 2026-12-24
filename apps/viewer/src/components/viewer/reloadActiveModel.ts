/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reload-to-apply for the load-time geometry settings (Merge Multilayer Walls,
 * issue #540, and the Fast/Exact mode). Both only take effect on a re-load, so
 * the active model is re-loaded IN PLACE from the File its record retains
 * (`sourceFile`, set at load time); `loadFile` re-snapshots the settings and
 * re-tessellates.
 */

import { useViewerStore } from '@/store';

export async function reloadActiveModelInPlace(
  loadFile: (file: File, onReplaced: () => void) => Promise<void>,
  /** The active model was opened by reference from the processing server. */
  onServerProcessed: () => void,
  file = useViewerStore.getState().getActiveModel()?.sourceFile,
): Promise<void> {
  const { mergeLayersPendingReload, geometryModePendingReload, getActiveModel } = useViewerStore.getState();
  const model = getActiveModel();
  // The loader snapshots both settings. A change during the reload can raise a fresh prompt.
  if (file || model?.processedModel) useViewerStore.setState({ mergeLayersPendingReload: false, geometryModePendingReload: false });
  if (file) {
    let replaced = false;
    try {
      await loadFile(file, () => { replaced = true; });
    } catch (err) {
      console.error('[geometry-settings-reload] loadFile threw:', err);
    }
    // The model is still open without the new settings, so the offer to load it again comes back (#14927).
    if (!replaced && useViewerStore.getState().activeModelId === model?.id) useViewerStore.setState((now) => ({
      mergeLayersPendingReload: mergeLayersPendingReload || now.mergeLayersPendingReload,
      geometryModePendingReload: geometryModePendingReload || now.geometryModePendingReload,
    }));
  } else if (model?.processedModel) {
    // The server made this geometry and no source bytes are here to re-tessellate, so the
    // setting cannot change it. A page reload would drop a model a host opened in code.
    onServerProcessed();
  } else if (typeof window !== 'undefined') {
    // No retained File (e.g. a blank/new model): fall back to a full reload; the setting is persisted. The
    // browser asks when unexported edits would go, and whoever stays keeps the offer to reload.
    console.warn('[geometry-settings-reload] no active sourceFile — falling back to window.location.reload()');
    window.location.reload();
  }
}
