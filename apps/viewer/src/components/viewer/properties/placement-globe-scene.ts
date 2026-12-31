/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { egm96Undulation } from '@ifc-lite/geo';
import { geocodeSearch } from './location-map-geocode';
import type { LatLon } from '@/lib/geo/reproject';
import { queryGroundHeight } from '@/lib/geo/ground-height';
import { createCesiumBridge } from '@/lib/geo/cesium-bridge';
import { useViewerStore } from '@/store';
import { loadCesium } from '../cesium/cesium-module';
import { CesiumViewerLifetime } from '../cesium/cesium-viewer-lifetime';
import { createCesiumViewer } from '../cesium/initCesiumViewer';
import { createOpenTerrain } from '../cesium/open-terrain';
import { addDataSourceLayer } from '../cesium/addDataSourceLayer';
import { createOsmBaseMap } from '../cesium/base-map-credit';
import { buildCesiumModelMatrix, loadCesiumModel, type CesiumModelGlbCache } from '../cesium/cesium-model-load';
import type { CesiumModelPrimitive } from '../cesium/cesium-model-renderable';
import { PLACEMENT_CITIES } from './PlacementCities';
import { insideArea, type GlobeProject, type GlobeSite } from './globe-site';

export type GroundPick = (signal: AbortSignal) => Promise<LatLon>;

