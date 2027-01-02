/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Types, options, limits, and error definitions for Radiance daylight
 * simulation model export (.rad, .sky, .pts, .rif).
 */

export type RadianceExportErrorCode =
  | 'INVALID_OPTION'
  | 'NO_GEOMETRY'
  | 'LIMIT_EXCEEDED'
  | 'INVALID_BUNDLE';

export class RadianceExportError extends Error {
  readonly code: RadianceExportErrorCode;

  constructor(code: RadianceExportErrorCode, message: string) {
    super(message);
    this.name = 'RadianceExportError';
    this.code = code;
  }
}

/** Sky model for `sky.rad`. The CIE intermediate sky is not supported. */
export type RadianceSkyType = 'cie-clear' | 'cie-overcast' | 'uniform';

/** Precomputed topocentric solar angles (degrees, matching `@ifc-lite/solar`). */
export interface RadianceSunAngles {
  /** Degrees clockwise from true north (0–360). */
  azimuth: number;
  /** Degrees above the horizon (negative below). */
  altitude: number;
}

/** Options controlling Radiance daylight simulation export. */
export interface RadianceExportOptions {
  /** Logical model name written into comments and scene.rif (defaults to 'model'). */
  name?: string;
  /** Site latitude in decimal degrees, north positive (-90..90). Defaults to IfcSite or 47.3769. */
  latitude?: number;
  /** Site longitude in decimal degrees, east positive (-180..180). Defaults to IfcSite or 8.5417. */
  longitude?: number;
  /**
   * Site elevation in metres above sea level. Defaults to `IfcSite.RefElevation`
   * when using the model's site, or `0` when explicit `latitude`/`longitude` are
   * supplied without `elevation`.
   */
  elevation?: number;
  /** Simulation instant as UTC Date or ISO-8601 string. Defaults to 2026-03-21T12:00:00Z (equinox noon). */
  date?: Date | string;
  /** Sky distribution model (default 'cie-clear'). */
  skyType?: RadianceSkyType;
  /**
   * Linke turbidity of the 'cie-clear' sky in [1.5, 8.5] (default 3, Kasten scale).
   * Refused for other sky types. Values outside [2.01, 5.56] extrapolate direct
   * beam attenuation and emit a warning.
   */
  turbidity?: number;
  /** Horizontal illuminance in lux of the 'uniform' sky, which requires it. Refused for other skies. */
  horizontalIlluminance?: number;
  /** True north clockwise offset in degrees from model +Y (defaults to IFC TrueNorth/MapConversion or 0). */
  northAngle?: number;
  /** Ground reflectance in [0, 1] (default 0.2, a typical ground). */
  groundReflectance?: number;
  /** Optional precomputed solar position (for callers reusing `@ifc-lite/solar`). */
  sunPosition?: RadianceSunAngles;
  /** Sensor grid workplane height above each space floor in metres (default 0.8). */
  workplaneHeight?: number;
  /** Sensor grid point spacing in metres (default 0.5). */
  gridSpacing?: number;
  /** Perimeter setback from space walls in metres (default 0.5). */
  wallOffset?: number;
  /** Default visual transmittance [0.05..0.96] for glazing without explicit transparency (default 0.65). */
  defaultGlazingTransmittance?: number;
  /** Include a `scene.rif` control file tying the Radiance files together (default true). */
  includeRif?: boolean;
  /** Maximum triangles emitted across geometry + glazing before refusing (default 2_000_000). */
  maxTriangles?: number;
  /** Maximum total sensor grid points across all spaces before refusing (default 500_000). */
  maxSensorPoints?: number;
}

export type RadianceMaterialPrimitive = 'plastic' | 'metal' | 'glass' | 'trans';

export interface RadianceMaterialInfo {
  id: string;
  primitive: RadianceMaterialPrimitive;
  /** Linear-light RGB reflectance (0..1) for opaque/translucent materials, or RGB transmissivity for glass. */
  rgb: [number, number, number];
  /** Photopic reflectance (0.265*R + 0.670*G + 0.065*B) in [0, 1]. */
  reflectance: number;
  /** Visual transmittance in [0, 1] (0 for opaque materials). */
  transmittance: number;
  /** Radiance glass transmissivity tn (present for glass primitive). */
  transmissivity?: number;
  specularity: number;
  roughness: number;
  isGlazing: boolean;
  sourceLabel: string;
}

export interface RadianceSkyInfo {
  skyType: RadianceSkyType;
  latitude: number;
  longitude: number;
  elevation: number;
  northAngle: number;
  dateIso: string;
  solarAltitude: number;
  solarAzimuth: number;
  sunAboveHorizon: boolean;
  zenithRadiance: number;
  /** Linke turbidity used (clear sky only). */
  turbidity?: number;
  /** Horizontal illuminance in lux as supplied (uniform sky only). */
  horizontalIlluminance?: number;
  groundReflectance: number;
  locationSource: 'option' | 'ifc-site' | 'default';
}

export interface RadianceSensorPoint {
  position: [number, number, number];
  normal: [number, number, number];
}

export interface RadianceSpaceGrid {
  spaceId: number;
  globalId: string;
  name: string;
  storey: string;
  filename: string;
  floorElevation: number;
  workplaneElevation: number;
  areaM2: number;
  pointCount: number;
  points: RadianceSensorPoint[];
  ptsContent: string;
}

export interface RadianceExportStats {
  elementCount: number;
  opaqueTriangleCount: number;
  glazingTriangleCount: number;
  skippedDegenerateTriangles: number;
  materialCount: number;
  glazingMaterialCount: number;
  spaceCount: number;
  totalSensorPoints: number;
  boundsMin: [number, number, number];
  boundsMax: [number, number, number];
}

export interface RadianceExportResult {
  /** Map of relative path (e.g. 'materials.rad', 'geometry.rad', 'glazing.rad', 'sky.rad', 'scene.rif', 'grids/room_1.pts') to UTF-8 text. */
  files: Record<string, string>;
  materials: RadianceMaterialInfo[];
  grids: RadianceSpaceGrid[];
  sky: RadianceSkyInfo;
  stats: RadianceExportStats;
  warnings: string[];
}

export interface ParsedRadianceMaterial {
  modifier: string;
  primitive: string;
  id: string;
  args: number[];
}

export interface ParsedRadiancePolygon {
  materialId: string;
  id: string;
  vertices: Array<[number, number, number]>;
}

export interface ParsedRadianceBundle {
  files: Record<string, string>;
  materials: ParsedRadianceMaterial[];
  opaquePolygons: ParsedRadiancePolygon[];
  glazingPolygons: ParsedRadiancePolygon[];
  grids: Record<string, RadianceSensorPoint[]>;
  skyText: string;
  rifText?: string;
}

export const RADIANCE_DEFAULTS = {
  latitude: 47.3769,
  longitude: 8.5417,
  elevation: 0,
  dateIso: '2026-03-21T12:00:00.000Z',
  skyType: 'cie-clear' as RadianceSkyType,
  /** Default ground reflectance (20 % typical ground plane). */
  groundReflectance: 0.2,
  workplaneHeight: 0.8,
  gridSpacing: 0.5,
  wallOffset: 0.5,
  defaultGlazingTransmittance: 0.65,
  maxTriangles: 2_000_000,
  maxSensorPoints: 500_000,
  maxBundleUncompressedBytes: 256 * 1024 * 1024,
  maxBundleFiles: 4096,
} as const;
