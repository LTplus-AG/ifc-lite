/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy hosts for optional viewport renderer hooks (centreline overlay,
 * 3D DXF underlay lines, solar study, model overlays, model assets sync,
 * appearance references, and clash overlays). Each stays unmounted — and off
 * the cold startup bundle — until its feature is activated, then remains
 * mounted via `useLatch` so deactivation clears GPU/store state.
 */

import { Suspense, type MutableRefObject, type RefObject } from 'react';
import type { CoordinateInfo, PointCloudAsset } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer/core';
import type { SolarEnvironmentGeoref } from '@/hooks/useSolarEnvironment';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useLatch } from '@/lib/use-latch';
import { useViewerStore, type SectionPlane } from '@/store';

const CentrelineOverlayActive = lazyChunk(() =>
  import('./CentrelineOverlayActive').then((m) => ({ default: m.CentrelineOverlayActive })),
);

const DxfUnderlay3DActive = lazyChunk(() =>
  import('./DxfUnderlay3DActive').then((m) => ({ default: m.DxfUnderlay3DActive })),
);

const SolarStudyActive = lazyChunk(() =>
  import('./SolarStudyActive').then((m) => ({ default: m.SolarStudyActive })),
);

const ViewportModelOverlaysActive = lazyChunk(() =>
  import('./ViewportModelOverlaysActive').then((m) => ({ default: m.ViewportModelOverlaysActive })),
);

const ViewportModelAssetsActive = lazyChunk(() =>
  import('./ViewportModelAssetsActive').then((m) => ({ default: m.ViewportModelAssetsActive })),
);

const ViewportAppearanceActive = lazyChunk(() =>
  import('./ViewportAppearanceActive').then((m) => ({ default: m.ViewportAppearanceActive })),
);

const ViewportClashOverlaysActive = lazyChunk(() =>
  import('./ViewportClashOverlaysActive').then((m) => ({ default: m.ViewportClashOverlaysActive })),
);

export function CentrelineOverlayHost({
  rendererRef,
  isInitialized,
  recoveryEpoch,
}: {
  rendererRef: RefObject<Renderer | null>;
  isInitialized: boolean;
  recoveryEpoch: number;
}) {
  const activated = useLatch(useViewerStore((s) => s.centrelineOverlayEnabled));
  if (!activated) return null;
  return (
    <Suspense fallback={null}>
      <CentrelineOverlayActive
        rendererRef={rendererRef}
        isInitialized={isInitialized}
        recoveryEpoch={recoveryEpoch}
      />
    </Suspense>
  );
}

export function DxfUnderlay3DHost({
  rendererRef,
  coordinateInfo,
  isInitialized,
  recoveryEpoch,
}: {
  rendererRef: RefObject<Renderer | null>;
  coordinateInfo: CoordinateInfo | undefined;
  isInitialized: boolean;
  recoveryEpoch: number;
}) {
  const activated = useLatch(useViewerStore((s) => s.dxfUnderlays.length > 0));
  if (!activated) return null;
  return (
    <Suspense fallback={null}>
      <DxfUnderlay3DActive
        rendererRef={rendererRef}
        coordinateInfo={coordinateInfo}
        isInitialized={isInitialized}
        recoveryEpoch={recoveryEpoch}
      />
    </Suspense>
  );
}

export function SolarStudyHost({ georef }: { georef: SolarEnvironmentGeoref | null }) {
  const activated = useLatch(useViewerStore((s) => s.solarEnabled));
  if (!activated) return null;
  return (
    <Suspense fallback={null}>
      <SolarStudyActive georef={georef} />
    </Suspense>
  );
}

export function ViewportModelOverlaysHost({
  rendererRef,
  isInitialized,
  gpuRecoveryEpoch,
  coordinateInfo,
  sectionPlane,
  sectionRange,
  hiddenEntities,
  isolatedEntities,
  annotationLineVertexCountRef,
}: {
  rendererRef: RefObject<Renderer | null>;
  isInitialized: boolean;
  gpuRecoveryEpoch: number;
  coordinateInfo: CoordinateInfo | undefined;
  sectionPlane: SectionPlane;
  sectionRange: { min: number; max: number } | null;
  hiddenEntities: Set<number>;
  isolatedEntities: Set<number> | null;
  annotationLineVertexCountRef: MutableRefObject<number>;
}) {
  const activated = useLatch(useViewerStore((s) => s.models.size > 0 || s.ifcDataStore !== null));
  if (!activated) return null;
  return (
    <Suspense fallback={null}>
      <ViewportModelOverlaysActive
        rendererRef={rendererRef}
        isInitialized={isInitialized}
        gpuRecoveryEpoch={gpuRecoveryEpoch}
        coordinateInfo={coordinateInfo}
        sectionPlane={sectionPlane}
        sectionRange={sectionRange}
        hiddenEntities={hiddenEntities}
        isolatedEntities={isolatedEntities}
        annotationLineVertexCountRef={annotationLineVertexCountRef}
      />
    </Suspense>
  );
}

export function ViewportModelAssetsHost({
  rendererRef,
  isInitialized,
  pointClouds,
  geometry,
  modelIdToIndex,
  hasMeshes,
}: {
  rendererRef: MutableRefObject<Renderer | null>;
  isInitialized: boolean;
  pointClouds: ReadonlyArray<PointCloudAsset> | null | undefined;
  geometry: unknown;
  modelIdToIndex?: ReadonlyMap<string, number>;
  hasMeshes: boolean;
}) {
  const hasModels = useViewerStore(
    (s) => s.models.size > 0 || s.ifcDataStore !== null || s.modelPlacement.placements.size > 0,
  );
  const activated = useLatch(hasModels || hasMeshes || (pointClouds?.length ?? 0) > 0);
  if (!activated) return null;
  return (
    <Suspense fallback={null}>
      <ViewportModelAssetsActive
        rendererRef={rendererRef}
        isInitialized={isInitialized}
        pointClouds={pointClouds}
        geometry={geometry}
        modelIdToIndex={modelIdToIndex}
        hasMeshes={hasMeshes}
      />
    </Suspense>
  );
}

export function ViewportAppearanceHost({
  rendererRef,
  isInitialized,
}: {
  rendererRef: MutableRefObject<Renderer | null>;
  isInitialized: boolean;
}) {
  const activated = useLatch(
    useViewerStore((s) => s.appearanceReferences.size > 0 || s.appearanceSources.length > 0),
  );
  if (!activated) return null;
  return (
    <Suspense fallback={null}>
      <ViewportAppearanceActive rendererRef={rendererRef} isInitialized={isInitialized} />
    </Suspense>
  );
}

export function ViewportClashOverlaysHost({
  rendererRef,
  isInitialized,
  gpuRecoveryEpoch,
}: {
  rendererRef: RefObject<Renderer | null>;
  isInitialized: boolean;
  gpuRecoveryEpoch: number;
}) {
  const activated = useLatch(
    useViewerStore(
      (s) => s.clashResult !== null || s.clashSolidStatus !== 'none' || s.clashSelectedId !== null,
    ),
  );
  if (!activated) return null;
  return (
    <Suspense fallback={null}>
      <ViewportClashOverlaysActive
        rendererRef={rendererRef}
        isInitialized={isInitialized}
        gpuRecoveryEpoch={gpuRecoveryEpoch}
      />
    </Suspense>
  );
}