export async function openPlacementGlobe(host: HTMLElement, project: GlobeProject, select: (point: LatLon, refine?: GroundPick) => void,
  retired: () => boolean, warn: () => void) {
  const C = await loadCesium();
  if (retired()) return;
  const state = useViewerStore.getState();
  const viewer = createCesiumViewer(C, host, state.cesiumIonToken);
  const lifetime = new CesiumViewerLifetime(viewer);
  const dispose = () => {
    lifetime.retire();
    viewer.destroy();
  };
  try {
    const { scene, camera, entities } = viewer;
    const controls = scene.screenSpaceCameraController;
    controls.minimumZoomDistance = 4;
    controls.enableCollisionDetection = true;
    scene.globe.depthTestAgainstTerrain = true;
    const imagery = createOsmBaseMap(C);
    viewer.imageryLayers.addImageryProvider(imagery);
    const { area, coordinateInfo, city } = project;
    const bounds = coordinateInfo?.originalBounds;
    const size = bounds ? Math.max(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y, bounds.max.z - bounds.min.z) : 100;
    const range = Math.max(140, size * 2.8);
    const duration = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 1.65;
    const position = (p: LatLon, h = 0) => C.Cartesian3.fromDegrees(p.lon, p.lat, h);
    const fly = (point: LatLon, distance: number, height = 0, pitch = -40) => {
      camera.flyToBoundingSphere(new C.BoundingSphere(position(point, height), 1), {
        duration, offset: new C.HeadingPitchRange(C.Math.toRadians(24), C.Math.toRadians(pitch), distance),
      });
    };
    const region = (animated = true) => {
      const destination = area ? C.Rectangle.fromDegrees(area.west, area.south, area.east, area.north)
        : C.Cartesian3.fromDegrees(city?.lon ?? 10, city?.lat ?? 25, 19_000_000);
      if (animated) camera.flyTo({ destination, duration });
      else camera.setView({ destination });
    };
    region(false);
    const pins = new Map<string, LatLon>();
    for (const location of PLACEMENT_CITIES) {
      if (!insideArea(location, area)) continue;
      const pin = entities.add({
        position: position(location),
        label: { text: location.name, font: 'bold 15px sans-serif', showBackground: true,
          heightReference: C.HeightReference.CLAMP_TO_GROUND,
          pixelOffset: new C.Cartesian2(0, -23), distanceDisplayCondition: new C.DistanceDisplayCondition(5000, 24_000_000) },
        point: { color: C.Color.CYAN, pixelSize: 10, outlineWidth: 2, outlineColor: C.Color.BLACK,
          heightReference: C.HeightReference.CLAMP_TO_GROUND,
          distanceDisplayCondition: new C.DistanceDisplayCondition(5000, 24_000_000) },
      });
      pins.set(pin.id, location);
    }
    const marker = entities.add({ show: false, point: {
      pixelSize: 14, color: C.Color.CYAN, outlineColor: C.Color.BLACK, outlineWidth: 3,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    } });
    const handler = viewer.screenSpaceEventHandler;
    handler.removeInputAction(C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    handler.setInputAction(({ position: pixel }: { position: import('cesium').Cartesian2 }) => {
      const picked = scene.pick(pixel)?.id;
      const label = pins.get(picked?.id);
      if (label && (picked !== marker || camera.positionCartographic.height > range * 4)) return select(label);
      const ray = camera.getPickRay(pixel);
      // Always target ground. A depth-buffer pick could hit the model's own
      // roof on the second click and shift the anchor by hundreds of metres.
      const hit = (ray && scene.globe.pick(ray, scene)) ?? camera.pickEllipsoid(pixel);
      if (!hit) return;
      const carto = C.Cartographic.fromCartesian(hit);
      const point = { lat: C.Math.toDegrees(carto.latitude), lon: C.Math.toDegrees(carto.longitude) };
      if (camera.positionCartographic.height > 100_000) fly(point, 24_000, 0, -76);
      else if (scene.globe.show || !ray) select(point);
      else {
        // Photorealistic tiles have no globe surface. Intersect the camera ray
        // with the local ground plane at ellipsoidal height, not the zero
        // ellipsoid (an oblique pick in Paris otherwise misses by ~100 m).
        select(point, async signal => {
          const near = await queryGroundHeight(point, signal);
          const ground = position(point, (near.ok ? near.height : 0) + egm96Undulation(point.lat, point.lon));
          const up = C.Ellipsoid.WGS84.geodeticSurfaceNormal(ground);
          const contact = up && C.IntersectionTests.rayPlane(ray, C.Plane.fromPointNormal(ground, up));
          if (!contact) throw new Error('No ground intersection at this viewing angle');
          const pin = C.Cartographic.fromCartesian(contact);
          return { lat: C.Math.toDegrees(pin.latitude), lon: C.Math.toDegrees(pin.longitude) };
        });
      }
    }, C.ScreenSpaceEventType.LEFT_CLICK);
    const source = state.cesiumDataSource;
    // This dialog can stay open across token changes.
    const tokenIsCurrent = () => useViewerStore.getState().cesiumIonToken === state.cesiumIonToken;
    let credits: import('cesium').Credit[] = [];
    const search = async (query: string) => {
      if (!lifetime.isLive(viewer)) return [];
      if (source !== 'google-photorealistic' || !state.cesiumIonToken || !tokenIsCurrent()) return geocodeSearch(query);
      const service = new C.IonGeocoderService({ scene, geocodeProviderType: C.IonGeocodeProviderType.GOOGLE });
      const results = await service.geocode(query);
      if (!lifetime.isLive(viewer)) return [];
      for (const credit of credits) viewer.creditDisplay.removeStaticCredit(credit);
      credits = results.flatMap(hit => C.GeocoderService.getCreditsFromResult(hit) ?? []);
      if (service.credit) credits.push(service.credit);
      for (const credit of credits) viewer.creditDisplay.addStaticCredit(credit);
      return results.map(({ displayName, destination }) => {
        const centre = destination instanceof C.Rectangle ? C.Rectangle.center(destination) : C.Cartographic.fromCartesian(destination);
        return { display_name: displayName, lat: C.Math.toDegrees(centre.latitude), lon: C.Math.toDegrees(centre.longitude) };
      });
    };
    if (state.cesiumTerrainEnabled && !state.cesiumIonToken) viewer.terrainProvider = createOpenTerrain(C, lifetime.host());
    else if (state.cesiumTerrainEnabled) {
      void C.createWorldTerrainAsync().then(terrain => {
        if (lifetime.isLive(viewer)) viewer.terrainProvider = terrain;
      }).catch(error => console.warn('[placement] Terrain unavailable', error));
    }
    if (state.cesiumIonToken && (source === 'google-photorealistic' || source === 'osm-buildings')) {
      void addDataSourceLayer(C, viewer, source, state.cesiumIonToken, lifetime, warn, tokenIsCurrent).then(layer => {
        if (!lifetime.isLive(viewer) || !tokenIsCurrent()) return;
        if (layer) {
          if (source === 'google-photorealistic') scene.globe.show = false;
          scene.requestRender();
        }
        else warn();
      });
    }
    const modelRef: { current: CesiumModelPrimitive | null } = { current: null };
    const glbCacheRef: { current: CesiumModelGlbCache } = { current: null };
    let revision = 0;
    const clear = () => {
      revision++;
      marker.show = false;
      if (modelRef.current) scene.primitives.remove(modelRef.current);
      modelRef.current = null;
      scene.requestRender();
    };
    const preview = async (site: GlobeSite, focus: boolean) => {
      const turn = ++revision;
      const cancelled = () => turn !== revision || !lifetime.isLive(viewer);
      const bridge = await createCesiumBridge(site.draft, project.crs, coordinateInfo, project.lengthUnitScale);
      if (!bridge || cancelled()) return false;
      const { height } = bridge.modelOrigin;
      const ground = (site.ground.ok ? site.ground.height : 0) + egm96Undulation(site.point.lat, site.point.lon);
      marker.position = new C.ConstantPositionProperty(position(site.point, ground));
      pins.set(marker.id, site.point);
      marker.show = true;
      if (focus) fly(site.point, range, height);
      if (modelRef.current) {
        modelRef.current.modelMatrix = buildCesiumModelMatrix(C, bridge, coordinateInfo);
        scene.requestRender();
        return true;
      }
      const geometryResult = state.models.get(project.modelId)?.geometryResult;
      if (!geometryResult) return false;
      await loadCesiumModel({
        Cesium: C, viewer, lifetime, bridge, coordinateInfo, modelRef, glbCacheRef, loadedKey: null,
        glbInput: { geometryResult, modelId: project.modelId, geometryContentVersion: state.geometryContentVersion, hiddenIds: state.hiddenEntities,
          isolatedIds: null, visibilityVersion: 0, ghostExceptIds: null, selectedIds: null, ghostVersion: 0 },
        isSuperseded: cancelled, onInstalled: () => scene.requestRender(),
      });
      return !cancelled() && !!modelRef.current;
    };
    return { dispose, preview, clear, region, fly, search, range, near: () => camera.positionCartographic.height < range * 4 };
  } catch (error) {
    dispose();
    throw error;
  }
}

export type PlacementScene = NonNullable<Awaited<ReturnType<typeof openPlacementGlobe>>>;
