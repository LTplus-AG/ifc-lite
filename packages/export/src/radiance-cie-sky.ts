/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure photometric/radiometric CIE sky math and Radiance `sky.rad` formatting.
 *
 * Clean-room implementation derived solely from published scientific literature,
 * international standards, and `gensky(1)` manual-page parameter conventions:
 * - Kittler, R. (1967) / ISO 15469:2004 (CIE Standard Clear Sky distribution)
 * - Moon, P. & Spencer, D. E. (1942) / ISO 15469:2004 (CIE Standard Overcast Sky)
 * - Karayel, Navvab, Ne'eman & Selkowitz (LBL-15622 1983 / Energy & Buildings 6(3), 1984)
 * - Kasten (1980), Kasten & Young (1989), Ineichen & Perez (2002) (optical air mass)
 * - Molineaux, Ineichen & Delaunay (Solar Energy 55(2), 1995) (direct luminous attenuation)
 * - Ward & Shakespeare (1998, Rendering with Radiance Ch. 6) & `gensky(1)` conventions
 */

import type { RadianceSkyInfo, RadianceSkyType } from './radiance-types.js';

const DEG_TO_RAD = Math.PI / 180;

/** Radiance white-light luminous efficacy convention (Ward & Shakespeare 1998, Ch. 6). */
export const RADIANCE_LUMINOUS_EFFICACY = 179;

/** Apparent angular diameter of the solar disk in degrees (`gensky(1)`). */
export const SOLAR_DISK_DIAMETER_DEG = 0.533;

/** Solid angle of the 0.533 deg solar disk cone in steradians: 2*pi*(1 - cos(theta/2)). */
export const SOLAR_DISK_SOLID_ANGLE_SR =
  2 * Math.PI * (1 - Math.cos(SOLAR_DISK_DIAMETER_DEG * 0.5 * DEG_TO_RAD));

/** Extraterrestrial luminous solar constant in lux (CIE / IDMP / Molineaux et al. 1995). */
export const EXTRATERRESTRIAL_ILLUMINANCE_LUX = 133_800;

/** Validated solar altitude bounds (deg) of Karayel et al. (1983/1984) clear-sky zenith model. */
export const CLEAR_SKY_ALTITUDE_MIN_DEG = 2;
export const CLEAR_SKY_ALTITUDE_MAX_DEG = 75;

/** Input bounds and default for Linke turbidity (original Kasten 1980 scale). */
export const TURBIDITY_INPUT_MIN = 1.5;
export const TURBIDITY_INPUT_MAX = 8.5;
export const DEFAULT_TURBIDITY = 3;

/** Validated Linke turbidity range of the Molineaux et al. (1995) luminous conversion. */
export const TURBIDITY_VALID_MIN = 2.01;
export const TURBIDITY_VALID_MAX = 5.56;

const BAROMETRIC_SCALE_HEIGHT_M = 8434.5;
const KITTLER_ZENITH_GRADATION = 1 - Math.exp(-0.32);

const SKY_BRIGHT_SELECTOR: Record<RadianceSkyType, number> = {
  'cie-clear': 1,
  'cie-overcast': 2,
  uniform: 3,
};

/** Unit direction vector in Radiance Z-up right-handed model coordinates. */
export interface RadianceDirection {
  dx: number;
  dy: number;
  dz: number;
}

/** Computed radiometric quantities in W/(sr*m^2) for Radiance `skybright.cal` and `solar`. */
export interface SkyRadianceResult {
  zenithRadiance: number;
  groundRadiance: number;
  normFactor: number;
  solarRadiance: number;
}

/**
 * Convert solar compass azimuth and altitude into a unit direction vector in the
 * Radiance right-handed Z-up model frame (+X East, +Y North, +Z Up at northAngle = 0).
 *
 * `northAngleDeg` is measured clockwise from model +Y to True North (matching IFC
 * `TrueNorth` = `(sin θ, cos θ)` and `IfcMapConversion` turn `θ`), so a direction at
 * true compass azimuth `az` sits at model azimuth `az + northAngleDeg` CW from model +Y.
 */
