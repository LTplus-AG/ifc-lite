/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * SpaceMouse (3Dconnexion) controls hook for the 3D viewport (#1677).
 *
 * Bridges the WebHID device session to the camera: runs its own RAF loop while
 * a device is connected (the same idiom as useKeyboardControls' movement
 * loop), polls the latest 6DoF sample each frame, maps it to mouse-equivalent
 * orbit / pan / zoom deltas and feeds the existing Camera controls. The
 * device's fit buttons reuse the keyboard 'F' behaviour (frame selection, or
 * zoom extents with nothing selected).
 *
 * The hook registers a `connect` action in the store so the SpaceMouse panel
 * can trigger the WebHID permission prompt from a click (user-gesture
 * requirement), and silently reopens a previously granted device on startup.
 *
 * With "Use the 3Dconnexion driver" on (#9131) it also lazily loads
 * `lib/spacemouse-driver` and connects through the running 3DxWare driver,
 * which then moves the camera itself. If the driver does not answer, nothing
 * else changes: the WebHID path above stays in use.
 */

import { useEffect, useEffectEvent, type MutableRefObject } from 'react';
import type { Camera, Renderer } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import {
  connectSpaceMouse,
  isWebHidSupported,
  reconnectGrantedSpaceMouse,
  type SpaceMouseSession,
} from '@/lib/spacemouse/device';
import { deltasAreZero, isInputStale, mapSixDofToCameraDeltas } from '@/lib/spacemouse/mapping';
import { getEntityBounds } from '../../utils/viewportUtils.js';
import { createCentreSurfaceZoom, type ZoomSurfacePickOptions } from './zoomSurface.js';
import { createDriverCamera } from './spaceMouseDriverCamera.js';
import type { SpaceMouseDriver } from '@/lib/spacemouse-driver/driver';

/** Name shown for the viewer in the user's 3Dconnexion settings. */
const DRIVER_APP_NAME = 'IFC-Lite';

export interface UseSpaceMouseControlsParams {
  rendererRef: MutableRefObject<Renderer | null>;
  isInitialized: boolean;
  geometryRef: MutableRefObject<MeshData[] | null>;
  selectedEntityIdRef: MutableRefObject<number | null>;
  calculateScale: () => void;
  getPickOptions: () => ZoomSurfacePickOptions;
}

/**
 * Same behaviour as the keyboard 'F' shortcut — and, like it, delegates to
 * `cameraCallbacks.frameSelection` rather than reimplementing framing from
 * `selectedEntityIdRef` alone. See useKeyboardControls.ts's 'F' handler for
 * why: `frameSelection` unions the full multi-selection set and resolves a
 * geometry-less assembly to its aggregated parts (#1133), neither of which a
 * local `getEntityBounds` lookup does. Shared by the WebHID fit buttons and
 * the driver's Fit key.
 */
function createFitView(
  renderer: Renderer,
  camera: Camera,
  { geometryRef, selectedEntityIdRef, calculateScale }: Pick<UseSpaceMouseControlsParams, 'geometryRef' | 'selectedEntityIdRef' | 'calculateScale'>,
): () => void {
  return () => {
    const state = useViewerStore.getState();
    const hasSelection = state.selectedEntityIds.size > 0 || selectedEntityIdRef.current !== null;
    if (hasSelection && state.cameraCallbacks.frameSelection) {
      state.cameraCallbacks.frameSelection();
      renderer.requestRender();
      return;
    }
    if (selectedEntityIdRef.current !== null) {
      const bounds = getEntityBounds(geometryRef.current, selectedEntityIdRef.current);
      if (bounds) {
        void camera.frameBounds(bounds.min, bounds.max, 300);
        renderer.requestRender();
        calculateScale();
        return;
      }
    }
    // Nothing selected: the one Fit All, framing what is visible (#5884).
    state.cameraCallbacks.fitAll?.();
    renderer.requestRender();
  };
}

export function useSpaceMouseControls(params: UseSpaceMouseControlsParams): void {
  const {
    rendererRef,
    isInitialized,
    geometryRef,
    selectedEntityIdRef,
  } = params;
  // Viewport recreates both callbacks on render; a connected device must not reconnect for that.
  const calculateScale = useEffectEvent(params.calculateScale);
  const getPickOptions = useEffectEvent(params.getPickOptions);
  const useDriver = useViewerStore((s) => s.spaceMouseUseDriver);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !isInitialized) return;

    const store = useViewerStore.getState();
    const supported = isWebHidSupported();
    store.setSpaceMouseSupported(supported);
    if (!supported) return;

    const camera = renderer.getCamera();
    // The dolly zooms along the view axis, so it stops short of the surface
    // at the viewport centre, like the toolbar zoom-in (#5924).
    const dolly = createCentreSurfaceZoom(renderer, camera, renderer.getCanvas(), getPickOptions);
    let aborted = false;
    let session: SpaceMouseSession | null = null;
    let frameId: number | null = null;
    let lastFrameTime = 0;

    const fitView = createFitView(renderer, camera, { geometryRef, selectedEntityIdRef, calculateScale });

    const stopLoop = () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
        frameId = null;
      }
    };

    const spaceMouseMove = (now: number) => {
      if (aborted || !session) return;

      // The mapping caps deltaMs (MAX_FRAME_DELTA_MS) so a backgrounded tab
      // cannot teleport the camera; the staleness watchdog stops a silent
      // HID stall (no disconnect event) from latching the last sample.
      const deltaMs = now - lastFrameTime;
      lastFrameTime = now;

      const stale = isInputStale(session.getLastSampleAt(), now);
      const sensitivity = useViewerStore.getState().spaceMouseSensitivity;
      const deltas = stale
        ? null
        : mapSixDofToCameraDeltas(session.getState(), sensitivity, deltaMs);
      if (deltas && !deltasAreZero(deltas)) {
        if (deltas.orbitDx !== 0 || deltas.orbitDy !== 0) {
          camera.orbit(deltas.orbitDx, deltas.orbitDy, false);
        }
        if (deltas.panDx !== 0 || deltas.panDy !== 0) {
          camera.pan(deltas.panDx, deltas.panDy, false);
        }
        if (deltas.zoomDelta !== 0) {
          dolly(deltas.zoomDelta);
        }
        renderer.requestRender();
      }

      frameId = requestAnimationFrame(spaceMouseMove);
    };

    const startLoop = () => {
      stopLoop();
      lastFrameTime = performance.now();
      frameId = requestAnimationFrame(spaceMouseMove);
    };

    const sessionOptions = {
      onFitButton: fitView,
      onDisconnect: () => {
        session = null;
        stopLoop();
        if (!aborted) {
          const s = useViewerStore.getState();
          s.setSpaceMouseConnected(false);
          s.setSpaceMouseDisconnect(null);
          s.setSpaceMouseGetDiagnostics(null);
        }
      },
    };

    const adopt = (next: SpaceMouseSession | null) => {
      if (!next) return;
      if (aborted || session) {
        // Torn down (or a device already streams) before this open resolved.
        // Detach quietly: close() would fire the shared onDisconnect and, when
        // overlapping connects wrapped the SAME HIDDevice, close the winner's
        // device out from under it. Only close the physical device when it is
        // not the active session's.
        const sharesDevice = session?.device === next.device;
        next.detach();
        if (!sharesDevice) {
          next.device.close().catch(() => { /* swallow-ok: HID device may already be closed or disconnected */ });
        }
        return;
      }
      session = next;
      const s = useViewerStore.getState();
      s.setSpaceMouseConnected(true, next.productName);
      s.setSpaceMouseDisconnect(() => { void next.close(); });
      s.setSpaceMouseGetDiagnostics(() => next.getDiagnostics());
      startLoop();
    };

    // Serialize connect attempts: a manual Connect click overlapping the
    // startup reconnect (or a double-click) must not produce two sessions
    // racing over the same device.
    let connectInFlight = false;

    const connect = async () => {
      if (session || connectInFlight) return;
      connectInFlight = true;
      try {
        adopt(await connectSpaceMouse(sessionOptions));
      } catch (err) {
        if (!aborted) {
          useViewerStore.getState().setSpaceMouseError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        connectInFlight = false;
      }
    };

    const reconnect = async () => {
      if (session || connectInFlight || aborted) return;
      connectInFlight = true;
      try {
        adopt(await reconnectGrantedSpaceMouse(sessionOptions));
      } finally {
        connectInFlight = false;
      }
    };

    store.setSpaceMouseConnect(() => { void connect(); });

    // Reopen a device granted in an earlier visit, without prompting.
    void reconnect();

    // When a granted device is plugged back in, pick it up automatically.
    const handleHidConnect = () => {
      void reconnect();
    };
    navigator.hid?.addEventListener('connect', handleHidConnect);

    return () => {
      aborted = true;
      stopLoop();
      navigator.hid?.removeEventListener('connect', handleHidConnect);
      const s = useViewerStore.getState();
      s.setSpaceMouseConnect(null);
      s.setSpaceMouseDisconnect(null);
      s.setSpaceMouseGetDiagnostics(null);
      s.setSpaceMouseConnected(false);
      void session?.close();
      session = null;
    };
  }, [isInitialized, rendererRef, geometryRef, selectedEntityIdRef]);

  // The opt-in 3Dconnexion driver path (#9131). Nothing from the SDK is
  // fetched unless the setting is on; turning it off disconnects.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !isInitialized || !useDriver) return;

    const setStatus = useViewerStore.getState().setSpaceMouseDriverStatus;
    let aborted = false;
    let driver: SpaceMouseDriver | null = null;
    setStatus('connecting');

    const start = async () => {
      const { SpaceMouseDriver } = await import('@/lib/spacemouse-driver/driver');
      if (aborted) return;
      const d = new SpaceMouseDriver(createDriverCamera(renderer), { appName: DRIVER_APP_NAME });
      driver = d;
      d.onFit = createFitView(renderer, renderer.getCamera(), { geometryRef, selectedEntityIdRef, calculateScale });
      // Also covers a driver that starts after connect() gave up.
      d.onStatus = () => {
        if (!aborted) setStatus(d.connected ? 'connected' : 'unavailable', d.lastError ?? null);
      };
      const ok = await d.connect();
      if (aborted) return;
      // connect() resolving false is the expected "driver not running" case:
      // stay on WebHID, keep the reason for the panel's tooltip.
      setStatus(ok ? 'connected' : 'unavailable', d.lastError ?? null);
    };

    start().catch((err: unknown) => {
      // connect() never throws; this is the lazy chunk failing to load.
      console.warn('[spacemouse] could not load the 3Dconnexion driver module:', err);
      if (!aborted) setStatus('unavailable', err instanceof Error ? err.message : String(err));
    });

    return () => {
      aborted = true;
      driver?.disconnect();
      driver = null;
      setStatus('off');
    };
  }, [isInitialized, useDriver, rendererRef, geometryRef, selectedEntityIdRef]);
}
