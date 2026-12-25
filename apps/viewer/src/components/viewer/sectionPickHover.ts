/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dwell-aware section face-pick hover preview controller (issue #243 follow-up).
 *
 * Anti-jitter contract — these are the rules the dwell handler MUST honour,
 * in order:
 *   1. < 16ms since last raycast → skip (60fps cap).
 *   2. < 2px movement since last raycast → skip (cheap throttle).
 *   3. No hit OR degenerate normal → cancel timer + clear preview.
 *   4. Hit on the SAME face as last cast → no-op (don't restart dwell,
 *      don't repaint — keeps cursor wobble inside a flat wall from flickering).
 *   5. Hit on a NEW face → cancel old timer + clear preview, start a fresh
 *      200ms dwell.
 *   6. Dwell elapses → camera-orient the normal (matches the click commit
 *      policy in `selectionHandlers.ts`), then publish to the slice.
 */

import type { MutableRefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { viaSurfaceHoverReadback } from './measureReadback.js';

export interface SectionPickHoverDeps {
  renderer: Renderer;
  hiddenEntitiesRef: MutableRefObject<Set<number>>;
  isolatedEntitiesRef: MutableRefObject<Set<number> | null>;
  setSectionPickPreview: (
    preview: { normal: [number, number, number]; point: [number, number, number]; faceKey: string } | null,
  ) => void;
}

export interface SectionPickHoverController {
  handleHover(e: MouseEvent, x: number, y: number): void;
  cancel(clearPreview?: boolean): void;
  dispose(): void;
}

export function createSectionPickHoverController(deps: SectionPickHoverDeps): SectionPickHoverController {
  const { renderer, hiddenEntitiesRef, isolatedEntitiesRef, setSectionPickPreview } = deps;
  let dwellTimer: ReturnType<typeof setTimeout> | null = null;
  let lastFaceKey: string | null = null;
  let lastCastPos: { x: number; y: number } | null = null;
  let lastCastTs = 0;
  let hoverEpoch = 0;
  let disposed = false;

  const cancel = (clearPreview = false): void => {
    hoverEpoch++;
    if (dwellTimer) {
      clearTimeout(dwellTimer);
      dwellTimer = null;
    }
    lastFaceKey = null;
    lastCastPos = null;
    if (clearPreview) setSectionPickPreview(null);
  };

  // When `sectionPickMode` flips off (Esc, second toggle press, tool change),
  // cancel any in-flight dwell timer so it can't call `setSectionPickPreview`
  // after the slice has already been disarmed.
  const unsub = useViewerStore.subscribe((s, prev) => {
    if (prev.sectionPickMode && !s.sectionPickMode) {
      cancel(false);
    }
  });

  const handleHover = (e: MouseEvent, x: number, y: number): void => {
    const now = performance.now();
    // 60fps cap — keeps the raycast off the hot path of high-Hz pointer devices.
    if (now - lastCastTs < 16) return;
    // 2px deadband — fights spurious mousemove events from drift / touchpad jitter.
    if (lastCastPos) {
      const dx = e.clientX - lastCastPos.x;
      const dy = e.clientY - lastCastPos.y;
      if (dx * dx + dy * dy < 4) return;
    }
    lastCastPos = { x: e.clientX, y: e.clientY };
    lastCastTs = now;
    const epoch = hoverEpoch;

    const castAt = (): void => {
      const hit = renderer.raycastScene(x, y, {
        hiddenIds: hiddenEntitiesRef.current,
        isolatedIds: isolatedEntitiesRef.current,
      });

      // Reject misses and degenerate / non-finite normals (#2495).
      const nLen = hit ? Math.hypot(hit.intersection.normal.x, hit.intersection.normal.y, hit.intersection.normal.z) : 0;
      if (!hit || !Number.isFinite(nLen) || nLen < 1e-6) {
        if (dwellTimer) {
          clearTimeout(dwellTimer);
          dwellTimer = null;
        }
        lastFaceKey = null;
        setSectionPickPreview(null);
        return;
      }

      const ix = hit.intersection;
      // Triangle-stable face key suppresses in-triangle wobble that drove jitter.
      const faceKey = `${ix.expressId}:${ix.meshIndex}:${ix.triangleIndex}`;
      if (faceKey === lastFaceKey) {
        return;
      }
      lastFaceKey = faceKey;

      if (dwellTimer) clearTimeout(dwellTimer);
      setSectionPickPreview(null);

      // Snapshot what we need so the timer closure doesn't capture a hit object
      // that the raycaster will mutate on the next cast.
      const px = ix.point.x, py = ix.point.y, pz = ix.point.z;
      const nx = ix.normal.x / nLen, ny = ix.normal.y / nLen, nz = ix.normal.z / nLen;

      dwellTimer = setTimeout(() => {
        dwellTimer = null;
        // Camera-aware normal flip — mirrors the commit logic in `selectionHandlers.ts`.
        const cam = renderer.getCamera().getPosition();
        const vx = cam.x - px, vy = cam.y - py, vz = cam.z - pz;
        const sign = (vx * nx + vy * ny + vz * nz) < 0 ? -1 : 1;
        setSectionPickPreview({
          normal: [sign * nx, sign * ny, sign * nz],
          point: [px, py, pz],
          faceKey,
        });
      }, 200);
    };

    if (viaSurfaceHoverReadback(
      { renderer, visibility: () => ({ hiddenIds: hiddenEntitiesRef.current, isolatedIds: isolatedEntitiesRef.current }) },
      x, y,
      () => !disposed && epoch === hoverEpoch && useViewerStore.getState().sectionPickMode && useViewerStore.getState().activeTool === 'section',
      castAt,
      () => cancel(true),
    )) {
      if (dwellTimer) {
        clearTimeout(dwellTimer);
        dwellTimer = null;
        lastFaceKey = null;
      }
      return;
    }
    castAt();
  };

  return {
    handleHover,
    cancel,
    dispose: () => {
      disposed = true;
      unsub();
      cancel(false);
    },
  };
}