export function sunDirectionInModelFrame(
  solarAzimuthDeg: number,
  solarAltitudeDeg: number,
  northAngleDeg: number,
): RadianceDirection {
  const modelAzRad = (solarAzimuthDeg + northAngleDeg) * DEG_TO_RAD;
  const altRad = solarAltitudeDeg * DEG_TO_RAD;
  const cosAlt = Math.cos(altRad);
  const dx = Math.sin(modelAzRad) * cosAlt;
  const dy = Math.cos(modelAzRad) * cosAlt;
  const dz = Math.sin(altRad);
  const len = Math.hypot(dx, dy, dz);
  if (len === 0) return { dx: 0, dy: 0, dz: 1 };
  return { dx: dx / len, dy: dy / len, dz: dz / len };
}

/** 1-based UTC day of year (1..366) for Earth-Sun orbital eccentricity correction. */
export function dayOfYearUtc(date: Date): number {
  const startOfYear = Date.UTC(date.getUTCFullYear(), 0, 0);
  const currentUtcDay = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return Math.max(1, Math.round((currentUtcDay - startOfYear) / 86_400_000));
}

/**
 * Pressure-corrected relative optical air mass (Kasten & Young 1989; barometric
 * elevation scaling with 8434.5 m scale height per Kasten 1980 / Ineichen & Perez 2002).
 */
export function relativeOpticalAirMass(altitudeDeg: number, elevationMetres: number): number {
  const clampedAlt = Math.max(0, Math.min(90, altitudeDeg));
  const altRad = clampedAlt * DEG_TO_RAD;
  const seaLevelMass =
    1 / (Math.sin(altRad) + 0.50572 * Math.pow(clampedAlt + 6.07995, -1.6364));
  const clampedElev = Math.max(-1000, Math.min(20_000, elevationMetres));
  return seaLevelMass * Math.exp(-clampedElev / BAROMETRIC_SCALE_HEIGHT_M);
}

/**
 * CIE Standard Clear Sky zenith luminance in cd/m^2 (Karayel et al. 1983/1984):
 * `L_z = 1000 * ((1.376 * T_L - 1.81) * tan(min(alpha_s, 75 deg)) + 0.38)`.
 */
export function cieClearZenithLuminance(altitudeDeg: number, turbidity: number): number {
  const clampedAltRad =
    Math.max(0, Math.min(CLEAR_SKY_ALTITUDE_MAX_DEG, altitudeDeg)) * DEG_TO_RAD;
  const zenithKcdM2 = (1.376 * turbidity - 1.81) * Math.tan(clampedAltRad) + 0.38;
  return Math.max(0, zenithKcdM2 * 1000);
}

/** CIE Standard Overcast Sky zenith luminance in cd/m^2 (Karayel et al. 1983/1984). */
export function cieOvercastZenithLuminance(altitudeDeg: number): number {
  const altRad = Math.max(0, Math.min(90, altitudeDeg)) * DEG_TO_RAD;
  return 123 + 8600 * Math.sin(altRad);
}

/**
 * Kittler (1967) / ISO 15469 CIE Clear Sky zenith normalization denominator:
 * `(1 - exp(-0.32)) * (0.91 + 10 * exp(-3 * Z_s) + 0.45 * cos^2(Z_s))`.
 */
export function cieClearNormalizationFactor(altitudeDeg: number): number {
  const clampedAltRad = Math.max(0, Math.min(90, altitudeDeg)) * DEG_TO_RAD;
  const solarZenithRad = Math.PI / 2 - clampedAltRad;
  const cosZs = Math.sin(clampedAltRad);
  const indicatrix = 0.91 + 10 * Math.exp(-3 * solarZenithRad) + 0.45 * cosZs * cosZs;
  return KITTLER_ZENITH_GRADATION * indicatrix;
}

/**
 * Diffuse horizontal illuminance (lux) of the Kittler (1967) CIE Clear Sky via
 * 24x24 midpoint quadrature over `mu = cos(Z) in (0, 1]` and relative azimuth `[0, pi]`.
 */
