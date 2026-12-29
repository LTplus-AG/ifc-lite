/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { WorkspacePanelId } from './registry';
import type { ComponentType } from 'react';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { ensureDefinitionLibraryRuntime } from '@/lib/validation/definition-library.entry';

export type PanelModule = { default: ComponentType<{ onClose: () => void }> };
export type DeferredPanelLoader = (() => Promise<PanelModule>) & { peek?: () => PanelModule | undefined };

function cachedPanel(importModule: () => Promise<PanelModule>): DeferredPanelLoader {
  let loaded: PanelModule | undefined;
  let pending: Promise<PanelModule> | undefined;
  const load = () => pending ??= importModule().then(
    module => { loaded = module; return module; },
    (error: unknown) => { pending = undefined; throw error; },
  );
  // A tour preload or an earlier mount must not flash a loading shell on reopen.
  load.peek = () => loaded;
  return load;
}

function cachedAuthoringPanel(importModule: () => Promise<PanelModule>): DeferredPanelLoader {
  return cachedPanel(() => Promise.all([importModule(), ensureMutationAuthoringRuntime()]).then(([module]) => module));
}

// Shared cached factories: tours and every host observe the same ready module.
export const loadBcfPanel = cachedPanel(() => import('@/components/viewer/BCFPanel').then(module => ({ default: module.BCFPanel })));
export const loadValidationPanel = cachedAuthoringPanel(() => Promise.all([
  import('@/components/viewer/validation/ValidationPanel'),
  ensureDefinitionLibraryRuntime(),
]).then(([module]) => ({ default: module.ValidationPanel })));
export const loadLensPanel = cachedPanel(() => import('@/components/viewer/LensPanel').then(module => ({ default: module.LensPanel })));
export const loadGanttPanel = cachedPanel(() => import('@/components/viewer/schedule/GanttPanel').then(module => ({ default: module.GanttPanel })));
export const loadListPanel = cachedPanel(() => import('@/components/viewer/lists/ListPanel').then(module => ({ default: module.ListPanel })));
export const loadExtensionsPanel = cachedPanel(() =>
  import('@/components/extensions/ExtensionsPanel').then((module) => ({ default: module.ExtensionsPanel })),
);

export const loadRenderPanel = cachedPanel(() => import('@/components/viewer/RenderPanel').then(module => ({ default: module.RenderPanel })));
export const loadRoomPanel = cachedAuthoringPanel(() => import('@/components/viewer/RoomPanel').then(module => ({ default: module.RoomPanel })));
export const loadChangesPanel = cachedAuthoringPanel(() => import('@/components/viewer/ChangesPanel').then(module => ({ default: module.ChangesPanel })));
export const loadChangeSetPanel = cachedAuthoringPanel(() => import('@/components/viewer/change-sets/ChangeSetPanel').then(module => ({ default: module.ChangeSetPanel })));
export const loadPlacementPanel = cachedAuthoringPanel(() => import('@/components/viewer/placement/PlacementPanel').then(module => ({ default: module.PlacementPanel })));
// Its Location, Placement and Layers tabs all edit the georeference.
export const loadSitePanel = cachedAuthoringPanel(() => import('@/components/viewer/site-workspace/SiteWorkspacePanel').then(module => ({ default: module.SiteWorkspacePanel })));
export const loadModelInspectorPanel = cachedAuthoringPanel(() => import('@/components/viewer/model-inspector/ModelInspectorPanel').then(module => ({ default: module.ModelInspectorPanel })));
export const loadZonesPanel = cachedAuthoringPanel(() => import('@/components/viewer/ZonesPanel').then(module => ({ default: module.ZonesPanel })));
export const loadCostPanel = cachedAuthoringPanel(() => import('@/components/viewer/CostPanel').then(module => ({ default: module.CostPanel })));
export const loadMeasurementsPanel = cachedPanel(() => import('@/components/viewer/MeasurementsPanel').then(module => ({ default: module.MeasurementsPanel })));

export async function preloadDeferredPanel(id: WorkspacePanelId): Promise<void> {
  switch (id) {
    case 'bcf': await loadBcfPanel(); break;
    case 'validation': await loadValidationPanel(); break;
    case 'lens': await loadLensPanel(); break;
    case 'gantt': await loadGanttPanel(); break;
    case 'lists': await loadListPanel(); break;
    case 'render': await loadRenderPanel(); break;
    case 'extensions': await loadExtensionsPanel(); break;
    case 'collab': await loadRoomPanel(); break;
    case 'changes': await loadChangesPanel(); break;
    case 'changeSets': await loadChangeSetPanel(); break;
    case 'placement': await loadPlacementPanel(); break;
    case 'site': await loadSitePanel(); break;
    case 'model': await loadModelInspectorPanel(); break;
    case 'zones': await loadZonesPanel(); break;
    case 'cost': await loadCostPanel(); break;
    case 'measurements': await loadMeasurementsPanel(); break;
  }
}
