/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { offerErrorReport } from '@/lib/error-reports/context';
import { flushPlacementGeometry } from '@/lib/model-placement/bounds-revision';
import { notifyGeometryUploadedToGpu } from '@/hooks/ingest/earlyGeometryScout';
/**
 * THE render loop for the 3D viewport.
 *
 * This is the single place where renderer.render() is called during normal
 * operation.  Everything else (mouse, touch, keyboard, streaming, visibility
 * changes, theme, lens) calls renderer.requestRender() to set a dirty flag.
 *
 * Each frame:
 *   1. Drain the scene's mesh queue (streaming uploads with time budget).
 *   2. Update camera (animation / inertia).
 *   3. If dirty OR animating → render with current state from refs.
 *   4. Sync ViewCube, scale bar, measurements.
 */
import { useEffect, type MutableRefObject, type RefObject } from 'react';
import type { Renderer, VisualEnhancementOptions, LightingEnvironment } from '@ifc-lite/renderer';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { useViewerStore, type SectionPlane } from '@/store';
import { reprojectMeasurementsForCamera, type MeasureCameraState } from './measureCameraState';
import { getContributionCullConfig } from '../../utils/renderCullConfig.js';
import { getLodScreenPx } from '../../utils/lodConfig.js';
import { isQuantizedEnabled } from '../../utils/quantizedConfig.js';
import { runGpuUpload } from './gpu-upload-guard';
import { captureAwaitingLiveFrame, noteLiveFrameSubmitted, registerViewportCapture, viewportCaptureOwnsFrame } from '@/lib/viewport-capture';
import { isFeatureEnabled } from '@/lib/features';
import { isSceneSettled } from '@/lib/scene-settled';
import { viewportRenderOptions } from './viewport-render-options';
import { fieldTelemetry } from '@/lib/perf/fieldTelemetryLoader';
import { GpuFramePacer } from './gpuFramePacer';
import { ContinuousRenderThrottle } from './continuousRenderThrottle';
/** Sun cast-shadow render options, driven by the Environment panel (#2670). */
export interface SunShadowSettings {
  enabled: boolean;
  resolution: number;
  sunAngleDeg: number;
}