export function cieClearDiffuseHorizontalIlluminance(
  zenithLuminanceCdM2: number,
  altitudeDeg: number,
): number {
  if (zenithLuminanceCdM2 <= 0) return 0;
  const norm = cieClearNormalizationFactor(altitudeDeg);
  const altRad = Math.max(0, Math.min(90, altitudeDeg)) * DEG_TO_RAD;
  const sinAlt = Math.sin(altRad);
  const cosAlt = Math.cos(altRad);
  const muSteps = 24;
  const phiSteps = 24;
  const dMu = 1 / muSteps;
  const dPhi = Math.PI / phiSteps;
  let integral = 0;

  for (let i = 0; i < muSteps; i++) {
    const mu = (i + 0.5) * dMu;
    const sinTheta = Math.sqrt(Math.max(0, 1 - mu * mu));
    const gradation = 1 - Math.exp(-0.32 / mu);
    let phiSum = 0;
    for (let j = 0; j < phiSteps; j++) {
      const cosPhi = Math.cos((j + 0.5) * dPhi);
      const cosChi = Math.max(-1, Math.min(1, mu * sinAlt + sinTheta * cosAlt * cosPhi));
      const chi = Math.acos(cosChi);
      phiSum += 0.91 + 10 * Math.exp(-3 * chi) + 0.45 * cosChi * cosChi;
    }
    integral += mu * gradation * phiSum * dPhi;
  }

  return ((2 * zenithLuminanceCdM2) / norm) * integral * dMu;
}

/**
 * Direct normal solar illuminance (lux) from Kasten-scale Linke turbidity
 * (Molineaux, Ineichen & Delaunay 1995; validated on `T_L in [2.01, 5.56]`):
 * `T_Lv = (T_L - 1.1) / 0.91`, `delta_Rv(m) = 1 / (9.9 + 0.043 * m)`.
 */
export function directNormalSolarIlluminance(
  altitudeDeg: number,
  elevationMetres: number,
  turbidity: number,
  dayOfYear: number,
): number {
  if (altitudeDeg <= 0) return 0;
  const m = relativeOpticalAirMass(altitudeDeg, elevationMetres);
  const luminousRayleighOpticalDepth = 1 / (9.9 + 0.043 * m);
  const luminousTurbidity = Math.max(0.1, (turbidity - 1.1) / 0.91);
  const eccentricity = 1 + 0.033 * Math.cos((2 * Math.PI * dayOfYear) / 365);
  return (
    EXTRATERRESTRIAL_ILLUMINANCE_LUX *
    eccentricity *
    Math.exp(-m * luminousRayleighOpticalDepth * luminousTurbidity)
  );
}

/** Uniform sky radiances: exact hemisphere integral gives `R_z = E_h / (pi * 179)`. */
export function computeUniformSkyRadiances(
  horizontalIlluminanceLux: number,
  groundReflectance: number,
): SkyRadianceResult {
  const zenithRadiance = horizontalIlluminanceLux / (Math.PI * RADIANCE_LUMINOUS_EFFICACY);
  return {
    zenithRadiance,
    groundRadiance: groundReflectance * zenithRadiance,
    normFactor: 1,
    solarRadiance: 0,
  };
}

/**
 * CIE Standard Overcast radiances (Moon & Spencer 1942 + Karayel et al. 1984).
 * Exact hemisphere integral gives `E_h = (7/9) * pi * L_z`, so `R_g = (7/9) * rho_g * R_z`.
 */
export function computeOvercastSkyRadiances(
  altitudeDeg: number,
  groundReflectance: number,
): SkyRadianceResult {
  if (altitudeDeg <= 0) {
    return { zenithRadiance: 0, groundRadiance: 0, normFactor: 1, solarRadiance: 0 };
  }
  const zenithRadiance = cieOvercastZenithLuminance(altitudeDeg) / RADIANCE_LUMINOUS_EFFICACY;
  return {
    zenithRadiance,
    groundRadiance: (7 / 9) * groundReflectance * zenithRadiance,
    normFactor: 1,
    solarRadiance: 0,
  };
}

