/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import proj4 from 'proj4';
import { egm96Undulation } from '@ifc-lite/geo';
import { decodeContextSnapshotGlb, type ContextSnapshot } from '@ifc-lite/site-context';
import { prepareRegionalContextFile } from '@/hooks/ingest/regionalContextClient';
import { geodeticToEcef } from '@/lib/geo/geo-ecef';
import { geographicBox, requestCell } from '@/lib/site-context/request-boxes';
import { creditLink, onScreenCredit } from './base-map-credit';

type Vec3 = [number, number, number];

export const OPEN_BUILDINGS_RADIUS = 500;

/** The UTM zone of a place, whose metres run east and north to within a few degrees. */
export function utmAt(lon: number, lat: number): { crs: string; definition: string } {
  const zone = Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1)), south = lat < 0;
  return { crs: `EPSG:${(south ? 32700 : 32600) + zone}`, definition: `+proj=utm +zone=${zone}${south ? ' +south' : ''} +datum=WGS84 +units=m +no_defs` };
}

/**
 * Column-major matrix from metres around `origin` in a projected frame to the globe. One matrix serves a
 * whole site: at 500 m the Earth falls 2 cm away from it.
 */
export function siteToGlobe([east, north]: readonly [number, number], definition: string): number[] {
  const at = (e: number, n: number, height = 0): Vec3 => {
    const [lon, lat] = proj4(definition, 'EPSG:4326', [e, n]);
    const point: Vec3 = [0, 0, 0];
    // Building heights are above sea level; the globe counts from the ellipsoid.
    geodeticToEcef(lat, lon, egm96Undulation(lat, lon) + height, point);
    return point;
  };
  const reach = 100, origin = at(east, north);
  const axis = (point: Vec3) => point.map((value, index) => (value - origin[index]) / reach);
  return [...axis(at(east + reach, north)), 0, ...axis(at(east, north + reach)), 0, ...axis(at(east, north, reach)), 0, ...origin, 1];
}

/** All buildings of a snapshot as one mesh in metres around the snapshot's plan origin. */
export function mergeBuildings(snapshot: ContextSnapshot): { positions: Float64Array; normals: Float32Array; indices: Uint32Array } {
  const [east, north] = snapshot.frame.origin;
  const features = snapshot.layers.flatMap(layer => layer.features.flatMap(({ origin, mesh }) => (mesh ? [{ origin, mesh }] : [])));
  const positions = new Float64Array(features.reduce((sum, { mesh }) => sum + mesh.positions.length, 0));
  const normals = new Float32Array(positions.length);
  const indices = new Uint32Array(features.reduce((sum, { mesh }) => sum + mesh.indices.length, 0));
  let at = 0, index = 0;
  for (const { origin, mesh } of features) {
    const first = at / 3;
    for (let i = 0; i < mesh.indices.length; i++) indices[index++] = first + mesh.indices[i];
    normals.set(mesh.normals, at);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      positions[at++] = origin[0] - east + mesh.positions[i];
      positions[at++] = origin[1] - north + mesh.positions[i + 1];
      positions[at++] = origin[2] + mesh.positions[i + 2];
    }
  }
  return { positions, normals, indices };
}

export interface OpenBuildingsResult {
  primitive: import('cesium').Primitive;
  complete: boolean;
}

/** The last place's buildings. They are the globe's largest download, and it is rebuilt on every switch. */
let kept: { key: string; file: File } | undefined;

/** The Site panel's Overture buildings around a place, as one object for the globe. Null where none are mapped. */
export async function loadOpenBuildings(C: typeof import('cesium'), place: { latitude: number; longitude: number },
  signal: AbortSignal, prepare: typeof prepareRegionalContextFile = prepareRegionalContextFile): Promise<OpenBuildingsResult | null> {
  const { crs, definition } = utmAt(place.longitude, place.latitude);
  const bounds = geographicBox(requestCell(place.longitude, place.latitude), OPEN_BUILDINGS_RADIUS);
  const key = [crs, ...bounds].join();
  const file = kept?.key === key ? kept.file : await prepare({ provider: 'prepared-footprints', bounds, targetCrs: crs, massing: 'estimated' }, signal);
  const snapshot = await decodeContextSnapshotGlb(new Uint8Array(await file.arrayBuffer()));
  signal.throwIfAborted();
  const complete = snapshot.layers.length > 0 && snapshot.layers.every((layer) => layer.complete);
  if (complete) kept = { key, file };
  const { positions, normals, indices } = mergeBuildings(snapshot);
  if (!indices.length) return null;
  const { Cartesian3, ComponentDatatype, GeometryAttribute } = C;
  const geometry = new C.Geometry({
    attributes: Object.assign(new C.GeometryAttributes(), {
      position: new GeometryAttribute({ componentDatatype: ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: positions }),
      normal: new GeometryAttribute({ componentDatatype: ComponentDatatype.FLOAT, componentsPerAttribute: 3, values: normals }),
    }),
    indices, primitiveType: C.PrimitiveType.TRIANGLES, boundingSphere: C.BoundingSphere.fromVertices(Array.from(positions), Cartesian3.ZERO),
  });
  const primitive = new C.Primitive({
    geometryInstances: new C.GeometryInstance({
      geometry, modelMatrix: C.Matrix4.fromArray(siteToGlobe([snapshot.frame.origin[0], snapshot.frame.origin[1]], definition)),
      attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString('#b3b0a9')) },
    }),
    appearance: new C.PerInstanceColorAppearance({ translucent: false, closed: false }),
    asynchronous: false, allowPicking: false, shadows: C.ShadowMode.DISABLED,
  });
  return { primitive, complete };
}

export function openBuildingsCredit(C: typeof import('cesium')): import('cesium').Credit {
  return onScreenCredit(C, creditLink('https://docs.overturemaps.org/attribution/', 'Buildings © OpenStreetMap contributors, Overture Maps Foundation'));
}
