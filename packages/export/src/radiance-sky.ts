/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Radiance sky generator (`sky.rad`) for `@ifc-lite/export`.
 *
 * Orchestrates option/date validation, `IfcSite`/`TrueNorth` extraction from
 * `IfcDataStore`, solar position via `@ifc-lite/solar`, CIE sky radiometry
 * (`./radiance-cie-sky.js`), and Radiance `.rad` serialization.
 */

import { sunPosition } from '@ifc-lite/solar';
import { EntityExtractor, resolveEntityLengthUnitScale, type IfcDataStore } from '@ifc-lite/parser';
import {
  RADIANCE_DEFAULTS,
  RadianceExportError,
  type RadianceExportOptions,
  type RadianceSkyInfo,
  type RadianceSkyType,
  type RadianceSunAngles,
} from './radiance-types.js';
import {
  CLEAR_SKY_ALTITUDE_MAX_DEG,
  CLEAR_SKY_ALTITUDE_MIN_DEG,
  DEFAULT_TURBIDITY,
  TURBIDITY_INPUT_MAX,
  TURBIDITY_INPUT_MIN,
  TURBIDITY_VALID_MAX,
  TURBIDITY_VALID_MIN,
  computeClearSkyRadiances,
  computeOvercastSkyRadiances,
  computeUniformSkyRadiances,
  dayOfYearUtc,
  formatSkyRad,
  sunDirectionInModelFrame,
  type SkyRadianceResult,
} from './radiance-cie-sky.js';

export interface GeneratedRadianceSky {
  skyRad: string;
  info: RadianceSkyInfo;
  warnings: string[];
}

const VALID_SKY_TYPES: ReadonlySet<string> = new Set<RadianceSkyType>([
  'cie-clear',
  'cie-overcast',
  'uniform',
]);

const ISO_DATETIME_WITH_TZ_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

interface ExtractedSiteMetadata {
  latitude?: number;
  longitude?: number;
  elevation?: number;
  northAngle?: number;
}

function invalidOption(message: string): never {
  throw new RadianceExportError('INVALID_OPTION', message);
}

function assertFiniteInRange(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    invalidOption(`Option '${name}' must be a finite number in [${min}, ${max}]; got ${String(value)}.`);
  }
  return value;
}

function assertFiniteNumber(name: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    invalidOption(`Option '${name}' must be a finite number; got ${String(value)}.`);
  }
  return value;
}

function parseStrictUtcDate(input: Date | string | undefined): Date {
  if (input === undefined) return new Date(RADIANCE_DEFAULTS.dateIso);
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) invalidOption("Option 'date' must be a valid Date.");
    return new Date(input.getTime());
  }
  if (typeof input !== 'string') {
    invalidOption("Option 'date' must be a Date or ISO-8601 string with an explicit timezone ('Z' or '±HH:MM').");
  }
  const trimmed = input.trim();
  const match = ISO_DATETIME_WITH_TZ_RE.exec(trimmed);
  if (!match) {
    invalidOption(`Option 'date' must be an ISO-8601 date-time string with an explicit timezone ('Z' or '±HH:MM'); got ${JSON.stringify(input)}.`);
  }
  const [year, month, day, hour, minute] = [
    Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5]),
  ];
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > maxDay || hour > 23 || minute > 59 || second > 59) {
    invalidOption(`Option 'date' contains an out-of-range calendar or clock component: ${JSON.stringify(input)}.`);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    invalidOption(`Option 'date' could not be parsed as a valid timestamp: ${JSON.stringify(input)}.`);
  }
  return parsed;
}

function validateSunPositionOverride(input: RadianceSunAngles): RadianceSunAngles {
  if (typeof input !== 'object' || input === null) {
    invalidOption("Option 'sunPosition' must be an object with finite 'altitude' and 'azimuth'.");
  }
  const altitude = assertFiniteInRange('sunPosition.altitude', input.altitude, -90, 90);
  const rawAzimuth = assertFiniteNumber('sunPosition.azimuth', input.azimuth);
  return { altitude, azimuth: ((rawAzimuth % 360) + 360) % 360 };
}

function unwrapStepNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (
    Array.isArray(value) && value.length === 2 &&
    typeof value[0] === 'string' && typeof value[1] === 'number' && Number.isFinite(value[1])
  ) {
    return value[1];
  }
  return undefined;
}

