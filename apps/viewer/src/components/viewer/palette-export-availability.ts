/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore, type ViewerState } from '@/store';
import { selectHasModel } from '@/hooks/model-presence';
import { collectChangedModels, hasChangesToReview } from '@/lib/export/model-changes';
import { hasRetainedGeometryModel, hasRetainedShapeOnlyModel,
  RETAINED_EXACT_ONLY_REASON, RETAINED_SHAPE_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { listIonExportModels } from './export-model-selection';
import type { RegisteredExportCommand } from './toolbar/export-commands';
import type { PaletteAvailability } from './palette-availability';

function sameModelSources(previous: ViewerState['models'], current: ViewerState['models']): boolean {
  if (previous.size !== current.size) return false;
  for (const [id, model] of previous) {
    const live = current.get(id);
    if (!live || live.loadedAt !== model.loadedAt || live.ifcDataStore !== model.ifcDataStore || live.sourceFile !== model.sourceFile) return false;
  }
  return true;
}

/** Recheck the export registry's prerequisites before palette telemetry/recents (#8947).
 * Format-specific configuration remains in the existing runner and dialogs. */
export function paletteExportAvailability(command: RegisteredExportCommand,
  activationContext?: Pick<ViewerState, 'activeModelId' | 'ifcDataStore' | 'models'>): PaletteAvailability {
  const s = useViewerStore.getState();
  const disabled = (reasonKey: Extract<PaletteAvailability, { status: 'disabled' }>['reasonKey']): PaletteAvailability =>
    ({ status: 'disabled', reasonKey });
  // A deferred row retains its render's runner. Guard captured inputs for
  // direct downloads. Dialogs resolve their inputs live, so cache and render
  // bookkeeping for the same loaded sources can continue during activation.
  if (activationContext && (activationContext.activeModelId !== s.activeModelId
    || activationContext.ifcDataStore !== s.ifcDataStore
    || (activationContext.models !== s.models
      && (command.kind !== 'dialog' || !sameModelSources(activationContext.models, s.models))))) {
    return disabled('commandPalette.export.unavailable');
  }
  if (hasUnboundedStreamingModel(s.models) && command.id !== 'screenshot') {
    return disabled(UNBOUNDED_READ_ONLY_REASON);
  }
  if (hasRetainedShapeOnlyModel(s.models) && ['glb', 'kmz', 'ion', 'usd', '3dm'].includes(command.id)) {
    return disabled(RETAINED_SHAPE_ONLY_REASON);
  }
  if (hasRetainedGeometryModel(s.models) && ['usd', '3dm', 'energy', 'ion'].includes(command.id)) {
    return disabled(RETAINED_EXACT_ONLY_REASON);
  }
  if (command.id === 'ion') return listIonExportModels(s.models, s.ifcDataStore).length > 0
    ? { status: 'available' } : disabled('ionUpload.noModel');
  if (command.requires === 'dataStore' && !s.ifcDataStore) return disabled('commandPalette.availability.ifc');
  if (command.id === 'csv' && !(s.ifcDataStore && s.ifcDataStore.source.byteLength > 0)) {
    return disabled('commandPalette.availability.ifc');
  }
  if (command.requires === 'changes' && !hasChangesToReview(collectChangedModels(s), s)) {
    return disabled('commandPalette.export.unavailable');
  }
  if (command.requires === 'model' && !selectHasModel(s)) {
    return disabled('commandPalette.availability.model');
  }
  return { status: 'available' };
}
