/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy hosts for dormant viewport scene overlays and prompts, keeping zone
 * geometry, annotations, collab presence, finished-measurement visuals, Cesium
 * placement gizmo, and LandXML refusal prompts off the cold boot bundle.
 */

import { Suspense, type ComponentProps } from 'react';
import { useViewerStore } from '@/store';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useLatch } from '@/lib/use-latch';
import type { CesiumPlacementGizmo as CesiumPlacementGizmoComponent } from './placement/CesiumPlacementGizmo';

const BasepointOverlay = lazyChunk(() => import('./BasepointOverlay').then((m) => ({ default: m.BasepointOverlay })));
const AnnotationLayer = lazyChunk(() => import('./annotations/AnnotationLayer').then((m) => ({ default: m.AnnotationLayer })));
const CollabPresenceLayer = lazyChunk(() => import('./CollabPresenceLayer').then((m) => ({ default: m.CollabPresenceLayer })));
const MeasurementSceneLayer = lazyChunk(() => import('./scene/MeasurementSceneLayer').then((m) => ({ default: m.MeasurementSceneLayer })));
const ZoneOverlay = lazyChunk(() => import('./tools/ZoneOverlay').then((m) => ({ default: m.ZoneOverlay })));
const ZoneAssignmentSyncMount = lazyChunk(() => import('./tools/ZoneOverlay').then((m) => ({ default: m.ZoneAssignmentSyncMount })));
const LandXmlUnitsRefusalPrompt = lazyChunk(() => import('./LandXmlUnitsRefusalPrompt').then((m) => ({ default: m.LandXmlUnitsRefusalPrompt })));
const CesiumPlacementGizmo = lazyChunk(() => import('./placement/CesiumPlacementGizmo').then((m) => ({ default: m.CesiumPlacementGizmo })));

export function BasepointOverlayHost() {
  return useViewerStore((s) => s.showModelBasepoints) ? <Suspense fallback={null}><BasepointOverlay /></Suspense> : null;
}

export function AnnotationLayerHost() {
  return useViewerStore((s) => s.annotations.size > 0 || s.draft !== null)
    ? <Suspense fallback={null}><AnnotationLayer /></Suspense> : null;
}

export function CollabPresenceLayerHost() {
  return useViewerStore((s) => s.collabSession !== null) ? <Suspense fallback={null}><CollabPresenceLayer /></Suspense> : null;
}

export function MeasurementSceneLayerHost() {
  const active = useViewerStore((s) =>
    s.activeTool !== 'measure' && s.sceneState.measurements.visible && (
      s.measurements.length > 0 || s.polylineMeasurements.length > 0 ||
      s.angleMeasurements.length > 0 || s.radiusMeasurements.length > 0
    ));
  return active ? <Suspense fallback={null}><MeasurementSceneLayer /></Suspense> : null;
}

export function ZoneOverlayHost() {
  const active = useViewerStore((s) => s.zoneSets.some((zs) => zs.visible && zs.zones.length > 0));
  return active ? <Suspense fallback={null}><ZoneOverlay /></Suspense> : null;
}

export function ZoneAssignmentSyncHost() {
  const activated = useLatch(useViewerStore((s) => s.zoneSets.length > 0));
  return activated ? <Suspense fallback={null}><ZoneAssignmentSyncMount /></Suspense> : null;
}

export function LandXmlUnitsRefusalPromptHost() {
  return useViewerStore((s) => s.landXmlUnitsRefusal !== null)
    ? <Suspense fallback={null}><LandXmlUnitsRefusalPrompt /></Suspense> : null;
}

export function CesiumPlacementGizmoHost(props: ComponentProps<typeof CesiumPlacementGizmoComponent>) {
  return <Suspense fallback={null}><CesiumPlacementGizmo {...props} /></Suspense>;
}