function decodeCompoundPlaneAngle(value: unknown): number | undefined {
  if (!Array.isArray(value) || value.length < 3) return undefined;
  const d = unwrapStepNumber(value[0]);
  const m = unwrapStepNumber(value[1]);
  const s = unwrapStepNumber(value[2]);
  const u = value.length > 3 ? unwrapStepNumber(value[3]) : 0;
  if (d === undefined || m === undefined || s === undefined || u === undefined) return undefined;
  const isNeg = (n: number): boolean => n < 0 || Object.is(n, -0);
  const sign = isNeg(d) || isNeg(m) || isNeg(s) || isNeg(u) ? -1 : 1;
  return sign * (Math.abs(d) + Math.abs(m) / 60 + (Math.abs(s) + Math.abs(u) / 1_000_000) / 3600);
}

/** Metres per length unit of the project that owns the site (#14634). */
function siteLengthScale(store: IfcDataStore, siteId: number): number {
  const { source, entityIndex, relationships, lengthUnitScale } = store;
  // @raw-entity-enumeration-ok the unit assignments belong to the projects of the parsed file; a session creates no project
  const own = relationships && (entityIndex.byType.get('IFCPROJECT')?.length ?? 0) > 1
    ? resolveEntityLengthUnitScale(source, entityIndex, relationships, siteId) : lengthUnitScale;
  return typeof own === 'number' && Number.isFinite(own) && own > 0 ? own : 1;
}

function extractSiteMetadata(store: IfcDataStore | undefined): ExtractedSiteMetadata {
  if (!store) return {};
  const result: ExtractedSiteMetadata = {};

  if (store.source && store.source.length > 0 && store.entityIndex) {
    const extractor = new EntityExtractor(store.source);
    const { byId, byType } = store.entityIndex;
    const lookupEntity = (id: number) => {
      const ref = byId.get(id) ?? store.deferredEntityIndex?.get(id);
      return ref ? extractor.extractEntity(ref) : null;
    };

    for (const siteId of byType.get('IFCSITE') ?? []) {
      const site = lookupEntity(siteId);
      if (!site?.attributes) continue;
      const lat = decodeCompoundPlaneAngle(site.attributes[9]);
      const lon = decodeCompoundPlaneAngle(site.attributes[10]);
      if (lat === undefined || lon === undefined || lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
      result.latitude = lat;
      result.longitude = lon;
      const rawElev = unwrapStepNumber(site.attributes[11]);
      if (rawElev !== undefined) result.elevation = rawElev * siteLengthScale(store, siteId);
      break;
    }

    const contexts = (byType.get('IFCGEOMETRICREPRESENTATIONCONTEXT') ?? [])
      .map(lookupEntity)
      .filter((entity): entity is NonNullable<typeof entity> => entity !== null);
    const preferredContext =
      contexts.find(
        (e) => unwrapStepNumber(e.attributes[2]) === 3 && String(e.attributes[1] ?? '').toLowerCase() === 'model',
      ) ??
      contexts.find((e) => unwrapStepNumber(e.attributes[2]) === 3) ??
      contexts[0];

    const trueNorthRef = preferredContext ? unwrapStepNumber(preferredContext.attributes[5]) : undefined;
    if (trueNorthRef !== undefined && Number.isInteger(trueNorthRef)) {
      const ratios = lookupEntity(trueNorthRef)?.attributes[0];
      if (Array.isArray(ratios) && ratios.length >= 2) {
        const nx = unwrapStepNumber(ratios[0]);
        const ny = unwrapStepNumber(ratios[1]);
        if (nx !== undefined && ny !== undefined && Math.hypot(nx, ny) > 0) {
          result.northAngle = (Math.atan2(nx, ny) * 180) / Math.PI;
        }
      }
    }

    if (result.northAngle === undefined) {
      const convIds = [
        ...(byType.get('IFCMAPCONVERSION') ?? []),
        ...(byType.get('IFCMAPCONVERSIONSCALED') ?? []),
      ];
      if (convIds.length > 1) {
        convIds.sort((a, b) => (byId.get(a)?.byteOffset ?? Infinity) - (byId.get(b)?.byteOffset ?? Infinity));
      }
      for (const convId of convIds) {
        const conv = lookupEntity(convId);
        const absc = conv?.attributes ? unwrapStepNumber(conv.attributes[5]) : undefined;
        const ordi = conv?.attributes ? unwrapStepNumber(conv.attributes[6]) : undefined;
        if (absc !== undefined && ordi !== undefined && Math.hypot(absc, ordi) > 0) {
          result.northAngle = (Math.atan2(ordi, absc) * 180) / Math.PI;
          break;
        }
      }
    }
  }

  const mc = store.georeferencing?.mapConversion;
  if (mc) {
    if (result.latitude === undefined && store.georeferencing?.source === 'siteLocation') {
      const lat = mc.northings;
      const lon = mc.eastings;
      if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
        result.latitude = lat;
        result.longitude = lon;
        if (Number.isFinite(mc.orthogonalHeight)) result.elevation = mc.orthogonalHeight;
      }
    }
    if (
      result.northAngle === undefined &&
      mc.xAxisAbscissa !== undefined && mc.xAxisOrdinate !== undefined &&
      Number.isFinite(mc.xAxisAbscissa) && Number.isFinite(mc.xAxisOrdinate) &&
      Math.hypot(mc.xAxisAbscissa, mc.xAxisOrdinate) > 0
    ) {
      result.northAngle = (Math.atan2(mc.xAxisOrdinate, mc.xAxisAbscissa) * 180) / Math.PI;
    }
  }

  return result;
}

