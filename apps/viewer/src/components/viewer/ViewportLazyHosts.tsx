/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy hosts for dormant viewport scene overlays and prompts. Each gate reads
 * only the minimal store predicate that determines whether the overlay has
 * anything to render or sync, keeping zone geometry, annotations, collab
 * presence, finished-measurement visuals, Cesium placement gizmo, and LandXML
 * refusal prompts off the boot bundle until activated.
 */

import { Suspense, useEffect, useState, type ComponentProps } from 'react';
import { useViewerStore } from '@/store';
import { lazyChunk } from '@/lib/lazy-chunk';
import type { CesiumPlacementGizmo as CesiumPlacementGizmoComponent } from './placement/CesiumPlacementGizmo';

const AnnotationLayer = lazyChunk(() =>
  import('./annotations/AnnotationLayer').then((m) => ({ default: m.AnnotationLayer })),
);

const CollabPresenceLayer = lazyChunk(() =>
  import('./CollabPresenceLayer').then((m) => ({ default: m.CollabPresenceLayer })),
);

const MeasurementSceneLayer = lazyChunk(() =>
  import('./scene/MeasurementSceneLayer').then((m) => ({ default: m.MeasurementSceneLayer })),
);

const ZoneOverlay = lazyChunk(() =>
  import('./tools/ZoneOverlay').then((m) => ({ default: m.ZoneOverlay })),
);

const ZoneAssignmentSyncMount = lazyChunk(() =>
  import('./tools/ZoneOverlay').then((m) => ({ default: m.ZoneAssignmentSyncMount })),
);

const LandXmlUnitsRefusalPrompt = lazyChunk(() =>
  import('./LandXmlUnitsRefusalPrompt').then((m) => ({ default: m.LandXmlUnitsRefusalPrompt })),
);

const CesiumPlacementGizmo = lazyChunk(() =>
  import('./placement/CesiumPlacementGizmo').then((m) => ({ default: m.CesiumPlacementGizmo })),
);

export function AnnotationLayerHost() {
  const active = useViewerStore((s) => s.annotations.size > 0 || s.draft !== null);
  if (!active) return null;
  return (
    <Suspense fallback={null}>
      <AnnotationLayer />
    </Suspense>
  );
}

export function CollabPresenceLayerHost() {
  const active = useViewerStore((s) => s.collabSession !== null);
  if (!active) return null;
  return (
    <Suspense fallback={null}>
      <CollabPresenceLayer />
    </Suspense>
  );
}

export function MeasurementSceneLayerHost() {
  const active = useViewerStore(
    (s) =>
      s.activeTool !== 'measure' &&
      s.sceneState.measurements.visible &&
      (s.measurements.length > 0 ||
        s.polylineMeasurements.length > 0 ||
        s.angleMeasurements.length > 0 ||
        s.radiusMeasurements.length > 0),
  );
  if (!active) return null;
  return (
    <Suspense fallback={null}>
      <MeasurementSceneLayer />
    </Suspense>
  );
}

export function ZoneOverlayHost() {
  const active = useViewerStore((s) => s.zoneSets.some((zs) => zs.visible && zs.zones.length > 0));
  if (!active) return null;
  return (
    <Suspense fallback={null}>
      <ZoneOverlay />
    </Suspense>
  );
}

export function ZoneAssignmentSyncHost() {
  const hasZoneSets = useViewerStore((s) => s.zoneSets.length > 0);
  const [activated, setActivated] = useState(hasZoneSets);

  useEffect(() => {
    if (hasZoneSets) setActivated(true);
  }, [hasZoneSets]);

  if (!activated && !hasZoneSets) return null;
  return (
    <Suspense fallback={null}>
      <ZoneAssignmentSyncMount />
    </Suspense>
  );
}

export function LandXmlUnitsRefusalPromptHost() {
  const hasRefusal = useViewerStore((s) => s.landXmlUnitsRefusal !== null);
  if (!hasRefusal) return null;
  return (
    <Suspense fallback={null}>
      <LandXmlUnitsRefusalPrompt />
    </Suspense>
  );
}

export function CesiumPlacementGizmoHost(props: ComponentProps<typeof CesiumPlacementGizmoComponent>) {
  return (
    <Suspense fallback={null}>
      <CesiumPlacementGizmo {...props} />
    </Suspense>
  );
}
