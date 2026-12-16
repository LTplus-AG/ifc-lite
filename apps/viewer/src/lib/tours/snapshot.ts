/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tour snapshot/restore: cheap UI-only state captured at tour start.
 *
 * The contract (adjudicated in the tour-system review):
 * - Finish restores everything EXCEPT the tour's `keepOnFinish` fields, so a
 *   tour's visible outcome can survive. Abort restores everything.
 * - When the loaded model set changed during the run (demo load, user open),
 *   camera and selection are NOT restored from the snapshot - stale poses
 *   and refs onto a different model are worse than fresh framing. Transient
 *   view state (selection, storey isolation) is cleared to defaults instead.
 * - Cross-file workspace prefs (sidebar order/hidden set, float layout,
 *   section cap style) are never captured; the tour does not own them.
 */

import type { ViewerState } from '@/store';
import { activeBottomPanel, bottomPanelFlags } from '@/lib/panels/bottom-panels';
import { releaseOwnedVisibility } from '@/lib/visibility/ownership';
import { savedClashListOnly } from '@/store/slices/clashSlice';
import type { UiSnapshot, UiSnapshotKey, ViewerStoreApi } from './types';

export function captureUiSnapshot(store: ViewerStoreApi): UiSnapshot {
  const s = store.getState();
  return {
    sidebarMode: s.sidebarMode,
    openSidePanel: s.bcfPanelVisible ? 'bcf'
      : s.idsPanelVisible ? 'validation'
      : s.lensPanelVisible ? 'lens'
      : s.clashPanelVisible ? 'clash'
      : s.comparePanelVisible ? 'compare'
      : s.extensionsPanelVisible ? 'extensions'
      : null,
    leftPanelCollapsed: s.leftPanelCollapsed,
    rightPanelCollapsed: s.rightPanelCollapsed,
    bottomPanel: activeBottomPanel(s),
    activeTool: s.activeTool,
    editEnabled: s.editEnabled,
    propertiesActiveTab: s.propertiesActiveTab,
    selection: {
      selectedEntityId: s.selectedEntityId,
      selectedEntityIds: [...s.selectedEntityIds],
      selectedEntity: s.selectedEntity,
      selectedEntitiesSet: [...s.selectedEntitiesSet],
      selectedEntities: [...s.selectedEntities],
      selectedModelId: s.selectedModelId,
      chartOwned: s.chartSelectionRevision != null
        && s.chartSelectionRevision === s.selectionRevision,
      chartSlice: s.chartSlice ? [...s.chartSlice] : null,
      chartSliceSource: s.chartSliceSource,
      chartSliceBuckets: s.chartSliceBuckets?.map((bucket) => ({
        ...bucket,
        ids: [...bucket.ids],
      })) ?? null,
      chartVisibilityOwned: s.chartSelectionRevision === s.selectionRevision
        && s.chartVisibilityOwned
        ? { channel: s.chartVisibilityOwned.channel, ids: [...s.chartVisibilityOwned.ids] }
        : null,
    },
    activeStorey: s.activeStorey,
    selectedStoreys: [...s.selectedStoreys],
    sectionPlane: {
      axis: s.sectionPlane.axis,
      position: s.sectionPlane.position,
      enabled: s.sectionPlane.enabled,
      parked: s.sectionPlane.parked === true, // a cut left in the Section tool (#4910)
      flipped: s.sectionPlane.flipped,
      custom: s.sectionPlane.custom ? structuredClone(s.sectionPlane.custom) : undefined,
    },
    activeLensId: s.activeLensId,
    ribbonTab: s.ribbonTab,
    ribbonCollapsed: s.ribbonCollapsed,
    clashListOnly: s.clashListOnly,
    clashOpenSection: s.clashOpenSection,
    camera: s.cameraCallbacks.getViewpoint?.() ?? null,
    modelIdsAtStart: [...s.models.keys()],
  };
}

function modelSetChanged(snapshot: UiSnapshot, state: ViewerState): boolean {
  const current = new Set(state.models.keys());
  if (current.size !== snapshot.modelIdsAtStart.length) return true;
  return snapshot.modelIdsAtStart.some((id) => !current.has(id));
}