/**
 * Generate a complete Radiance sky description (`sky.rad`) and metadata summary
 * from export options and optional `IfcDataStore` site metadata.
 */
export function generateRadianceSky(
  options: RadianceExportOptions,
  store?: IfcDataStore,
): GeneratedRadianceSky {
  const skyType: RadianceSkyType = options.skyType ?? RADIANCE_DEFAULTS.skyType;
  if (typeof skyType !== 'string' || !VALID_SKY_TYPES.has(skyType)) {
    invalidOption(`Unsupported skyType '${String(skyType)}'. Supported values: 'cie-clear', 'cie-overcast', 'uniform'.`);
  }

  const hasLat = options.latitude !== undefined;
  const hasLon = options.longitude !== undefined;
  if (hasLat !== hasLon) {
    invalidOption("Options 'latitude' and 'longitude' must both be provided together.");
  }
  const optLat = hasLat ? assertFiniteInRange('latitude', options.latitude, -90, 90) : undefined;
  const optLon = hasLon ? assertFiniteInRange('longitude', options.longitude, -180, 180) : undefined;
  const optElev = options.elevation !== undefined ? assertFiniteNumber('elevation', options.elevation) : undefined;
  const optNorth = options.northAngle !== undefined ? assertFiniteNumber('northAngle', options.northAngle) : undefined;
  const groundReflectance = assertFiniteInRange(
    'groundReflectance',
    options.groundReflectance ?? RADIANCE_DEFAULTS.groundReflectance,
    0,
    1,
  );

  if (options.turbidity !== undefined && skyType !== 'cie-clear') {
    invalidOption(`Option 'turbidity' is only valid when skyType is 'cie-clear' (got '${skyType}').`);
  }
  const turbidity =
    skyType === 'cie-clear'
      ? assertFiniteInRange('turbidity', options.turbidity ?? DEFAULT_TURBIDITY, TURBIDITY_INPUT_MIN, TURBIDITY_INPUT_MAX)
      : undefined;

  if (options.horizontalIlluminance !== undefined && skyType !== 'uniform') {
    invalidOption(`Option 'horizontalIlluminance' is only valid when skyType is 'uniform' (got '${skyType}').`);
  }
  let horizontalIlluminance: number | undefined;
  if (skyType === 'uniform') {
    const val = assertFiniteNumber('horizontalIlluminance', options.horizontalIlluminance);
    if (val <= 0) invalidOption(`Option 'horizontalIlluminance' must be strictly positive (> 0); got ${val}.`);
    horizontalIlluminance = val;
  }

  const date = parseStrictUtcDate(options.date);
  const dateIso = date.toISOString();
  const sunOverride = options.sunPosition !== undefined ? validateSunPositionOverride(options.sunPosition) : undefined;

  const warnings: string[] = [];
  const site = extractSiteMetadata(store);

  let latitude: number;
  let longitude: number;
  let elevation: number;
  let locationSource: RadianceSkyInfo['locationSource'];

  if (optLat !== undefined && optLon !== undefined) {
    latitude = optLat;
    longitude = optLon;
    elevation = optElev ?? RADIANCE_DEFAULTS.elevation;
    locationSource = 'option';
  } else if (site.latitude !== undefined && site.longitude !== undefined) {
    latitude = site.latitude;
    longitude = site.longitude;
    elevation = optElev ?? site.elevation ?? RADIANCE_DEFAULTS.elevation;
    locationSource = 'ifc-site';
  } else {
    latitude = RADIANCE_DEFAULTS.latitude;
    longitude = RADIANCE_DEFAULTS.longitude;
    elevation = optElev ?? RADIANCE_DEFAULTS.elevation;
    locationSource = 'default';
    warnings.push(
      `No IfcSite RefLatitude/RefLongitude found; using default location (${RADIANCE_DEFAULTS.latitude}, ${RADIANCE_DEFAULTS.longitude}).`,
    );
  }

  const rawNorthAngle = optNorth ?? site.northAngle ?? 0;
  const northAngle = Object.is(rawNorthAngle, -0) ? 0 : rawNorthAngle;

  const solar = sunOverride ?? sunPosition(date, latitude, longitude);
  const solarAltitude = solar.altitude;
  const solarAzimuth = solar.azimuth;
  const sunAboveHorizon = solarAltitude > 0;
  const sunDir = sunDirectionInModelFrame(solarAzimuth, solarAltitude, northAngle);

  let radiances: SkyRadianceResult;
  if (skyType === 'uniform' && horizontalIlluminance !== undefined) {
    radiances = computeUniformSkyRadiances(horizontalIlluminance, groundReflectance);
  } else if (skyType === 'cie-overcast') {
    if (!sunAboveHorizon) {
      warnings.push(
        `Sun is below the horizon (altitude ${solarAltitude.toFixed(2)} deg); emitting zero overcast sky and ground radiance.`,
      );
    }
    radiances = computeOvercastSkyRadiances(solarAltitude, groundReflectance);
  } else {
    const clearTurbidity = turbidity ?? DEFAULT_TURBIDITY;
    if (clearTurbidity < TURBIDITY_VALID_MIN || clearTurbidity > TURBIDITY_VALID_MAX) {
      warnings.push(
        `Turbidity ${clearTurbidity} is outside the ${TURBIDITY_VALID_MIN} to ${TURBIDITY_VALID_MAX} validated range of Molineaux et al. (1995); luminous turbidity conversion is extrapolated.`,
      );
    }
    if (!sunAboveHorizon) {
      warnings.push(
        `Sun is below the horizon (altitude ${solarAltitude.toFixed(2)} deg); emitting zero clear sky and ground radiance.`,
      );
    } else if (solarAltitude < CLEAR_SKY_ALTITUDE_MIN_DEG || solarAltitude > CLEAR_SKY_ALTITUDE_MAX_DEG) {
      const detail =
        solarAltitude > CLEAR_SKY_ALTITUDE_MAX_DEG
          ? `clamping zenith luminance altitude to ${CLEAR_SKY_ALTITUDE_MAX_DEG} deg`
          : 'zenith luminance near the horizon may be extrapolated';
      warnings.push(
        `Sun altitude ${solarAltitude.toFixed(2)} deg is outside the ${CLEAR_SKY_ALTITUDE_MIN_DEG} to ${CLEAR_SKY_ALTITUDE_MAX_DEG} deg range of Karayel et al. (1984); ${detail}.`,
      );
    }
    radiances = computeClearSkyRadiances(solarAltitude, elevation, clearTurbidity, groundReflectance, dayOfYearUtc(date));
  }

  const info: RadianceSkyInfo = {
    skyType,
    latitude,
    longitude,
    elevation,
    northAngle,
    dateIso,
    solarAltitude,
    solarAzimuth,
    sunAboveHorizon,
    zenithRadiance: radiances.zenithRadiance,
    groundReflectance,
    locationSource,
    ...(turbidity !== undefined ? { turbidity } : {}),
    ...(horizontalIlluminance !== undefined ? { horizontalIlluminance } : {}),
  };

  return { skyRad: formatSkyRad(info, radiances, sunDir), info, warnings };
}
