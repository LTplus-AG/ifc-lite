/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sync IFCx-derived point cloud assets to the renderer.
 *
 * On every change of the `pointClouds` array we replace the renderer's
 * asset list and request a fresh frame. When the active scene has no
 * triangle meshes (the buildingSMART point-cloud-only samples), we
 * additionally trigger a one-shot camera fit — the geometry streaming
 * hook bails out early in that case and would otherwise leave points
 * stranded outside the camera frustum.
 */

import { useEffect, useRef, type MutableRefObject } from 'react';
import { isRenderablePointCloud } from '@ifc-lite/renderer/core';
import type { PointColorMode, PointSizeMode, Renderer } from '@ifc-lite/renderer/core';
import type { PointCloudAsset } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { toast } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import { afterChunkReloadWindow } from '@/lib/chunk-version-skew';

export interface UsePointCloudSyncParams {
  rendererRef: MutableRefObject<Renderer | null>;
  isInitialized: boolean;
  gpuRecoveryEpoch: number;
  pointClouds: ReadonlyArray<PointCloudAsset> | null | undefined;
  /** True when the scene has triangle meshes — the geometry streaming
   *  hook owns fit-to-view in that case and we shouldn't fight it. */
  hasMeshes: boolean;
}

export function usePointCloudSync(params: UsePointCloudSyncParams): void {
  const { rendererRef, isInitialized, gpuRecoveryEpoch, pointClouds, hasMeshes } = params;
  const colorMode = useViewerStore((s) => s.pointCloudColorMode) as PointColorMode;
  const fixedColor = useViewerStore((s) => s.pointCloudFixedColor);
  const sizeMode = useViewerStore((s) => s.pointCloudSizeMode) as PointSizeMode;
  const pointSize = useViewerStore((s) => s.pointCloudPointSize);
  const worldRadius = useViewerStore((s) => s.pointCloudWorldRadius);
  const roundShape = useViewerStore((s) => s.pointCloudRoundShape);
  const edlEnabled = useViewerStore((s) => s.pointCloudEdlEnabled);
  const edlStrength = useViewerStore((s) => s.pointCloudEdlStrength);
  const classMask = useViewerStore((s) => s.pointCloudClassMask);
  const previewStride = useViewerStore((s) => s.pointCloudPreviewStride);
  const deviationCenter = useViewerStore((s) => s.pointCloudDeviationCenterOffset);
  const deviationHalf = useViewerStore((s) => s.pointCloudDeviationHalfRange);
  const setAssetCount = useViewerStore((s) => s.setPointCloudAssetCount);
  const setClassCounts = useViewerStore((s) => s.setPointCloudClassCounts);
  const fittedRef = useRef(false);

  // Reset the one-shot fit flag whenever the asset list identity changes.
  useEffect(() => {
    fittedRef.current = false;
  }, [pointClouds]);

  // The CPU-backed IFCx assets also need uploading after recovery. An upload
  // that was waiting for the renderer chunk left no GPU assets to report lost.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !isInitialized) return;
    // `isInitialized` is the Viewport's React flag and outlives the GPU
    // objects: after a device loss the renderer tears its point-cloud
    // pipeline down and `setPointClouds` throws `Renderer not initialized`.
    // Thrown from an effect that is an uncaught error, and React unmounts the
    // whole root — a blank page with the store still holding the models. The
    // renderer's own readiness is the truth here; every other upload path
    // already skips on device loss and lets recovery rebuild (#4885, #5147).
    if (typeof renderer.isReady === 'function' && !renderer.isReady()) {
      console.warn('[usePointCloudSync] renderer not ready (device lost?); skipping point-cloud sync until recovery re-inits');
      return;
    }

    const assets = pointClouds ?? [];
    if (assets.length === 0 && renderer.getPointCloudAssetCount() === 0) {
      setAssetCount(0);
      setClassCounts('ifcx', null);
      renderer.requestRender();
      return;
    }

    const applyAssets = () => {
      renderer.setPointClouds(assets);
      const count = renderer.getPointCloudAssetCount();
      setAssetCount(count);

      // Classification histogram for the inline IFCx assets, so the
      // classes checklist covers them too (streamed LAS/LAZ scans report
      // their own counts from the ingest path, #1783). The chunks are
      // in-memory here (unlike streamed scans) so aggregating is cheap
      // and only re-runs when the asset list identity changes.
      const counts: Record<number, number> = {};
      let sawClassifications = false;
      for (const asset of assets) {
        if (!isRenderablePointCloud(asset)) continue; // count what the renderer uploads
        const classes = asset.chunk.classifications;
        if (!classes) continue;
        sawClassifications = true;
        const n = Math.min(classes.length, asset.chunk.pointCount);
        for (let i = 0; i < n; i++) {
          counts[classes[i]] = (counts[classes[i]] ?? 0) + 1;
        }
      }
      setClassCounts('ifcx', sawClassifications ? counts : null);

      // Camera fit for points-only scenes — useGeometryStreaming skips its
      // own fit branch when meshes is empty, so points stay off-screen
      // unless we step in. Run once per fresh asset list.
      if (count > 0 && !hasMeshes && !fittedRef.current) {
        const bounds = renderer.getModelBounds();
        if (bounds && Number.isFinite(bounds.min.x) && Number.isFinite(bounds.max.x)) {
          renderer.getCamera().fitToBounds(bounds.min, bounds.max);
          fittedRef.current = true;
        }
      }

      renderer.requestRender();
    };

    let cancelled = false;
    const isStale = () => cancelled || rendererRef.current !== renderer;
    try {
      applyAssets();
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('@ifc-lite/renderer/core')) throw error;
      void import('@ifc-lite/renderer')
        .then(() => {
          if (isStale()) return;
          if (typeof renderer.isReady === 'function' && !renderer.isReady()) return;
          applyAssets();
        })
        .catch((loadError: unknown) => {
          if (isStale()) return;
          console.error('[usePointCloudSync] Could not display inline IFCx point clouds:', loadError);
          afterChunkReloadWindow(() => {
            if (!isStale()) toast.error(resolve('pointCloudPanel.inlineRenderFailed'));
          });
        });
    }
    return () => { cancelled = true; };
  }, [pointClouds, isInitialized, gpuRecoveryEpoch, rendererRef, setAssetCount, setClassCounts, hasMeshes]);

  // Push color + sizing + shape preferences to the renderer whenever the
  // user changes them. The slice already clamps numeric ranges so the
  // shader only ever sees sane values.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !isInitialized) return;
    renderer.setPointCloudOptions({
      colorMode,
      fixedColor,
      sizeMode,
      pointSize,
      worldRadius,
      roundShape,
      classMask,
      previewStride,
      deviationRange: { centerOffset: deviationCenter, halfRange: deviationHalf },
    });
    renderer.requestRender();
  }, [colorMode, fixedColor, sizeMode, pointSize, worldRadius, roundShape, classMask, previewStride, deviationCenter, deviationHalf, isInitialized, rendererRef]);

  // Push EDL toggle + strength to the renderer.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !isInitialized) return;
    renderer.setEdlOptions({ enabled: edlEnabled, strength: edlStrength });
    renderer.requestRender();
  }, [edlEnabled, edlStrength, isInitialized, rendererRef]);
}

export default usePointCloudSync;