/** CIE Standard Clear Sky radiances (Kittler 1967 + Karayel 1984 + Molineaux 1995). */
export function computeClearSkyRadiances(
  altitudeDeg: number,
  elevationMetres: number,
  turbidity: number,
  groundReflectance: number,
  dayOfYear: number,
): SkyRadianceResult {
  if (altitudeDeg <= 0) {
    return { zenithRadiance: 0, groundRadiance: 0, normFactor: 1, solarRadiance: 0 };
  }
  const zenithLuminance = cieClearZenithLuminance(altitudeDeg, turbidity);
  const zenithRadiance = zenithLuminance / RADIANCE_LUMINOUS_EFFICACY;
  const normFactor = cieClearNormalizationFactor(altitudeDeg);
  const diffuseHorizontalLux = cieClearDiffuseHorizontalIlluminance(zenithLuminance, altitudeDeg);
  const directNormalLux = directNormalSolarIlluminance(
    altitudeDeg,
    elevationMetres,
    turbidity,
    dayOfYear,
  );
  const totalHorizontalLux = diffuseHorizontalLux + directNormalLux * Math.sin(altitudeDeg * DEG_TO_RAD);
  const groundRadiance =
    (groundReflectance * totalHorizontalLux) / (Math.PI * RADIANCE_LUMINOUS_EFFICACY);
  const solarRadiance =
    directNormalLux / (SOLAR_DISK_SOLID_ANGLE_SR * RADIANCE_LUMINOUS_EFFICACY);
  return { zenithRadiance, groundRadiance, normFactor, solarRadiance };
}

function fmtScalar(value: number): string {
  const v = Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value;
  if (v === 0) return '0';
  const abs = Math.abs(v);
  if (abs < 1e-4 || abs >= 1e9) return v.toExponential(6);
  if (abs >= 1e4) return v.toFixed(3);
  return v.toFixed(6);
}

function fmtVec(value: number): string {
  return (Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value).toFixed(6);
}

/** Format the Radiance `sky.rad` scene description following `gensky(1)` conventions. */
export function formatSkyRad(
  info: RadianceSkyInfo,
  radiances: SkyRadianceResult,
  dir: RadianceDirection,
): string {
  const lines: string[] = [
    '# Radiance sky description generated by @ifc-lite/export',
    `# Sky type: ${info.skyType}`,
    `# Date (UTC): ${info.dateIso}`,
    `# Location: lat ${info.latitude.toFixed(4)}, lon ${info.longitude.toFixed(4)}, elev ${info.elevation.toFixed(1)} m (source: ${info.locationSource})`,
    `# North angle: ${info.northAngle.toFixed(2)} deg CW from model +Y`,
    `# Solar angles: altitude ${info.solarAltitude.toFixed(2)} deg, azimuth ${info.solarAzimuth.toFixed(2)} deg`,
    `# Ground reflectance: ${info.groundReflectance.toFixed(3)}`,
    `# Zenith radiance: ${fmtScalar(radiances.zenithRadiance)} W/(sr*m^2)`,
    '',
  ];

  if (info.skyType === 'cie-clear' && info.sunAboveHorizon && radiances.solarRadiance > 0) {
    const sr = fmtScalar(radiances.solarRadiance);
    lines.push(
      'void light solar', '0', '0', `3 ${sr} ${sr} ${sr}`, '',
      'solar source sun', '0', '0',
      `4 ${fmtVec(dir.dx)} ${fmtVec(dir.dy)} ${fmtVec(dir.dz)} ${SOLAR_DISK_DIAMETER_DEG}`, '',
    );
  }

  if (info.skyType === 'uniform') {
    const zr = fmtScalar(radiances.zenithRadiance);
    const gr = fmtScalar(radiances.groundRadiance);
    lines.push(
      'void glow sky_glow', '0', '0', `4 ${zr} ${zr} ${zr} 0`, '',
      'sky_glow source sky', '0', '0', '4 0 0 1 180', '',
      'void glow ground_glow', '0', '0', `4 ${gr} ${gr} ${gr} 0`, '',
      'ground_glow source ground', '0', '0', '4 0 0 -1 180', '',
    );
    return lines.join('\n');
  }

  const selector = SKY_BRIGHT_SELECTOR[info.skyType];
  lines.push(
    'void brightfunc skyfunc',
    '2 skybr skybright.cal',
    '0',
    `7 ${selector} ${fmtScalar(radiances.zenithRadiance)} ${fmtScalar(radiances.groundRadiance)} ${fmtScalar(radiances.normFactor)} ${fmtVec(dir.dx)} ${fmtVec(dir.dy)} ${fmtVec(dir.dz)}`,
    '',
    'skyfunc glow sky_glow', '0', '0', '4 1 1 1 0', '',
    'sky_glow source sky', '0', '0', '4 0 0 1 180', '',
    'skyfunc glow ground_glow', '0', '0', '4 1 1 1 0', '',
    'ground_glow source ground', '0', '0', '4 0 0 -1 180', '',
  );

  return lines.join('\n');
}
