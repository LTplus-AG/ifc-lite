/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useTranslation, type TranslationKey } from '@/i18n';
import { resolve as translate } from '@/i18n/registry';
import { useCallback, useSyncExternalStore } from 'react';
import type { BCFViewpoint } from '@ifc-lite/bcf';
import { toast } from '@/components/ui/toast';
import {
  captureActiveDrawingSnapshot,
  hasActiveDrawingCanvas,
  subscribeActiveDrawingCanvas,
} from '@/lib/drawing/active-canvas-snapshot';
import { useViewerStore } from '@/store';
import { drawnSectionPlane } from '@/lib/drawing/drawn-section-plane';
import type { Drawing2DStatus } from '@/store/slices/drawing2DSlice';

interface SectionViewpointOptions {
  includeSnapshot?: boolean;
  snapshotOverride?: string;
  capturedSectionPlane?: { axis: 'down' | 'front' | 'side'; worldPosition: number; flipped: boolean };
  includeSelection?: boolean;
  includeHidden?: boolean;
}

type CreateViewpoint = (options?: SectionViewpointOptions) => Promise<BCFViewpoint | null>;
const SECTION_AXIS = { x: 'side', y: 'down', z: 'front' } as const;

/** The conditions that gate capturing the visible 2D section. */
export interface SectionCaptureState {
  panelVisible: boolean;
  status: Drawing2DStatus;
  hasDrawing: boolean;
  canvasMounted: boolean;
  editingText: boolean;
  customPlane: boolean;
}

/**
 * Why "Capture 2D" is unavailable, or null when it can run. The reason is shown
 * as visible text because a disabled button never receives hover, so a `title`
 * on it alone is never seen (#4802). Ordered so the hint names the step the user
 * can act on first: a custom plane cannot be fixed by opening the panel.
 */
export function sectionCaptureBlockReason(state: SectionCaptureState): TranslationKey | null {
  if (state.customPlane) return 'bcf.viewpointCapture.blocked.customPlane';
  if (!state.panelVisible) return 'bcf.viewpointCapture.blocked.openSection';
  if (state.editingText) return 'bcf.viewpointCapture.blocked.editingText';
  if (state.status === 'error') return 'bcf.viewpointCapture.blocked.failed';
  if (state.status !== 'ready' || !state.hasDrawing || !state.canvasMounted) return 'bcf.viewpointCapture.blocked.generating';
  return null;
}

/** Connect the mounted annotated 2D section canvas to the active BCF topic. */
export function useSectionViewpointCapture(createViewpoint: CreateViewpoint): {
  /** Visible explanation while capture is unavailable; null when it can run. */
  disabledReason: string | null;
  capture: () => Promise<void>;
} {
  const activeTopicId = useViewerStore((state) => state.activeTopicId);
  const addViewpoint = useViewerStore((state) => state.addViewpoint);
  const drawing = useViewerStore((state) => state.drawing2D);
  const status = useViewerStore((state) => state.drawing2DStatus);
  const panelVisible = useViewerStore((state) => state.drawing2DPanelVisible);
  const editingText = useViewerStore((state) => state.textAnnotation2DEditing !== null);
  // The cut the shown drawing was generated at, not one still regenerating.
  const customPlane = useViewerStore((state) => drawnSectionPlane(state).custom !== undefined);
  const canvasMounted = useSyncExternalStore(
    subscribeActiveDrawingCanvas,
    hasActiveDrawingCanvas,
    hasActiveDrawingCanvas,
  );
  const { t } = useTranslation();
  const blocked = sectionCaptureBlockReason({
    panelVisible,
    status,
    hasDrawing: drawing !== null,
    canvasMounted,
    editingText,
    customPlane,
  });

  const capture = useCallback(async () => {
    if (!activeTopicId || !drawing) return;
    try {
      const snapshot = captureActiveDrawingSnapshot();
      if (!snapshot) {
        toast.info(translate('notices.bcf.openSectionFirst'));
        return;
      }
      const viewpoint = await createViewpoint({
        includeSnapshot: false,
        snapshotOverride: snapshot,
        capturedSectionPlane: {
          axis: SECTION_AXIS[drawing.config.plane.axis],
          worldPosition: drawing.config.plane.position,
          flipped: drawing.config.plane.flipped,
        },
        includeSelection: true,
        includeHidden: true,
      });
      if (!viewpoint) {
        toast.error(translate('notices.bcf.sectionViewpointFailed'));
        return;
      }
      addViewpoint(activeTopicId, viewpoint);
      toast.success(translate('notices.bcf.sectionAdded'));
    } catch (error) {
      console.error('[BCFPanel] Failed to capture the 2D section:', error);
      toast.error(translate('notices.bcf.sectionFailed'));
    }
  }, [activeTopicId, addViewpoint, createViewpoint, drawing]);

  return { disabledReason: blocked && t(blocked), capture };
}