export function restoreUiSnapshot(
  store: ViewerStoreApi,
  snapshot: UiSnapshot,
  keepOnFinish: readonly UiSnapshotKey[] = [],
): void {
  const keep = new Set(keepOnFinish);
  const s = store.getState();
  const modelsChanged = modelSetChanged(snapshot, s);

  // Panels first: showWorkspacePanel is the single sanctioned transition (it
  // re-docks floats/pop-outs and the exclusivity subscription tracks it).
  if (!keep.has('openSidePanel')) {
    s.showWorkspacePanel(snapshot.openSidePanel ?? 'properties', 'programmatic');
  }
  if (!keep.has('bottomPanel')) {
    if (snapshot.bottomPanel) {
      s.showWorkspacePanel(snapshot.bottomPanel, 'programmatic');
    } else {
      store.setState(bottomPanelFlags(null));
    }
  }

  // Tool, then editEnabled explicitly - setActiveTool auto-flips it.
  if (!keep.has('activeTool')) {
    s.setActiveTool(snapshot.activeTool, 'programmatic');
    s.setEditEnabled(snapshot.editEnabled);
  }

  // Selection + storey isolation: restore when the model set is unchanged,
  // otherwise clear both channels (stale refs must never be applied).
  if (!keep.has('selection')) {
    if (modelsChanged) {
      const current = store.getState();
      releaseOwnedVisibility(current, current.chartVisibilityOwned);
      store.setState({
        selectedEntityId: null,
        selectedEntityIds: new Set<number>(),
        selectedEntity: null,
        selectedEntitiesSet: new Set<string>(),
        selectedEntities: [],
        selectedModelId: null,
        selectedStoreys: new Set<number>(),
        activeStorey: null,
        selectionRevision: store.getState().selectionRevision + 1,
        chartSlice: null,
        chartSliceSource: null,
        chartSliceBuckets: null,
        chartSelectionRevision: null,
        chartVisibilityOwned: null,
        chartVisibilityRevision: null,
      });
    } else {
      const capturedChartOwned = snapshot.selection.chartOwned
        && snapshot.selection.chartSlice !== null
        && snapshot.selection.chartSliceSource !== null
        && snapshot.selection.chartSliceBuckets !== null;
      const capturedChartVisibility = capturedChartOwned
        ? snapshot.selection.chartVisibilityOwned
        : null;
      if (!capturedChartVisibility) {
        const current = store.getState();
        releaseOwnedVisibility(current, current.chartVisibilityOwned);
      }
      store.setState((state) => {
        const selectionRevision = state.selectionRevision + 1;
        return {
          selectedEntityId: snapshot.selection.selectedEntityId,
          selectedEntityIds: new Set(snapshot.selection.selectedEntityIds),
          selectedEntity: snapshot.selection.selectedEntity,
          selectedEntitiesSet: new Set(snapshot.selection.selectedEntitiesSet),
          selectedEntities: [...snapshot.selection.selectedEntities],
          selectedModelId: snapshot.selection.selectedModelId,
          selectedStoreys: new Set(snapshot.selectedStoreys),
          activeStorey: snapshot.activeStorey,
          selectionRevision,
          ...(capturedChartOwned
            ? {
                chartSlice: new Set(snapshot.selection.chartSlice ?? []),
                chartSliceSource: snapshot.selection.chartSliceSource,
                chartSliceBuckets: snapshot.selection.chartSliceBuckets?.map((bucket) => ({
                  ...bucket,
                  ids: [...bucket.ids],
                })) ?? null,
                chartSelectionRevision: selectionRevision,
                ...(capturedChartVisibility
                  ? {
                      isolatedEntities: capturedChartVisibility.channel === 'isolate'
                        ? new Set(capturedChartVisibility.ids)
                        : null,
                      ghostExceptEntities: capturedChartVisibility.channel === 'ghost'
                        ? new Set(capturedChartVisibility.ids)
                        : null,
                      ...(capturedChartVisibility.channel === 'isolate'
                        ? { hiddenEntities: new Set<number>() }
                        : {}),
                      idsFocusVisibilityOwned: null,
                      clashVisibilityOwned: null,
                      basketVisibilityOwned: null,
                      chartVisibilityOwned: {
                        channel: capturedChartVisibility.channel,
                        ids: new Set(capturedChartVisibility.ids),
                      },
                      chartVisibilityRevision: state.visibilityRevision + 1,
                    }
                  : {
                      chartVisibilityOwned: null,
                      // The captured chart selection had no live visibility
                      // claim (for example, an IDS isolation replaced it).
                      // Keep the remount guard closed so restoring the logical
                      // slice cannot overwrite that foreign presentation.
                      chartVisibilityRevision: null,
                    }),
              }
            : {
                chartSlice: null,
                chartSliceSource: null,
                chartSliceBuckets: null,
                chartSelectionRevision: null,
                chartVisibilityOwned: null,
                chartVisibilityRevision: null,
              }),
        };
      });
    }
  }

  // Section plane: merge the model-relative fields (including a face-picked
  // custom plane) over current state, preserving the user's persisted cap
  // appearance prefs.
  if (!keep.has('sectionPlane')) {
    store.setState({
      sectionPlane: {
        ...store.getState().sectionPlane,
        axis: snapshot.sectionPlane.axis,
        position: snapshot.sectionPlane.position,
        enabled: snapshot.sectionPlane.enabled,
        parked: snapshot.sectionPlane.parked,
        flipped: snapshot.sectionPlane.flipped,
        custom: snapshot.sectionPlane.custom,
      },
    });
  }

  if (!keep.has('activeLensId') && store.getState().activeLensId !== snapshot.activeLensId) {
    s.setActiveLens(snapshot.activeLensId);
  }

  if (!keep.has('propertiesActiveTab')) {
    s.setPropertiesActiveTab(snapshot.propertiesActiveTab);
  }

  if (!keep.has('ribbonTab') && store.getState().ribbonTab !== snapshot.ribbonTab) {
    s.setRibbonTab(snapshot.ribbonTab);
  }
  // `setRibbonCollapsed` persists as well, so restore it transiently for the
  // ribbon tour expands the band to
  // point at things in it, and that preview must not overwrite the choice of
  // someone who keeps it collapsed.
  if (!keep.has('ribbonCollapsed') && store.getState().ribbonCollapsed !== snapshot.ribbonCollapsed) {
    store.setState({ ribbonCollapsed: snapshot.ribbonCollapsed });
  }
  // Clash tour steps leave list-only without saving it; put the live value back
  // so the panel opens as the user left it for the rest of the session. A
  // toggle of the user's own during the tour is saved, so a saved choice that
  // differs from the snapshot is theirs, and it wins.
  const savedListOnly = savedClashListOnly();
  const userChoseListOnly = savedListOnly != null && savedListOnly !== snapshot.clashListOnly;
  if (!keep.has('clashListOnly') && !userChoseListOnly && store.getState().clashListOnly !== snapshot.clashListOnly) {
    s.setClashListOnly(snapshot.clashListOnly, { persist: false });
  }
  if (!keep.has('clashOpenSection') && store.getState().clashOpenSection !== snapshot.clashOpenSection) {
    s.setClashOpenSection(snapshot.clashOpenSection);
  }

  // Sidebar mode + collapse flags LAST, after showWorkspacePanel and the
  // exclusivity subscription have settled (they force-expand the sidebar).
  if (!keep.has('sidebarMode')) s.setSidebarMode(snapshot.sidebarMode);
  if (!keep.has('leftPanelCollapsed')) s.setLeftPanelCollapsed(snapshot.leftPanelCollapsed);
  if (!keep.has('rightPanelCollapsed')) s.setRightPanelCollapsed(snapshot.rightPanelCollapsed);

  // Camera: only onto the same model set; fresh framing beats a stale pose.
  if (!keep.has('camera') && !modelsChanged && snapshot.camera) {
    store.getState().cameraCallbacks.applyViewpoint?.(snapshot.camera, true, 600);
  }
}
