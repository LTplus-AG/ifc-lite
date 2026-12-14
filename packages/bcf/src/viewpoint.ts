/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewpoint conversion utilities
 *
 * Converts between viewer camera state and BCF viewpoint format.
 * Handles coordinate system transformations and camera parameter mapping.
 */

import type {
  BCFViewpoint,
  BCFClippingPlane,
} from './types.js';
import { generateUuid } from '@ifc-lite/encoding';
import { sectionPlaneToClippingPlane, clippingPlaneToSectionPlane } from './section-plane-conversion.js';
import {
  cameraToPerspective,
  cameraToOrthogonal,
  perspectiveToCamera,
  orthogonalToCamera,
  viewerToBcfCoords,
  bcfToViewerCoords,
  type ViewerCameraState,
  type ViewerSectionPlane,
  type ViewerBounds,
  type Point3D,
} from './viewpoint-camera.js';

// Coordinate, camera, and one-plane conversions live beside this file; the public path stays `viewpoint.js`.
export type { ViewerCameraState, ViewerSectionPlane, ViewerBounds, Point3D };
export {
  viewerToBcfCoords,
  bcfToViewerCoords,
  cameraToPerspective,
  cameraToOrthogonal,
  perspectiveToCamera,
  orthogonalToCamera,
  sectionPlaneToClippingPlane,
  clippingPlaneToSectionPlane,
};

// ============================================================================
// Viewpoint Factory
// ============================================================================

/**
 * Create a BCF viewpoint from viewer state
 *
 * For visibility:
 * - Use `hiddenGuids` when most entities are visible (defaultVisibility=true, exceptions=hidden)
 * - Use `visibleGuids` when most entities are hidden/isolated (defaultVisibility=false, exceptions=visible)
 */
export function createViewpoint(options: {
  camera: ViewerCameraState;
  sectionPlane?: ViewerSectionPlane;
  /**
   * Every cutting plane that is on, as the viewer clips with them (several planes keep only what ALL
   * of them keep). Each enabled one becomes an entry of `clippingPlanes`, in this order. When given
   * it takes the place of `sectionPlane`.
   */
  sectionPlanes?: ViewerSectionPlane[];
  bounds?: ViewerBounds;
  snapshot?: string;
  snapshotData?: Uint8Array;
  selectedGuids?: string[];
  hiddenGuids?: string[];
  visibleGuids?: string[]; // For isolation mode (defaultVisibility=false)
  coloredGuids?: { color: string; guids: string[] }[];
}): BCFViewpoint {
  const {
    camera,
    sectionPlane,
    sectionPlanes,
    bounds,
    snapshot,
    snapshotData,
    selectedGuids,
    hiddenGuids,
    visibleGuids,
    coloredGuids,
  } = options;

  const viewpoint: BCFViewpoint = {
    guid: generateUuid(),
  };

  // Add camera
  if (camera.isOrthographic && camera.orthoScale !== undefined) {
    viewpoint.orthogonalCamera = cameraToOrthogonal(camera, camera.orthoScale);
  } else {
    viewpoint.perspectiveCamera = cameraToPerspective(camera);
  }

  // Add clipping planes: one entry per enabled plane
  if (bounds) {
    const clippingPlanes = (sectionPlanes ?? (sectionPlane ? [sectionPlane] : []))
      .map((plane) => sectionPlaneToClippingPlane(plane, bounds))
      .filter((plane): plane is BCFClippingPlane => plane !== null);
    if (clippingPlanes.length > 0) {
      viewpoint.clippingPlanes = clippingPlanes;
    }
  }

  // Add snapshot
  if (snapshot) {
    viewpoint.snapshot = snapshot;
  }
  if (snapshotData) {
    viewpoint.snapshotData = snapshotData;
  }

  // Add components
  const hasSelection = selectedGuids && selectedGuids.length > 0;
  const hasHidden = hiddenGuids && hiddenGuids.length > 0;
  // `visibleGuids` is an ISOLATION ALLOWLIST and is meaningfully nullable:
  // omitted means "no isolation channel is active, everything is visible",
  // while an EMPTY array means one IS active and currently matches nothing --
  // the viewer is showing an empty viewport, and the viewpoint has to say so.
  // A `.length > 0` test here collapses the two and writes a viewpoint
  // claiming the whole model is visible. Same distinction `isEntityVisible`
  // in `packages/renderer/src/entity-visibility.ts` draws for `isolatedIds`.
  // `hiddenGuids` below is a BLOCKLIST, where empty and absent both correctly
  // mean "hide nothing", so it keeps its length test.
  //
  // When BOTH are supplied the allowlist wins and the blocklist is not
  // written. That is deliberate and lossless, not a dropped input: BCF's
  // `<Visibility>` carries a single `DefaultVisibility` flag, so only one of
  // the two modes can be expressed at all -- and an allowlist already hides
  // everything outside itself, `hiddenGuids` included. `visibleGuids: []`
  // (isolate nothing) hides the whole model, which likewise satisfies any
  // blocklist. Pinned by "lets an isolation allowlist subsume hiddenGuids".
  const hasVisible = visibleGuids != null;
  const hasColoring = coloredGuids && coloredGuids.length > 0;

  if (hasSelection || hasHidden || hasVisible || hasColoring) {
    viewpoint.components = {};

    if (hasSelection) {
      viewpoint.components.selection = selectedGuids!.map((guid) => ({ ifcGuid: guid }));
    }

    // Visibility: use visibleGuids (isolation) or hiddenGuids (normal), not both
    if (hasVisible) {
      // Isolation mode: everything hidden by default, exceptions are visible
      viewpoint.components.visibility = {
        defaultVisibility: false,
        exceptions: visibleGuids!.map((guid) => ({ ifcGuid: guid })),
      };
    } else if (hasHidden) {
      // Normal mode: everything visible by default, exceptions are hidden
      viewpoint.components.visibility = {
        defaultVisibility: true,
        exceptions: hiddenGuids!.map((guid) => ({ ifcGuid: guid })),
      };
    }

    if (hasColoring) {
      viewpoint.components.coloring = coloredGuids!.map(({ color, guids }) => ({
        color,
        components: guids.map((guid) => ({ ifcGuid: guid })),
      }));
    }
  }

  return viewpoint;
}

