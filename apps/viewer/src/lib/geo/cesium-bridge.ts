/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cesium coordinate bridge — lookAtTransform approach.
 *
 * KEY INSIGHT (from Cesium GitHub #6032): Camera.setView() with direction/up
 * vectors causes drift because it doesn't properly orthonormalize. The fix:
 * use lookAtTransform() which sets a reference frame and keeps the camera
 * matrix clean.
 *
 * APPROACH: Build a single 4x4 matrix that transforms from IFC viewer space
 * to ECEF, pass it to Cesium via lookAtTransform(). Then set camera position,
 * direction, and up in IFC viewer coordinates — Cesium applies the transform
 * internally with full precision.
 *
 * The viewer→ECEF transform is composed of:
 *   1. Translate by (-modelCenter) to center on model origin
 *   2. Rotate via viewerYup→ifcZup axis swap
 *   3. Rotate via Helmert (IFC→projected CRS alignment)
 *   4. Transform ENU→ECEF via Cesium.Transforms.eastNorthUpToFixedFrame()
 *
 * Since this is a SINGLE matrix, it's applied atomically by Cesium — no
 * intermediate rounding or re-orthonormalization. The model stays pinned.
 */

import proj4 from 'proj4';
import { computeGridFrame, isGeographicProj4, projectedDefinitionInMetres } from '@ifc-lite/geo/proj4';
export { computeGridConvergence } from '@ifc-lite/geo/proj4';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { computeModelCenterInIfcMeters, effectiveMapConversionForGeometry, reprojectPointToLatLon, resolveProjection } from './reproject';
import { isMapAbsoluteGeometry } from './map-absolute';
import { combinedScaleFactor, gridCoordinateSource, type GridCoordinateSource } from './ground-scale';
import {
  resolveTerrainElevationDetailed,
  type ResolveTerrainElevationOptions,
  type TerrainElevationSample,
} from './terrain-elevation';
import { getEffectiveAxisScales, resolveMapUnitToMetreScale } from './geo-scale';
import { shouldApplyGeoidUndulation } from './cesium-placement';
import { egm96Undulation } from '@ifc-lite/geo';
import { viewerToEnuRotation, type ViewerToEnuRotation } from './viewer-enu-rotation';
import { ecefCameraFrame } from './ecef-camera-frame';
import { viewBasis } from '@ifc-lite/renderer/core';
import { ifcToViewerAxes } from './coordinate-frame';
import { resolveMapAxisDirection } from './map-axis-direction';
import { buildViewerToEcefMatrix } from './cesium-viewer-frame';
import { loadCesium } from '@/components/viewer/cesium/cesium-module';
import { createBridgeGlobe, createExactCameraFrame } from './bridge-globe';
import type { GeoMapping } from './geo-warp';
import type { GlobePlacementMode, GlobePlacementPlan } from './globe-placement';

// Re-exported so existing importers keep resolving it from the bridge; the
// definitions now live in the dependency-free `viewer-enu-rotation` and
// `ecef-camera-frame` leaves.
export { viewerToEnuRotation, type ViewerToEnuRotation } from './viewer-enu-rotation';
export { ecefCameraFrame, type EcefCameraFrame } from './ecef-camera-frame';

export interface GeodesicPosition {
  longitude: number;
  latitude: number;
  height: number;
}

export interface CesiumBridge {
  modelOrigin: GeodesicPosition;
  rotationAngle: number;
  /**
   * The convergence-corrected viewer-to-ENU rotation this bridge computed once
   * at creation. Exposed so the model-placement matrix reuses the exact same
   * rotation as the camera frame (a pure consumer) instead of re-deriving a
   * grid-only one; they must not drift, else the 3D model sits rotated by the
   * meridian convergence off the true-north basemap. See #1408.
   */
  viewerRotation: ViewerToEnuRotation;
  /** Effective FactorZ/Scale coefficient for viewer Y-up deltas. */
  viewerUpScale: number;

  /**
   * Sync the Cesium camera using lookAtTransform with a viewer→ECEF matrix.
   * The IFC camera position/direction/up are passed in viewer coordinates —
   * Cesium transforms them to ECEF internally using one consistent matrix.
   */
  syncCamera(
    Cesium: typeof import('cesium'),
    viewer: InstanceType<typeof import('cesium').Viewer>,
    camPos: { x: number; y: number; z: number },
    camTarget: { x: number; y: number; z: number },
    camUp: { x: number; y: number; z: number },
    fov: number,
    terrainClampOffset?: number,
  ): void;

  /** Query terrain height at model origin. */
  queryTerrainHeight(
    Cesium: typeof import('cesium'),
    viewer: InstanceType<typeof import('cesium').Viewer>,
    options?: ResolveTerrainElevationOptions,
  ): Promise<TerrainElevationSample | null>;

  /**
   * WGS84 XY with physical IFC-authored orthometric height (no geoid/placement
   * override). In Exact placement a projected CRS goes through `geoMapping`,
   * the mapping the model was baked with; in Anchor placement it keeps the
   * anchor's map formula. Either way the pick is where the model is drawn.
   */
  viewerToGeodetic(vx: number, vy: number, vz: number): GeodesicPosition | null;
  /** Per-vertex mapping for a projected CRS (`geo-warp.ts`); null for a geographic one. */
  geoMapping: GeoMapping | null;
  /** Anchor or Exact, with the anchor-error estimate behind an Auto decision. */
  placement: GlobePlacementPlan;
}

export interface CesiumModelOriginInfo extends GeodesicPosition {
  longitude: number;
  latitude: number;
  /** Ellipsoidal height fed to Cesium (orthometric `ifcOriginHeight` + `geoidUndulation`). */
  height: number;
  /** Raw IFC-authored altitude (orthometric): OrthogonalHeight·mapScale + origin Z. */
  ifcOriginHeight: number;
  /** Geoid undulation N added to convert orthometric → ellipsoidal (0 when not applied). */
  geoidUndulation: number;
  easting: number;
  northing: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  /**
   * Meridian convergence (radians) at this origin: the angle from grid north
   * to true north. Computed once here so the camera frame, the model placement
   * and the WebGPU sun all read the same value. See #1408.
   */
  gamma: number;
  /** Combined grid-to-ground scale factor k_c = k·R/(R+h) at this origin (1 for a geographic CRS). */
  combinedScaleFactor: number;
  /** Why the geometry is read as grid coordinates, or null for true-length geometry (`ground-scale.ts`). */
  gridSource: GridCoordinateSource | null;
  /**
   * Multiplier from map (grid) lengths to the ENU ground lengths Cesium draws:
   * 1/k_c for a grid-coordinate source, else exactly 1. Applied to the
   * horizontal rows of the viewer-to-ENU rotation only; heights are
   * orthometric and unaffected.
   */
  groundScale: number;
}

export async function computeCesiumModelOrigin(
  mapConversion: MapConversion,
  projectedCRS: ProjectedCRS,
  coordinateInfo?: CoordinateInfo,
  lengthUnitScale = 1,
  placementHeightOverride?: number,
  /**
   * When true, the authored `OrthogonalHeight` is treated as already
   * ellipsoidal and the geoid undulation N is NOT added. Default (false /
   * undefined) applies the correction — the authored altitude is orthometric
   * per the IFC spec. (#1355)
   */
  heightsAreEllipsoidal?: boolean,
): Promise<CesiumModelOriginInfo | null> {
  const projDef = await resolveProjection(projectedCRS);
  if (!projDef) return null;

  const geographic = isGeographicProj4(projDef);
  const mapScale = resolveMapUnitToMetreScale(projectedCRS.mapUnitScale, lengthUnitScale);
  // Map-absolute geometry (#2526): neutralise a conversion the geometry
  // already carries, or the offsets/rotation get applied twice.
  const mapAbsolute = !geographic && isMapAbsoluteGeometry(mapConversion, mapScale, coordinateInfo);
  if (!geographic) mapConversion = effectiveMapConversionForGeometry(mapConversion, mapScale, coordinateInfo);
  const axis = resolveMapAxisDirection(mapConversion.xAxisAbscissa, mapConversion.xAxisOrdinate);
  if (!axis) return null;
  const center = computeModelCenterInIfcMeters(coordinateInfo);
  const { x: scaleX, y: scaleY, z: scaleZ } = getEffectiveAxisScales(mapConversion, mapScale, lengthUnitScale);
  // Geographic XY is the center anchor in source-datum degrees. Geometry
  // remains physical ENU metres around that anchor, never angular offsets.
  const easting = geographic ? mapConversion.eastings : mapConversion.eastings * mapScale
    + axis.a * scaleX * center.ifcX - axis.b * scaleY * center.ifcY;
  const northing = geographic ? mapConversion.northings : mapConversion.northings * mapScale
    + axis.b * scaleX * center.ifcX + axis.a * scaleY * center.ifcY;
  const ifcOriginHeight = mapConversion.orthogonalHeight * mapScale + scaleZ * center.ifcZ;
  const height = placementHeightOverride ?? ifcOriginHeight;

  try {
    const point = await reprojectPointToLatLon(easting, northing, { ...projectedCRS, mapUnitScale: 1 });
    if (!point) return null;
    const { lon, lat } = point;
    // IFC OrthogonalHeight is orthometric (above the vertical datum); Cesium
    // places geometry by ellipsoidal height. Add the geoid undulation N so the
    // model isn't buried ~N below the world terrain (≈ +45 m in Czechia,
    // +49 m in Switzerland). This is the DEFAULT for every georeferenced model
    // — the authored altitude is orthometric by spec, whether or not a
    // VerticalDatum is declared (it is optional and routinely omitted). The
    // only opt-out is a file whose heights are already ellipsoidal. (#1355)
    const geoidUndulation = shouldApplyGeoidUndulation(heightsAreEllipsoidal)
      ? egm96Undulation(lat, lon)
      : 0;
    const frame = computeGridFrame(projDef, easting, northing, lat);
    const kc = geographic ? 1 : combinedScaleFactor(frame.pointScale, lat, height + geoidUndulation);
    const gridSource = geographic ? null : gridCoordinateSource(mapConversion, { x: scaleX, y: scaleY }, mapAbsolute, kc);
    return {
      longitude: lon,
      latitude: lat,
      height: height + geoidUndulation,
      ifcOriginHeight,
      geoidUndulation,
      easting,
      northing,
      scaleX,
      scaleY,
      scaleZ,
      gamma: frame.gamma,
      combinedScaleFactor: kc,
      gridSource,
      groundScale: gridSource ? 1 / kc : 1,
    };
  } catch (error) {
    console.warn('[cesium] model origin transformation failed', error);
    return null;
  }
}

export async function createCesiumBridge(
  mapConversion: MapConversion,
  projectedCRS: ProjectedCRS,
  coordinateInfo?: CoordinateInfo,
  lengthUnitScale = 1,
  /**
   * If provided, replaces the IFC-derived origin altitude (mapConversion's
   * OrthogonalHeight + viewer-space Z) for the enuToEcef origin used by both
   * the camera frame and the model matrix. Pass the terrain-clamped placement
   * here to bake "model on terrain" into the bridge from creation, so the
   * model never has to be moved after loading into Cesium.
   */
  placementHeightOverride?: number,
  /**
   * When true, the authored `OrthogonalHeight` is treated as already
   * ellipsoidal and the geoid undulation N is NOT added (forwarded to
   * `computeCesiumModelOrigin`). Default applies the correction. (#1355)
   */
  heightsAreEllipsoidal?: boolean,
  /** Globe placement setting (`globe-placement.ts`); Anchor when omitted. */
  placementMode: GlobePlacementMode = 'anchor',
): Promise<CesiumBridge | null> {
  const projDef = await resolveProjection(projectedCRS);
  if (!projDef) return null;

  // Map-absolute geometry (#2526): the Helmert rotation below must use the
  // same neutralised conversion as `computeCesiumModelOrigin`, or the model
  // spins by the double-applied XAxis rotation around a correct origin.
  const geographic = isGeographicProj4(projDef);
  // `computeCesiumModelOrigin` needs the AUTHORED conversion: it detects
  // map-absolute geometry from the authored anchor (a neutralised copy has
  // zero offsets, so the grid-to-ground scale never applied in the bridge).
  const authoredConversion = mapConversion;
  if (!geographic) mapConversion = effectiveMapConversionForGeometry(
    mapConversion,
    resolveMapUnitToMetreScale(projectedCRS.mapUnitScale, lengthUnitScale),
    coordinateInfo,
  );
  const axis = resolveMapAxisDirection(mapConversion.xAxisAbscissa, mapConversion.xAxisOrdinate);
  if (!axis) return null;
  const { a: absc, b: ordi } = axis; // scalars: narrowing is lost inside `viewerToGeodetic`
  const rotAngle = Math.atan2(ordi, absc);

  const shift = coordinateInfo?.originShift ?? { x: 0, y: 0, z: 0 };
  const rtcYup = ifcToViewerAxes(coordinateInfo?.wasmRtcOffset ?? { x: 0, y: 0, z: 0 });
  const origin = await computeCesiumModelOrigin(
    authoredConversion,
    projectedCRS,
    coordinateInfo,
    lengthUnitScale,
    placementHeightOverride,
    heightsAreEllipsoidal,
  );
  if (!origin) return null;
  const modelOrigin: GeodesicPosition = {
    longitude: origin.longitude,
    latitude: origin.latitude,
    height: origin.height,
  };
  const mapScale = resolveMapUnitToMetreScale(projectedCRS.mapUnitScale, lengthUnitScale);
  // Scalars, because TypeScript does not keep `origin`'s narrowing inside the callbacks.
  const { height: oHeight, longitude: originLon, latitude: originLat } = origin;
  const { scaleX: originScaleX, scaleY: originScaleY, scaleZ: originScaleZ } = origin;

  // Build the viewer-to-ENU 3x3 rotation matrix (converts a delta vector from
  // viewer space to ENU). Viewer Y-up maps to IFC Z-up ((vx,vy,vz) -> (vx,-vz,
  // vy)), then the Helmert grid alignment, then the meridian convergence
  // R(gamma) into true-north ENU; `viewerToEnuRotation` composes all three
  // (up = vy). The model-placement matrix reuses the very same `rot` via
  // `bridge.viewerRotation` so the two never drift. Viewer deltas are metres.
  // Grid-coordinate sources are drawn at ground length (`groundScale` = 1/k_c);
  // `viewerToGeodetic` keeps the unscaled map formula, which is exact for them.
  const rot = viewerToEnuRotation(
    originScaleX * origin.groundScale, absc, ordi, origin.gamma, originScaleY * origin.groundScale,
  );
  // A geographic CRS is a topocentric frame: the anchor placement is its exact meaning.
  const globe = geographic ? null : createBridgeGlobe({
    projDef, mapConversion: authoredConversion, projectedCRS, lengthUnitScale, origin, coordinateInfo,
    heightsAreEllipsoidal, requested: placementMode,
  });
  const placement: GlobePlacementPlan = globe?.plan
    ?? { requested: placementMode, mode: 'anchor', estimate: null, prescribed: null, key: '' };
  const exactMapping = globe && placement.mode === 'exact' ? globe.mapping : null;
  const exactCameraFrame = exactMapping ? createExactCameraFrame(exactMapping, modelOrigin) : null;
  // ── Cache for ECEF objects ──
  let viewerToEcefMatrix: InstanceType<typeof import('cesium').Matrix4> | null = null;
  let cachedClampUp: number | null = null;

  function ensureEcefCache(Cesium: typeof import('cesium'), clampUp: number) {
    if (cachedClampUp === clampUp && viewerToEcefMatrix !== null) return;
    cachedClampUp = clampUp;

    viewerToEcefMatrix = buildViewerToEcefMatrix(
      Cesium,
      { longitude: originLon, latitude: originLat, height: oHeight + clampUp },
      rot,
      originScaleZ,
      coordinateInfo,
    );
  }

  /**
   * Sync the Cesium camera from the IFC viewer's camera state.
   *
   * Best practice for an externally-driven camera: keep Cesium's screen-space
   * controller fully disabled (Effect 1) and write camera state directly in
   * ECEF coordinates. We previously called `lookAtTransform` so we could set
   * position/direction/up in viewer-space, but that locks Cesium's reference
   * frame and constrains certain operations (rotate, tilt, zoom) to the local
   * frame — which manifested as "can't orbit upward, camera stuck to terrain"
   * even though our overlay is supposed to be input-passive.
   *
   * Instead, transform the IFC camera's viewer-space pose to ECEF here and
   * write it. Cesium handles RTC for primitives (Models, 3D Tilesets, terrain)
   * internally so we don't need a local-frame trick for shader precision.
   */
  function syncCamera(
    Cesium: typeof import('cesium'),
    viewer: InstanceType<typeof import('cesium').Viewer>,
    camPos: { x: number; y: number; z: number },
    camTarget: { x: number; y: number; z: number },
    camUp: { x: number; y: number; z: number },
    fov: number,
    terrainClampOffset?: number,
  ): void {
    const clampUp = terrainClampOffset ?? 0;
    // Exact: the baked model's frame, linearised at the target (`bridge-globe.ts`).
    const exactMatrix = exactCameraFrame?.(Cesium, camTarget, clampUp) ?? null;
    if (!exactMatrix) ensureEcefCache(Cesium, clampUp);
    const frameMatrix = exactMatrix ?? viewerToEcefMatrix;
    if (!frameMatrix) return;

    // Make sure no prior lookAtTransform is still in effect — if the
    // overlay was activated from a previous bridge that called it, the
    // camera could still be locked to that frame.
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);

    // Transform IFC viewer-space pose → ECEF.
    // Position uses full matrix (rotation + translation).
    const posECEF = Cesium.Matrix4.multiplyByPoint(
      frameMatrix,
      new Cesium.Cartesian3(camPos.x, camPos.y, camPos.z),
      new Cesium.Cartesian3(),
    );
    const targetECEF = Cesium.Matrix4.multiplyByPoint(
      frameMatrix,
      new Cesium.Cartesian3(camTarget.x, camTarget.y, camTarget.z),
      new Cesium.Cartesian3(),
    );

    // Up: rotate the viewer-space up vector to ECEF (rotation only, no
    // translation — multiplyByPointAsVector ignores the translation column).
    //
    // Resolved through the renderer's own `viewBasis` first, rather than sent
    // raw. `camera.getUp()` is deliberately unsanitised mutable state, and in
    // a straight-down plan view it is PARALLEL to the view direction, so the
    // frame has to come from somewhere else — and the renderer has already
    // decided where, because that same substitution is what the IFC image on
    // screen was drawn with. Rotating the renderer's answer into ECEF keeps
    // the Cesium background and the model in one orientation; letting
    // `ecefCameraFrame` pick its own Earth-fixed substitute instead would
    // leave the basemap rotated against the model by `viewerRotation`'s grid
    // convergence exactly in the view the overlay is most used in, and the
    // viewer-space roll is gone by the time the helper sees the pose.
    //
    // It also removes the whole class of near-parallel numerical residue at
    // source: `viewBasis.up` is exactly orthogonal to the viewer-space view
    // direction, and the viewer→ECEF transform is a rigid rotation.
    const resolvedUp = viewBasis(camPos, camTarget, camUp).up;
    const upECEF = Cesium.Matrix4.multiplyByPointAsVector(
      frameMatrix,
      new Cesium.Cartesian3(resolvedUp.x, resolvedUp.y, resolvedUp.z),
      new Cesium.Cartesian3(),
    );

    // Direction / up / right in one orthonormalising derivation — recomputed
    // fresh each frame so the basis stays clean. (The "drift" the original
    // implementation worried about only matters if we read Cesium's camera
    // state back into our calculations; we always recompute from the IFC
    // source of truth.) `null` = the pose carries no view direction at all
    // (target ≡ position, or a non-finite coordinate): leave the Cesium
    // camera where it is rather than writing NaN into it (#2495).
    const frame = ecefCameraFrame(posECEF, targetECEF, upECEF);
    if (!frame) return;

    viewer.camera.position = posECEF;
    viewer.camera.direction = new Cesium.Cartesian3(...frame.direction);
    viewer.camera.up = new Cesium.Cartesian3(...frame.up);
    viewer.camera.right = new Cesium.Cartesian3(...frame.right);

    // Sync FOV — IFC renderer reports VERTICAL FOV; Cesium's
    // PerspectiveFrustum.fov is HORIZONTAL when aspect > 1 (landscape).
    // Convert vertical → horizontal so the projection matches.
    const frustum = viewer.camera.frustum;
    if (frustum instanceof Cesium.PerspectiveFrustum) {
      const aspect = frustum.aspectRatio || (viewer.canvas.width / viewer.canvas.height);
      if (aspect > 1) {
        frustum.fov = 2 * Math.atan(aspect * Math.tan(fov / 2));
      } else {
        frustum.fov = fov;
      }
    }

    viewer.scene.requestRender();
  }

  /** Resolve terrain elevation at the model origin via the shared pipeline. */
  function queryTerrainHeight(
    Cesium: typeof import('cesium'),
    viewer: InstanceType<typeof import('cesium').Viewer>,
    options: ResolveTerrainElevationOptions = {},
  ): Promise<TerrainElevationSample | null> {
    return resolveTerrainElevationDetailed(Cesium, viewer, originLat, originLon, options);
  }

  // Geographic XY uses the exact rendered ENU/ECEF geometry. Heights retain
  // the authored IFC contract shared with projected picks, before geoid/override.
  const geographicCesium = geographic ? await loadCesium() : null;
  // Model picks keep an immutable frame; syncCamera's terrain clamp changes
  // only its camera cache, never the model's base-origin placement.
  const geographicModelFrame = geographicCesium
    ? buildViewerToEcefMatrix(geographicCesium, modelOrigin, rot, originScaleZ, coordinateInfo)
    : null;
  function viewerToGeodetic(vx: number, vy: number, vz: number): GeodesicPosition | null {
    if (![vx, vy, vz].every(Number.isFinite)) return null;
    const wx = vx + shift.x + rtcYup.x;
    const wy = vy + shift.y + rtcYup.y;
    const wz = vz + shift.z + rtcYup.z;
    const ifcX = wx;
    const ifcY = -wz;
    const ifcZ = wy;
    const height = mapConversion.orthogonalHeight * mapScale + originScaleZ * ifcZ;
    if (geographicCesium && geographicModelFrame) {
      const ecef = geographicCesium.Matrix4.multiplyByPoint(geographicModelFrame,
        new geographicCesium.Cartesian3(vx, vy, vz), new geographicCesium.Cartesian3());
      const point = geographicCesium.Cartographic.fromCartesian(ecef);
      if (!point) return null;
      return { longitude: geographicCesium.Math.toDegrees(point.longitude),
        latitude: geographicCesium.Math.toDegrees(point.latitude), height };
    }
    // Exact: the pick is where the baked model drew the point (`geo-warp.ts`).
    // Anchor keeps the anchor formula below, which is where it drew it.
    if (exactMapping) {
      const point = exactMapping.toGeodetic(vx, vy, vz);
      return point ? { longitude: point.longitude, latitude: point.latitude, height } : null;
    }
    // Viewer coords (ifcX/Y/Z) are already in metres; only MapConversion values need scaling
    const easting = mapConversion.eastings * mapScale
      + absc * originScaleX * ifcX - ordi * originScaleY * ifcY;
    const northing = mapConversion.northings * mapScale
      + ordi * originScaleX * ifcX + absc * originScaleY * ifcY;
    try {
      const [lon, lat] = proj4(projectedDefinitionInMetres(projDef!), 'WGS84', [easting, northing]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      return { longitude: lon, latitude: lat, height };
    } catch {
      return null;
    }
  }

  return {
    modelOrigin,
    rotationAngle: rotAngle,
    viewerRotation: rot,
    viewerUpScale: originScaleZ,
    syncCamera,
    queryTerrainHeight,
    viewerToGeodetic,
    geoMapping: globe?.mapping ?? null,
    placement,
  };
}
