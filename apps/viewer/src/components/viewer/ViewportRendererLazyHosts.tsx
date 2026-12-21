/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Lazy latched hosts for optional viewport renderer hooks. */

import { Suspense, type ComponentProps } from 'react';
import { SolarChunkBoundary } from './SolarChunkBoundary';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useAnalysisHost } from '@/lib/solar-analysis/host';
import { useLatch } from '@/lib/use-latch';
import { useViewerStore } from '@/store';
import type { CentrelineOverlayActive as CentrelineActive } from './CentrelineOverlayActive';
import type { DxfUnderlay3DActive as Dxf3DActive } from './DxfUnderlay3DActive';
import type { SolarStudyActive as SolarActive } from './SolarStudyActive';
import type { ViewportModelOverlaysActive as ModelOverlaysActive } from './ViewportModelOverlaysActive';
import type { ViewportModelAssetsActive as ModelAssetsActive } from './ViewportModelAssetsActive';
import type { ViewportAppearanceActive as AppearanceActive } from './ViewportAppearanceActive';
import type { ViewportClashOverlaysActive as ClashOverlaysActive } from './ViewportClashOverlaysActive';

const CentrelineOverlayActive = lazyChunk(() => import('./CentrelineOverlayActive').then((m) => ({ default: m.CentrelineOverlayActive })));
const DxfUnderlay3DActive = lazyChunk(() => import('./DxfUnderlay3DActive').then((m) => ({ default: m.DxfUnderlay3DActive })));
const SolarStudyActive = lazyChunk(() => import('./SolarStudyActive').then((m) => ({ default: m.SolarStudyActive })));
const ViewportModelOverlaysActive = lazyChunk(() => import('./ViewportModelOverlaysActive').then((m) => ({ default: m.ViewportModelOverlaysActive })));
const ViewportModelAssetsActive = lazyChunk(() => import('./ViewportModelAssetsActive').then((m) => ({ default: m.ViewportModelAssetsActive })));
const ViewportAppearanceActive = lazyChunk(() => import('./ViewportAppearanceActive').then((m) => ({ default: m.ViewportAppearanceActive })));
const ViewportClashOverlaysActive = lazyChunk(() => import('./ViewportClashOverlaysActive').then((m) => ({ default: m.ViewportClashOverlaysActive })));

export function CentrelineOverlayHost(props: ComponentProps<typeof CentrelineActive>) {
  const activated = useLatch(useViewerStore((s) => s.centrelineOverlayEnabled));
  return activated ? <Suspense fallback={null}><CentrelineOverlayActive {...props} /></Suspense> : null;
}
export function DxfUnderlay3DHost(props: ComponentProps<typeof Dxf3DActive>) {
  const activated = useLatch(useViewerStore((s) => s.dxfUnderlays.length > 0));
  return activated ? <Suspense fallback={null}><DxfUnderlay3DActive {...props} /></Suspense> : null;
}
export function SolarStudyHost(props: ComponentProps<typeof SolarActive>) {
  const requested = useAnalysisHost(s => s.requested);
  const activated = useLatch(useViewerStore((s) => s.solarEnabled) || requested);
  return activated ? <SolarChunkBoundary><SolarStudyActive {...props} /></SolarChunkBoundary> : null;
}
export function ViewportModelOverlaysHost(props: ComponentProps<typeof ModelOverlaysActive>) {
  const activated = useLatch(useViewerStore((s) => s.models.size > 0 || s.ifcDataStore !== null));
  return activated ? <Suspense fallback={null}><ViewportModelOverlaysActive {...props} /></Suspense> : null;
}
export function ViewportModelAssetsHost(props: ComponentProps<typeof ModelAssetsActive>) {
  const hasModels = useViewerStore((s) => s.models.size > 0 || s.ifcDataStore !== null || s.modelPlacement.placements.size > 0);
  const activated = useLatch(hasModels || props.hasMeshes || (props.pointClouds?.length ?? 0) > 0);
  return activated ? <Suspense fallback={null}><ViewportModelAssetsActive {...props} /></Suspense> : null;
}
export function ViewportAppearanceHost(props: ComponentProps<typeof AppearanceActive>) {
  const activated = useLatch(useViewerStore((s) => s.appearanceReferences.size > 0 || s.appearanceSources.length > 0));
  return activated ? <Suspense fallback={null}><ViewportAppearanceActive {...props} /></Suspense> : null;
}
export function ViewportClashOverlaysHost(props: ComponentProps<typeof ClashOverlaysActive>) {
  const activated = useLatch(useViewerStore((s) =>
    s.clashResult !== null || s.clashOverlapBox !== null || s.clashContactLines !== null ||
    s.clashSolidMesh !== null || s.clashSolidStatus !== 'none' || s.clashSelectedId !== null));
  return activated ? <Suspense fallback={null}><ViewportClashOverlaysActive {...props} /></Suspense> : null;
}