/**
 * Extract viewer state from a BCF viewpoint
 */
export function extractViewpointState(
  viewpoint: BCFViewpoint,
  bounds?: ViewerBounds,
  targetDistance = 10
): {
  camera?: ViewerCameraState;
  /** The first clipping plane (what a single-plane reader wants). */
  sectionPlane?: ViewerSectionPlane;
  /** Every clipping plane of the viewpoint, in order; a viewpoint with none has none. */
  sectionPlanes?: ViewerSectionPlane[];
  selectedGuids: string[];
  hiddenGuids: string[];
  // For isolation mode (defaultVisibility=false). `null` means the viewpoint
  // carries no isolation channel at all (show everything); a non-null array
  // -- EMPTY included -- means isolation WAS active in the captured
  // viewpoint, down to "matched nothing". Collapsing an empty array from a
  // spec-valid `<Visibility DefaultVisibility="false"/>` with no
  // `<Exceptions>` (a real BCF viewer isolating to nothing) into the same
  // shape as "no isolation" misreads a captured empty viewport as an
  // unfiltered one -- the read-side half of the write-side fix in
  // `createViewpoint`'s `hasVisible`, above.
  visibleGuids: string[] | null;
  coloredGuids: { color: string; guids: string[] }[];
} {
  let camera: ViewerCameraState | undefined;
  let sectionPlane: ViewerSectionPlane | undefined;
  let sectionPlanes: ViewerSectionPlane[] | undefined;

  // Extract camera
  if (viewpoint.perspectiveCamera) {
    camera = perspectiveToCamera(viewpoint.perspectiveCamera, targetDistance);
  } else if (viewpoint.orthogonalCamera) {
    camera = orthogonalToCamera(viewpoint.orthogonalCamera, targetDistance);
  }

  // Extract section plane
  if (viewpoint.clippingPlanes && viewpoint.clippingPlanes.length > 0 && bounds) {
    sectionPlanes = viewpoint.clippingPlanes.map((plane) => clippingPlaneToSectionPlane(plane, bounds));
    sectionPlane = sectionPlanes[0];
  }

  // Extract selected GUIDs
  const selectedGuids: string[] = [];
  if (viewpoint.components?.selection) {
    for (const comp of viewpoint.components.selection) {
      if (comp.ifcGuid) {
        selectedGuids.push(comp.ifcGuid);
      }
    }
  }

  // Extract visibility GUIDs
  const hiddenGuids: string[] = [];
  let visibleGuids: string[] | null = null;
  if (viewpoint.components?.visibility) {
    const { defaultVisibility, exceptions } = viewpoint.components.visibility;
    // `defaultVisibility === false` is what the BCF schema uses to mean
    // "isolation mode" -- set it regardless of whether `exceptions` is
    // present, so an isolation that matches nothing (no `<Exceptions>`
    // element, or an empty one) still comes back as `[]`, not `null`.
    if (defaultVisibility === false) {
      visibleGuids = [];
    }
    if (exceptions) {
      for (const comp of exceptions) {
        if (comp.ifcGuid) {
          if (defaultVisibility === false) {
            // Isolation mode: exceptions are the visible entities
            visibleGuids!.push(comp.ifcGuid);
          } else {
            // Normal mode: exceptions are the hidden entities
            hiddenGuids.push(comp.ifcGuid);
          }
        }
      }
    }
  }

  // Extract colored GUIDs
  const coloredGuids: { color: string; guids: string[] }[] = [];
  if (viewpoint.components?.coloring) {
    for (const coloring of viewpoint.components.coloring) {
      const guids: string[] = [];
      for (const comp of coloring.components) {
        if (comp.ifcGuid) {
          guids.push(comp.ifcGuid);
        }
      }
      if (guids.length > 0) {
        coloredGuids.push({ color: coloring.color, guids });
      }
    }
  }

  return {
    camera,
    sectionPlane,
    sectionPlanes,
    selectedGuids,
    hiddenGuids,
    visibleGuids,
    coloredGuids,
  };
}
