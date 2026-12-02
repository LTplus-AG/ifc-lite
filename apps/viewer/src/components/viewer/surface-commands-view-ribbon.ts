/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Ribbon-only view actions. Shared camera and panel commands live in the main table. */
import { BookmarkPlus, LocateFixed, Move, RotateCcw, RotateCw, ZoomIn, ZoomOut } from 'lucide-react';
import { Render, Spatial } from '@/icons';
import { useViewerStore } from '@/store';
import { resolve as t } from '@/i18n/registry';
import { toast } from '@/components/ui/toast-store';
import { hostViewSaveAvailable, saveViewFromCommand } from '@/lib/host-view/host-view-bridge';
import {
  photorealAvailable, setPhotorealNoticeHandler, togglePhotoreal, type PhotorealNotice,
} from '@/lib/photoreal/photoreal-host';
import type { PhotorealBlocker } from '@/lib/photoreal/photoreal-watch';
import type { CameraCommandId } from './toolbar/camera-commands';
import type { SurfaceCommandDefinition, SurfaceCommandState } from './surface-commands';

const paletteAndRibbon = ['palette', 'ribbon'] as const;

const RENDER_BLOCKED_KEY = {
  section: 'ribbon.view.renderBlockedSection',
  'lens-shift': 'ribbon.view.renderBlockedLensShift',
  world: 'ribbon.view.renderBlockedWorld',
  empty: 'ribbon.view.renderBlockedEmpty',
} as const satisfies Record<PhotorealBlocker, string>;

/** Why Render mode is off, as a toast: a view it cannot draw yet is info, a failure is an error. */
function showRenderNotice(notice: PhotorealNotice): void {
  if (notice.kind === 'blocked') toast.info(t(RENDER_BLOCKED_KEY[notice.blocker]));
  else toast.error(t('ribbon.view.renderFailed', { reason: notice.message }));
}
// At load, not on first toggle: a session started from the palette or by
// automation reports its notices the same way.
setPhotorealNoticeHandler(showRenderNotice);
const alwaysEnabled = (_state: SurfaceCommandState): boolean => true;

type RibbonViewCommandId =
  | 'view:zoom-in' | 'view:zoom-out' | 'view:rotate-left' | 'view:rotate-right'
  | 'view:move-georef' | 'view:follow-work' | 'view:centreline' | 'view:save-host-view' | 'view:render';

export const RIBBON_VIEW_SURFACE_COMMANDS: readonly (SurfaceCommandDefinition & { id: RibbonViewCommandId })[] = [
  {
    // Offered only while the host listens (ViewerHandle.onViewSaved); hands it the current view.
    id: 'view:save-host-view', labelKey: 'ribbon.view.saveHostView',
    ribbonTooltipKey: 'ribbon.view.saveHostViewTooltip',
    keywords: 'save view camera viewpoint bookmark host', category: 'View', icon: BookmarkPlus,
    // Ribbon only: the View tab shows it only while a host listens; a palette row would be there without a host.
    surfaces: ['ribbon'],
    enabled: () => hostViewSaveAvailable(),
    // The saved-view chunk can fail to load (a network error, a deploy that replaced it): a failed save, said so.
    run: () => {
      saveViewFromCommand().catch((err: unknown) => {
        console.error('[host view] Save view failed', err);
        toast.error(t('ribbon.view.saveHostViewFailed', { reason: err instanceof Error ? err.message : String(err) }));
      });
    },
  },
  {
    // Path-traced Render mode (#12386): the session chunk loads on first use.
    id: 'view:render', labelKey: 'ribbon.view.render',
    ribbonTooltipKey: 'ribbon.view.renderTooltip',
    keywords: 'render photoreal path tracing realistic global illumination shadows', category: 'View', icon: Render,
    surfaces: paletteAndRibbon,
    enabled: () => photorealAvailable(),
    run: () => {
      togglePhotoreal().catch((err: unknown) => {
        const blocker = (err as { blocker?: PhotorealBlocker } | null)?.blocker;
        if (blocker) { showRenderNotice({ kind: 'blocked', blocker }); return; }
        console.error('[photoreal] Render mode failed to start', err);
        showRenderNotice({ kind: 'failed', message: err instanceof Error ? err.message : String(err) });
      });
    },
  },
  {
    id: 'view:centreline', labelKey: 'ribbon.view.centreline',
    ribbonTooltipKey: 'ribbon.view.centrelineTooltip',
    keywords: 'swept disk centreline overlay', category: 'View', icon: Spatial,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: () => {
      const state = useViewerStore.getState();
      state.setCentrelineOverlayEnabled(!state.centrelineOverlayEnabled);
    },
  },
  {
    id: 'view:zoom-in', labelKey: 'cameraCommands.zoomIn.label',
    ribbonTooltipKey: 'cameraCommands.zoomIn.tooltip',
    keywords: 'camera zoom in', category: 'View', icon: ZoomIn,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: () => { useViewerStore.getState().cameraCallbacks.zoomIn?.(); },
  },
  {
    id: 'view:zoom-out', labelKey: 'cameraCommands.zoomOut.label',
    ribbonTooltipKey: 'cameraCommands.zoomOut.tooltip',
    keywords: 'camera zoom out', category: 'View', icon: ZoomOut,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: () => { useViewerStore.getState().cameraCallbacks.zoomOut?.(); },
  },
  {
    id: 'view:rotate-left', labelKey: 'cameraCommands.rotateLeft.label',
    ribbonTooltipKey: 'cameraCommands.rotateLeft.tooltip',
    keywords: 'camera rotate left ninety degrees', category: 'View', icon: RotateCcw,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: () => { useViewerStore.getState().cameraCallbacks.rotateLeft?.(); },
  },
  {
    id: 'view:rotate-right', labelKey: 'cameraCommands.rotateRight.label',
    ribbonTooltipKey: 'cameraCommands.rotateRight.tooltip',
    keywords: 'camera rotate right ninety degrees', category: 'View', icon: RotateCw,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: () => { useViewerStore.getState().cameraCallbacks.rotateRight?.(); },
  },
  {
    id: 'view:move-georef', labelKey: 'ribbon.view.moveGeoref',
    keywords: 'world georeference move position', category: 'View', icon: Move,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: () => {
      const state = useViewerStore.getState();
      const next = !state.cesiumPlacementEditMode;
      state.setCesiumPlacementEditMode(next);
      state.setActiveTool(next ? 'cesium-placement' : 'select');
    },
  },
  {
    id: 'view:follow-work', labelKey: 'ribbon.view.followWork',
    ribbonTooltipKey: 'ribbon.view.followWorkTooltip',
    keywords: 'contextual tabs follow current work', category: 'View', icon: LocateFixed,
    surfaces: paletteAndRibbon, enabled: alwaysEnabled,
    run: () => {
      const state = useViewerStore.getState();
      state.setRibbonContextualTabs(!state.ribbonContextualTabs);
    },
  },
];

/** The shared camera list keeps its own short ids for callbacks and ordering. */
export const CAMERA_RIBBON_COMMAND_IDS = {
  home: 'view:home', zoomIn: 'view:zoom-in', zoomOut: 'view:zoom-out',
  fitAll: 'view:fit', viewTop: 'view:top', viewBottom: 'view:bottom',
  viewFront: 'view:front', viewBack: 'view:back', viewLeft: 'view:left',
  viewRight: 'view:right', rotateLeft: 'view:rotate-left', rotateRight: 'view:rotate-right',
} as const satisfies Record<CameraCommandId, string>;