export interface UseAnimationLoopParams {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  rendererRef: MutableRefObject<Renderer | null>;
  isInitialized: boolean;
  animationFrameRef: MutableRefObject<number | null>;
  lastFrameTimeRef: MutableRefObject<number>;
  mouseIsDraggingRef: MutableRefObject<boolean>;
  activeToolRef: MutableRefObject<string>;
  /** Whether a Measure pick snaps: the measurement pass compares it (#8998). */
  snapEnabledRef: MutableRefObject<boolean>;
  /** When set, clips model below this Y value (terrain clipping for Cesium overlay). */
  terrainClipYRef: MutableRefObject<number | null>;
  hiddenEntitiesRef: MutableRefObject<Set<number>>;
  isolatedEntitiesRef: MutableRefObject<Set<number> | null>;
  /** X-Ray context: ghost every entity NOT in this set (null = no ghosting). */
  ghostExceptEntitiesRef: MutableRefObject<Set<number> | null>;
  selectedEntityIdRef: MutableRefObject<number | null>;
  selectedModelIndexRef: MutableRefObject<number | undefined>;
  clearColorRef: MutableRefObject<[number, number, number, number]>;
  visualEnhancementRef: MutableRefObject<VisualEnhancementOptions>;
  /** Lighting environment (sun, hemisphere ambient, exposure, sky pass). */
  environmentRef: MutableRefObject<LightingEnvironment>;
  /** Sun cast-shadow settings (Environment panel), or null when disabled. */
  sunShadowsRef: MutableRefObject<SunShadowSettings | null>;
  sectionPlaneRef: MutableRefObject<SectionPlane>;
  sectionRangeRef: MutableRefObject<{ min: number; max: number } | null>;
  /** The bounds `sectionRangeRef` is read from, for the other cutting planes' own axes (#7545). */
  sectionBoundsRef?: MutableRefObject<{ min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null>;
  /**
   * Mirror of the renderer's model bounds, written each frame after
   * render. Read by the section face-pick handler so the cardinal-
   * fallback `position` % can be computed against the live extents.
   */
  modelBoundsRef?: MutableRefObject<{ min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null>;
  selectedEntityIdsRef: MutableRefObject<Set<number> | undefined>;
  /** Non-empty while a clash is focused → emphasize (pop) the override colours. */
  clashHighlightColorsRef: MutableRefObject<Map<number, [number, number, number, number]> | null | undefined>;
  coordinateInfoRef: MutableRefObject<CoordinateInfo | undefined>;
  isInteractingRef: MutableRefObject<boolean>;
  lastCameraStateRef: MutableRefObject<MeasureCameraState | null>;
  updateCameraRotationRealtime: (rotation: { azimuth: number; elevation: number }) => void;
  calculateScale: () => void;
  updateMeasurementScreenCoords: (projector: (worldPos: { x: number; y: number; z: number }) => { x: number; y: number } | null, viewMoved?: boolean) => void;
  hasPendingMeasurements: () => boolean;
}

export function useAnimationLoop(params: UseAnimationLoopParams): void {
  const {
    canvasRef,
    rendererRef,
    isInitialized,
    animationFrameRef,
    lastFrameTimeRef,
    mouseIsDraggingRef,
    activeToolRef,
    modelBoundsRef,
    isInteractingRef,
    updateCameraRotationRealtime,
    calculateScale,
    updateMeasurementScreenCoords,
    hasPendingMeasurements,
  } = params;

  useEffect(() => {
    const renderer = rendererRef.current;
    const canvas = canvasRef.current;
    if (!renderer || !canvas || !isInitialized) return;

    const camera = renderer.getCamera();
    const scene = renderer.getScene();
    const measurePass = { ...params, renderer };
    let aborted = false;
    const unregisterCapture = registerViewportCapture(renderer, canvas, () => viewportRenderOptions(renderer, params, false));
    let unregisterPhotoreal: (() => void) | undefined;
    let notifyPhotorealFrame: (() => void) | undefined;
    if (isFeatureEnabled('view.render')) {
      void import('@/lib/photoreal/photoreal-controls').then((controls) => {
        if (aborted) return;
        unregisterPhotoreal = controls.registerPhotorealHost(
          renderer,
          () => viewportRenderOptions(renderer, params, false),
          () => {
            const state = useViewerStore.getState();
            return state.cesiumEnabled && state.cesiumAvailable;
          },
        );
        notifyPhotorealFrame = controls.notifyPhotorealFrame;
      }).catch((error: unknown) => console.error('[photoreal] Could not load Render controls', error));
    }

    // Contribution culling + LOD (issue #1682): resolved once per session —
    // the knobs are load-time A/B switches, not live settings. Only this loop
    // passes them; snapshot renders (clash/IDS/BCF) stay exhaustive and
    // full-detail.
    const contributionCull = getContributionCullConfig();
    const lodScreenPx = getLodScreenPx();
    const lod = lodScreenPx !== null ? { screenPx: lodScreenPx } : undefined;

    let lastRotationUpdate = 0;
    let lastScaleUpdate = 0;
    let lastRenderTime = 0;
    let wasInteracting = false;
    let residencyRestoreErrorLogged = false;
    let renderErrorLogged = false;
    let quantizedProbeTriggered = !isQuantizedEnabled();
    /** Frames that asked again for the live frame a capture's picks wait on (#9031), and that capture (#9153). */
    let liveFrameRetries = 0;
    let liveFrameRetriesFor = 0;

    // Adaptive render throttle (continuousRenderThrottle.ts): caps the
    // continuous-render cadence (interaction + inertia) from the measured
    // main-thread cost of recent renders, snapped to whole refresh intervals.
    const throttle = new ContinuousRenderThrottle();
    // render() cost is CPU-side only: queue.submit() returns at once, so a
    // GPU slower than the loop (software WebGPU) never shows up above and frames
    // queue without bound, delaying every pick readback behind them (#5865).
    const framePacer = new GpuFramePacer();

    const animate = (currentTime: number) => {
      if (aborted) return;

      const deltaTime = currentTime - lastFrameTimeRef.current;
      lastFrameTimeRef.current = currentTime;
      if (viewportCaptureOwnsFrame(renderer)) {
        animationFrameRef.current = requestAnimationFrame(animate);
        return;
      }
      fieldTelemetry?.noteNavigateFrame(deltaTime, isInteractingRef.current); // #6961 ifc_navigate (null until a load)
      throttle.noteFrameInterval(deltaTime);

      // 1. Drain mesh queue (streaming GPU uploads)
      let queueFlushed = false;
      if (scene.hasQueuedMeshes()) {
        const device = renderer.getGPUDevice();
        const pipeline = renderer.getPipeline();
        if (device && pipeline) {
          // Contained like the residency drain below: an uncaught throw here
          // skips the tail-position requestAnimationFrame(animate) that re-arms
          // this loop, so rendering would stop permanently.
          queueFlushed = runGpuUpload('flushPending:raf', () => flushPlacementGeometry(scene, device, pipeline, isInteractingRef.current)) ?? false;
          if (queueFlushed) {
            notifyGeometryUploadedToGpu();
            renderer.clearCaches();
          }
        }
      }

      // 1b. Rebuild GPU-evicted batches the last frame asked for (residency
      // budget, issue #1682 phase 3a). Time-budgeted; requests a render so
      // the restored batches appear on the next frame. Guarded like the
      // instanced-shard drain: an uncaught throw here (e.g. buffer creation on a lost device) would kill the rAF loop.
      if (scene.hasResidencyRestoreWork()) {
        try {
          const device = renderer.getGPUDevice();
          const pipeline = renderer.getPipeline();
          if (device && pipeline && scene.processResidencyRestores(device, pipeline) > 0) {
            renderer.requestRender();
          }
        } catch (err) {
          if (!residencyRestoreErrorLogged) {
            residencyRestoreErrorLogged = true;
            console.warn('[useAnimationLoop] residency restore failed (will keep rendering):', err);
          }
        }
      }

      // 2. Camera update (animation / inertia)
      const isAnimating = camera.update(deltaTime);

      const isContinuousRender = isInteractingRef.current || isAnimating;
      // The first settled frame restores HiDPI sharpness for every navigation path.
      if (wasInteracting && !isContinuousRender) renderer.requestRender();
      wasInteracting = isContinuousRender;

      // 3. Render if anything changed
      // Peek first — only consume the flag when we actually commit to rendering.
      // This prevents a throttled frame from eating the dirty flag.
      const renderRequested = renderer.peekRenderRequest();

      // Throttle render rate during continuous rendering (interaction + inertia)
      // for large models. Without this, 200K+ mesh models at 60fps overwhelm
      // the main thread and freeze the tab. Inertia alone can run 60+ frames
      // after mouseup, each requiring a full GPU render pass.
      const throttled = isContinuousRender && !throttle.allows(currentTime - lastRenderTime);
      // Render continuously while the user is interacting (issue #1394), not
      // just when a pointermove happens to set the dirty flag. Pointer events
      // can arrive sparsely (coalesced / slow drag), which left the swap chain
      // unrefreshed for hundreds of ms between renders. Compositors that don't
      // preserve canvas contents between frames then show BLANK while orbiting
      // and only "reappear" on release — the reported bug. The large-model
      // interaction throttle still caps the cadence via `throttled`.
      const wantsRender = (isAnimating || renderRequested || queueFlushed || isInteractingRef.current) && !throttled;
      const gpuBacklogged = wantsRender && framePacer.saturated(renderer.getGPUDevice(), performance.now());
      // A held-back frame keeps its request; queueFlushed is per-iteration only.
      if (gpuBacklogged && queueFlushed) renderer.requestRender();
      const willRender = wantsRender && !gpuBacklogged;
      if (willRender) {
        renderer.consumeRenderRequest();
        const renderStart = performance.now();
        // Belt for the renderer's own device-loss latch (#2229). render()
        // contains its failures and degrades to a quiet skip, but this loop
        // must survive even a render-path throw it does not yet contain:
        // anything escaping here skips the tail-position
        // requestAnimationFrame(animate) below, and the viewer freezes for the
        // rest of the session with nothing on screen to say why. Latched to one
        // warning per session — a dead device fails every frame.
        let submitted = false;
        let threw = false;
        try {
          submitted = renderer.renderWithResult(viewportRenderOptions(renderer, params, isContinuousRender, throttle.intervalMs(), contributionCull, lod));
          if (submitted) notifyPhotorealFrame?.();
        } catch (err) {
          threw = true;
          if (!renderErrorLogged) {
            renderErrorLogged = true;
            offerErrorReport({ errorCode: 'renderer_frame_failed' });
            // The dirty flag was consumed on the way in, so this failed frame
            // spent it. Ask for one more, or an idle viewer stays on the stale
            // frame until the user happens to interact. Deliberately inside the
            // once-per-session guard: a throw reaching here means renderer
            // containment failed, which is a code fault and so likely
            // permanent — one retry recovers a transient escape without
            // self-perpetuating a failing frame every rAF forever.
            renderer.requestRender();
            // Wording matters: this line fires exactly when someone is
            // debugging a frozen viewer, so it must not send them down the
            // device-loss path. `render()` is contracted never to throw — it
            // latches a DOMException as a device loss and degrades anything
            // else, rethrowing on NEITHER branch — so reaching here means the
            // throw was never contained by the renderer at all. It also may
            // never have entered `render()`: the try covers the argument
            // literal above, whose ref reads (`sectionRenderClip(...)` and
            // friends) run before the call.
            console.warn(
              '[useAnimationLoop] render() threw (keeping the loop alive). ' +
              'render() is contracted never to throw, so this escaped renderer ' +
              'containment — check Renderer.render(), and the argument reads at ' +
              'this call site, which are inside this try:',
              err,
            );
          }
        }
        // Encode cost only (FrameStats.cpuMs excludes the swap-chain wait);
        // wall time when this call produced no frame stats.
        const stats = renderer.getFrameStats();
        if (submitted && !quantizedProbeTriggered && stats && stats.drawCalls > 0 && isSceneSettled()) {
          quantizedProbeTriggered = true;
          void renderer.enableQuantizedBatches().then((on) => {
            console.log(`[Viewport] quantized vertices ${on ? 'on (12B lattice)' : 'UNAVAILABLE (pipeline probe failed)'}`);
          });
        }
        throttle.noteRenderCost(stats && stats.timestamp >= renderStart ? stats.cpuMs : performance.now() - renderStart);
        // Only a frame that really reached the queue can owe the page a completion.
        if (submitted) {
          framePacer.noteSubmit(renderer.getGPUDevice(), performance.now());
          noteLiveFrameSubmitted(renderer); // the measure pass below may compare picks again (#9031)
        } else if (!threw) {
          // The pickers still mirror a capture, and the measure pass waits on
          // a live frame: ask again, a few times per capture (#9031, #9153). A
          // frame that keeps failing is the renderer's own bounded retry, and
          // device recovery and a resize ask for their frame; a throw keeps its single retry above.
          const capture = captureAwaitingLiveFrame(renderer);
          if (capture !== liveFrameRetriesFor) { liveFrameRetriesFor = capture; liveFrameRetries = 0; }
          if (capture && liveFrameRetries++ < LIVE_FRAME_RETRIES) renderer.requestRender();
        }
        lastRenderTime = currentTime;
        // Snapshot the renderer's current model bounds so the section
        // face-pick handler can compute a correct cardinal-fallback
        // `position` percentage. Cheap (a few field reads) and avoids a
        // race where the click handler reads stale bounds during the
        // first few frames after a model loads.
        if (modelBoundsRef) {
          modelBoundsRef.current = renderer.getModelBounds() ?? modelBoundsRef.current;
        }
      }

      // 4. Sync UI widgets
      if (isAnimating || renderRequested || queueFlushed) {
        updateCameraRotationRealtime(camera.getRotation());
        calculateScale();
      } else if (!mouseIsDraggingRef.current && currentTime - lastRotationUpdate > 500) {
        updateCameraRotationRealtime(camera.getRotation());
        lastRotationUpdate = currentTime;
      }

      if (currentTime - lastScaleUpdate > 500) {
        calculateScale();
        lastScaleUpdate = currentTime;
      }

      // 5. Measurement screen coords. Finished measurements are lasting
      // scene state (#5893): reproject while the Measure tool is open (its
      // own pending/active point needs it) OR while the visibility toggle
      // is on (the always-mounted `MeasurementSceneLayer` needs it).
      if (
        (activeToolRef.current === 'measure' || useViewerStore.getState().sceneState.measurements.visible) &&
        hasPendingMeasurements()
      ) {
        reprojectMeasurementsForCamera(camera, canvas, measurePass, updateMeasurementScreenCoords);
      }

      animationFrameRef.current = requestAnimationFrame(animate);
    };

    lastFrameTimeRef.current = performance.now();
    animationFrameRef.current = requestAnimationFrame(animate);

    return () => {
      aborted = true;
      unregisterCapture();
      unregisterPhotoreal?.();
      if (animationFrameRef.current !== null) {
        cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
      }
    };
  }, [isInitialized]);
}

/** Like the renderer's own degraded-frame retries: a transient miss, not a permanent one. */
const LIVE_FRAME_RETRIES = 3;

export default useAnimationLoop;
