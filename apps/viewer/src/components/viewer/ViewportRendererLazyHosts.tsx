/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy hosts for optional viewport renderer hooks (centreline overlay,
 * 3D DXF underlay lines, and solar study environment/sweep). Each stays
 * unmounted — and off the cold startup bundle — until its feature is
 * activated, then remains mounted so deactivation clears GPU/store state.
 */

import { Suspense, useEffect, useState, type MutableRefObject, type RefObject } from 'react';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer/core';
import type { SolarEnvironmentGeoref } from '@/hooks/useSolarEnvironment';
import { lazyChunk } from '@/lib/lazy-chunk';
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

export function CentrelineOverlayHost({
  rendererRef,
  isInitialized,
  recoveryEpoch,
}: {
  rendererRef: RefObject<Renderer | null>;
  isInitialized: boolean;
  recoveryEpoch: number;
}) {
  const enabled = useViewerStore((s) => s.centrelineOverlayEnabled);
  const [activated, setActivated] = useState(enabled);

  useEffect(() => {
    if (enabled) setActivated(true);
  }, [enabled]);

  if (!activated && !enabled) return null;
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
  const hasUnderlays = useViewerStore((s) => s.dxfUnderlays.length > 0);
  const [activated, setActivated] = useState(hasUnderlays);

  useEffect(() => {
    if (hasUnderlays) setActivated(true);
  }, [hasUnderlays]);

  if (!activated && !hasUnderlays) return null;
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
  const solarEnabled = useViewerStore((s) => s.solarEnabled);
  const [activated, setActivated] = useState(solarEnabled);

  useEffect(() => {
    if (solarEnabled) setActivated(true);
  }, [solarEnabled]);

  if (!activated && !solarEnabled) return null;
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
  const hasModel = useViewerStore((s) => s.models.size > 0 || s.ifcDataStore !== null);
  const [activated, setActivated] = useState(hasModel);

  useEffect(() => {
    if (hasModel) setActivated(true);
  }, [hasModel]);

  if (!activated && !hasModel) return null;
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
