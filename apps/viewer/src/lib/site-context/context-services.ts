/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where this build loads worldwide context from. Both loaders work without an operator:
 * the browser reads public sources directly (Mapterhorn terrain with Planetary Computer
 * Copernicus GLO-30 fallback; public Overture GeoParquet buildings). Configured service
 * URLs override the direct browser path and remain distinguishable for optional relays.
 */
export interface WorldwideContextServices {
  elevation: boolean;
  footprints: boolean;
}

export type ElevationServiceMode = 'browser-direct' | 'planetary-computer' | 'service';
export type FootprintServiceMode = 'browser-direct' | 'service';
export type FootprintPreviewMassingMode = 'planar' | 'source-heights' | 'estimated';

/** Ground-placement contract exposed to downstream worldwide UI/ingest callers. */
export interface FootprintGroundPolicy {
  mode: FootprintPreviewMassingMode;
  serviceMode: FootprintServiceMode;
  /** True only when an operator footprint service is configured and 3D massing is requested. */
  requiresLoadedGroundGrid: boolean;
  /** True when browser-direct footprints resolve ground from public terrain tiles (Mapterhorn -> Copernicus fallback). */
  resolvesGroundDirectly: boolean;
  /** Worldwide footprints are explicitly approximate previews (`context-heights-approximate`), never measured survey data. */
  approximatePreview: true;
  /** Unknown ground suppresses 3D placement with an explicit warning rather than falling back to Z=0. */
  suppresses3dWithoutGround: boolean;
}

type ServiceEnv = Pick<ImportMetaEnv, 'VITE_ELEVATION_SERVICE_URL' | 'VITE_FOOTPRINT_SERVICE_URL'>;

/** Both worldwide loaders are available in static builds with no operator service prerequisite. */
export function worldwideContextServices(): WorldwideContextServices {
  return { elevation: true, footprints: true };
}

/** Optional operator-configured endpoints; distinct from the always-available browser-direct baseline. */
export function configuredContextServices(env: ServiceEnv = import.meta.env ?? {}): WorldwideContextServices {
  const elev = env.VITE_ELEVATION_SERVICE_URL?.trim() ?? '';
  return {
    elevation: Boolean(elev) && elev !== 'planetary-computer',
    footprints: Boolean(env.VITE_FOOTPRINT_SERVICE_URL?.trim()),
  };
}

export function elevationServiceMode(env: Pick<ImportMetaEnv, 'VITE_ELEVATION_SERVICE_URL'> = import.meta.env ?? {}): ElevationServiceMode {
  const endpoint = env.VITE_ELEVATION_SERVICE_URL?.trim();
  if (!endpoint) return 'browser-direct';
  if (endpoint === 'planetary-computer') return 'planetary-computer';
  return 'service';
}

export function footprintServiceMode(env: Pick<ImportMetaEnv, 'VITE_FOOTPRINT_SERVICE_URL'> = import.meta.env ?? {}): FootprintServiceMode {
  return env.VITE_FOOTPRINT_SERVICE_URL?.trim() ? 'service' : 'browser-direct';
}

/** Explicit ground-placement and approximate-preview contract for footprint callers. */
export function footprintGroundPolicy(
  mode: FootprintPreviewMassingMode,
  env: Pick<ImportMetaEnv, 'VITE_FOOTPRINT_SERVICE_URL'> = import.meta.env ?? {},
): FootprintGroundPolicy {
  const serviceMode = footprintServiceMode(env);
  const wants3d = mode !== 'planar';
  return {
    mode,
    serviceMode,
    requiresLoadedGroundGrid: wants3d && serviceMode === 'service',
    resolvesGroundDirectly: wants3d && serviceMode === 'browser-direct',
    approximatePreview: true,
    suppresses3dWithoutGround: wants3d,
  };
}

/**
 * Esri World Imagery outside Switzerland stays off until Esri's terms for this use are confirmed.
 * A build turns it on with `VITE_ESRI_WORLD_IMAGERY=confirmed`.
 */
export function worldwideImageryAllowed(flag: string | undefined = import.meta.env?.VITE_ESRI_WORLD_IMAGERY): boolean {
  return flag?.trim() === 'confirmed';
}

/** Planner capabilities for worldwide loaders; browser-direct builds offer both without operator services. */
export function contextServiceCapabilities(services = worldwideContextServices()): string[] {
  return [
    ...(services.elevation ? ['elevation-relay'] : []),
    ...(services.footprints ? ['footprint-service'] : []),
  ];
}
