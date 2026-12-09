/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { captureViewportPick } from '@/components/viewer/viewportPickOwnership.js';
import { createZoomSurfacePicker, type SurfacePoint } from '@/components/viewer/zoomSurface.js';
import { getAgentViewportHost, type AgentViewportHost } from '@/lib/agent-bridge/viewport-host';
import { isGeometryLoadStreaming } from '@/lib/pick-gating';
import { refuseCaptureHeldPick } from '@/lib/viewport-capture';
import { useViewerStore } from '@/store';

type ViewerState = ReturnType<typeof useViewerStore.getState>;
export type PhotorealFocusPickStatus = 'idle' | 'armed' | 'miss';

interface FocusPick {
  host: AgentViewportHost;
  release(): void;
  onStatus(status: PhotorealFocusPickStatus): void;
  onFocus(distance: number): void;
  pending: boolean;
}

let active: FocusPick | null = null;

export function photorealFocusPickBlocker(state: ViewerState): 'perspective' | 'select' | 'loading' | null {
  if (state.projectionMode !== 'perspective') return 'perspective';
  if (state.activeTool !== 'select' || state.interactionMode !== 'all') return 'select';
  if (isGeometryLoadStreaming(state)) return 'loading';
  return null;
}

export function isPhotorealFocusPicking(canvas: HTMLCanvasElement): boolean {
  return active?.host.canvas === canvas;
}

function sameModels(current: ViewerState['models'], original: ViewerState['models']): boolean {
  if (current === original) return true;
  return current.size === original.size && [...original].every(([id, model]) => {
    const next = current.get(id);
    return next !== undefined
      && next.sourceFingerprint === model.sourceFingerprint
      && next.processedModel?.sha256 === model.processedModel?.sha256;
  });
}

export function armPhotorealFocusPick(
  onFocus: FocusPick['onFocus'],
  onStatus: FocusPick['onStatus'],
): (() => void) | undefined {
  const host = getAgentViewportHost();
  const state = useViewerStore.getState();
  if (!host || photorealFocusPickBlocker(state)) return undefined;
  active?.release();

  const { canvas } = host;
  const owner = canvas.ownerDocument;
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    request.release();
  };
  const unsubscribe = useViewerStore.subscribe((next) => {
    if (!sameModels(next.models, state.models) || photorealFocusPickBlocker(next)) request.release();
  });
  const request: FocusPick = {
    host, onFocus, onStatus, pending: false,
    release() {
      if (active !== request) return;
      active = null;
      unsubscribe();
      owner.removeEventListener('keydown', escape, true);
      if (canvas.style.cursor === 'crosshair') canvas.style.cursor = 'default';
      onStatus('idle');
    },
  };
  active = request;
  owner.addEventListener('keydown', escape, true);
  if (!canvas.style.cursor || canvas.style.cursor === 'default') canvas.style.cursor = 'crosshair';
  onStatus('armed');
  return request.release;
}

/** The depth of the focal plane along the optical axis, in viewer metres. */
function focusDepth(point: SurfacePoint, eye: SurfacePoint, target: SurfacePoint): number {
  const dx = target.x - eye.x, dy = target.y - eye.y, dz = target.z - eye.z;
  return ((point.x - eye.x) * dx + (point.y - eye.y) * dy + (point.z - eye.z) * dz)
    / Math.hypot(dx, dy, dz);
}

async function pickFocus(request: FocusPick, x: number, y: number): Promise<void> {
  const { renderer } = request.host;
  const { camera, pickOptions, current } = captureViewportPick({
    ...request.host, channel: 'selection',
    getTool: () => useViewerStore.getState().activeTool,
  });
  const eye = camera.getPosition(), target = camera.getTarget();
  const visibility = {
    hiddenIds: pickOptions.hiddenIds ?? new Set(), isolatedIds: pickOptions.isolatedIds ?? null,
    isStreaming: pickOptions.isStreaming ?? false,
  };
  const pick = createZoomSurfacePicker(renderer, camera, () => visibility);
  // The shared probe answers from a fresh frame where the CPU BVH would stall
  // navigation. Avoid its cached hover point for a focal plane that will persist.
  const point = pick.live?.() ? await pick.probed?.(x, y) : pick(x, y);
  if (active !== request) return;
  if (getAgentViewportHost() !== request.host || camera.getProjectionMode() !== 'perspective') {
    request.release();
    return;
  }
  const depth = point && current() && !refuseCaptureHeldPick(renderer) ? focusDepth(point, eye, target) : NaN;
  if (Number.isFinite(depth) && depth > 0) {
    request.release();
    request.onFocus(depth);
  } else {
    request.pending = false;
    request.onStatus('miss');
  }
}

/** Consumes a normal select click/tap only while the active viewport owns a focus pick. */
export function tryPhotorealFocusPick(canvas: HTMLCanvasElement, x: number, y: number): boolean {
  const request = active;
  if (!request || request.host.canvas !== canvas) return false;
  if (getAgentViewportHost() !== request.host || photorealFocusPickBlocker(useViewerStore.getState())) {
    request.release();
    return false;
  }
  if (!request.pending) {
    request.pending = true;
    request.onStatus('armed');
    void pickFocus(request, x, y).catch((error) => {
      if (active !== request) return;
      console.warn('[Render] Focus surface pick failed:', error);
      request.pending = false;
      request.onStatus('miss');
    });
  }
  return true;
}
