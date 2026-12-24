/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Drives the Cesium camera from the IFC viewer's camera, every frame.
 *
 * Split out of CesiumOverlay.tsx (#2593). The two canvases are composited, not
 * shared: the WebGPU viewport owns user input and this loop mirrors its pose
 * into ECEF so the globe stays underneath the model. It is the only per-frame
 * work in the overlay, which is reason enough for it to be its own file.
 */

import { useEffect, type RefObject } from 'react';
import type { CesiumBridge } from '@/lib/geo/cesium-bridge';
import { CameraFloor } from '@/lib/geo/camera-floor';
import { useViewerStore } from '@/store';
import { getGlobalRenderer } from '@/hooks/useBCF';
import { getCesiumModule } from './cesium-module';

export interface UseCesiumCameraSyncParams {
  status: 'idle' | 'loading' | 'ready' | 'error';
  viewerRef: RefObject<InstanceType<typeof import('cesium').Viewer> | null>;
  bridgeRef: RefObject<CesiumBridge | null>;
  /** The camera-side bridge, which may differ from the model's while a
   *  placement draft is previewing; falls back to `bridgeRef`. */
  cameraBridgeRef: RefObject<CesiumBridge | null>;
  /**
   * Owned by the CALLER, not this hook. The viewer effect cancels the loop from
   * its own cleanup, and every cleanup in a commit runs before any effect
   * re-runs — so the frame that would otherwise tick against a just-destroyed
   * viewer never happens. Moving the handle in here would lose that.
   */
  rafRef: RefObject<number | null>;
}

export function useCesiumCameraSync({
  status,
  viewerRef,
  bridgeRef,
  cameraBridgeRef,
  rafRef,
}: UseCesiumCameraSyncParams): void {

  // ─── Effect 3: Camera sync loop ─────────────────────────────────────────
  useEffect(() => {
    if (status !== 'ready') return;

    const viewer = viewerRef.current;
    if (!viewer) return;

    let cancelled = false;
    const floor = new CameraFloor(0.05);

    function syncCamera() {
      if (cancelled) return;

      const bridge = bridgeRef.current;
      const cameraBridge = cameraBridgeRef.current ?? bridge;
      const renderer = getGlobalRenderer();
      const Cesium = getCesiumModule();
      if (!viewer || !bridge || !cameraBridge || !renderer || !Cesium) {
        rafRef.current = requestAnimationFrame(syncCamera);
        return;
      }

      const camera = renderer.getCamera();
      let camPos = camera.getPosition();
      let camTarget = camera.getTarget();
      const camUp = camera.getUp();
      const fov = camera.getFOV();

      // Read per frame: the ground height can arrive long after the view is up.
      // While the height at a new place is being read there is neither ground nor answer; the camera
      // then keeps the ground it had, instead of diving below the terrain and coming up again.
      const { cesiumTerrainClipY, cesiumTerrainSource } = useViewerStore.getState();
      const ground = cesiumTerrainClipY === null && cesiumTerrainSource === null ? undefined : cesiumTerrainClipY;
      const lift = floor.lift(ground, camPos.y, performance.now(), cameraBridge);
      // A negative FactorZ raises the camera by decreasing viewer Y.
      if (Number.isFinite(lift) && lift !== 0) {
        camPos = { ...camPos, y: camPos.y + lift };
        camTarget = { ...camTarget, y: camTarget.y + lift };
      }

      // bridge.modelOrigin.height already has the placement baked in, so the
      // camera frame and the model matrix share the same enuToEcef origin altitude.
      cameraBridge.syncCamera(Cesium, viewer, camPos, camTarget, camUp, fov);

      rafRef.current = requestAnimationFrame(syncCamera);
    }

    rafRef.current = requestAnimationFrame(syncCamera);

    return () => {
      cancelled = true;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [status, viewerRef, bridgeRef, cameraBridgeRef, rafRef]);
}
