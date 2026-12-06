/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Point MuTracer's procedural sky at the viewer's sun (#12386).
 *
 * MuTracer's `ProceduralSky` only takes a local solar time: it bakes an
 * equinox sun at 40° latitude whose path is rotated so 15:00 sits at a 50°
 * azimuth (`scene/skyParameters.js`, `sunPosition`). Its sun direction in
 * the sky map's frame (Y-up) is `(cos e·cos a, sin e, cos e·sin a)`.
 *
 * The viewer has a sun DIRECTION instead (solar study, time-of-day arc or a
 * preset). We pick the sky time whose elevation matches, then rotate the
 * environment about +Y so the sky's sun lands on the viewer's azimuth. The
 * equinox path peaks at 50°: a higher sun is clamped to that peak (logged as
 * `clampedElevation`), which keeps lighting plausible but flattens a summer
 * noon. That gap closes once MuTracer accepts a sun direction directly.
 */

const SKY_LATITUDE_RAD = (40 * Math.PI) / 180;
const SKY_DEFAULT_TIME = 15;
const SKY_DEFAULT_AZIMUTH_DEG = 50;
/** Highest elevation the equinox sky can reach (solar noon), degrees. */
export const SKY_MAX_ELEVATION_DEG = 90 - 40;
/** MuTracer rejects times outside 0..24; keep the sun just above the horizon. */
const SKY_MIN_ELEVATION_DEG = 0.5;

export interface SkySunMapping {
  /** `ProceduralSky.time`, hours (afternoon branch, 12..18). */
  time: number;
  /** Rotation about +Y, radians, for `EnvironmentLight.transform`. */
  rotationY: number;
  /** Elevation the sky actually renders, degrees. */
  elevationDeg: number;
  /** True when the requested sun was above the sky's 50° peak. */
  clampedElevation: boolean;
}

/** The sky's sun at `hours`, mirroring MuTracer's `sunPosition`. */
export function skySunPosition(hours: number): { elevationDeg: number; azimuthDeg: number } {
  const compass = (h: number): number => {
    const angle = (15 * (h - 12) * Math.PI) / 180;
    return Math.atan2(Math.sin(angle), Math.cos(angle) * Math.sin(SKY_LATITUDE_RAD)) + Math.PI;
  };
  const angle = (15 * (hours - 12) * Math.PI) / 180;
  const elevation = Math.asin(Math.cos(SKY_LATITUDE_RAD) * Math.cos(angle));
  return {
    elevationDeg: (elevation * 180) / Math.PI,
    azimuthDeg: SKY_DEFAULT_AZIMUTH_DEG + ((compass(hours) - compass(SKY_DEFAULT_TIME)) * 180) / Math.PI,
  };
}

/**
 * Map a viewer sun direction (unit vector TOWARD the sun, Y-up) to a sky time
 * and a Y rotation. A sun at or below the horizon maps to the lowest sky sun.
 */
export function mapSunToSky(sunDirection: readonly [number, number, number]): SkySunMapping {
  const [x, y, z] = sunDirection;
  const len = Math.hypot(x, y, z) || 1;
  const requestedDeg = (Math.asin(Math.max(-1, Math.min(1, y / len))) * 180) / Math.PI;
  const elevationDeg = Math.max(SKY_MIN_ELEVATION_DEG, Math.min(SKY_MAX_ELEVATION_DEG, requestedDeg));
  // sin(e) = cos(lat)·cos(h) → hour angle on the afternoon branch.
  const cosH = Math.sin((elevationDeg * Math.PI) / 180) / Math.cos(SKY_LATITUDE_RAD);
  const hourAngleDeg = (Math.acos(Math.max(-1, Math.min(1, cosH))) * 180) / Math.PI;
  const time = 12 + hourAngleDeg / 15;
  const sky = skySunPosition(time);
  // A horizontal direction with no length (sun straight up) keeps the sky's
  // own azimuth: any rotation is equally right.
  const horizontal = Math.hypot(x, z);
  const targetAzimuth = horizontal > 1e-6 ? Math.atan2(z, x) : (sky.azimuthDeg * Math.PI) / 180;
  // R_y(θ) maps azimuth a → a − θ (see the module comment's frame).
  const rotationY = (sky.azimuthDeg * Math.PI) / 180 - targetAzimuth;
  return { time, rotationY, elevationDeg: sky.elevationDeg, clampedElevation: Math.abs(requestedDeg - elevationDeg) > 1e-9 };
}

/** Column-major 4×4 rotation about +Y, the layout `EnvironmentLight.transform` takes. */
export function rotationYMatrix(theta: number): number[] {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
}

/** Apply {@link rotationYMatrix} to a direction (used by tests and diagnostics). */
export function rotateY(theta: number, v: readonly [number, number, number]): [number, number, number] {
  const m = rotationYMatrix(theta);
  return [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2],
  ];
}

type SunDirection = [number, number, number];
export const PHOTOREAL_DEFAULT_SUN: SunDirection = [-0.4, 0.83, 0.45];

/** Tracks the requested Lighting sun separately from the sky's rendered key. */
export class PhotorealLightingSun {
  private sun = PHOTOREAL_DEFAULT_SUN;
  private mapping = mapSunToSky(this.sun);
  private skySun: SunDirection | null = null;
  private skyKey = '';

  get direction(): SunDirection { return this.sun; }
  get clamped(): boolean { return this.mapping.clampedElevation; }
  get key(): string { return this.skyKey; }

  update(sun: readonly [number, number, number], active: boolean): 'sky' | 'warning' | null {
    const wasClamped = this.clamped;
    if (sun[0] !== this.sun[0] || sun[1] !== this.sun[1] || sun[2] !== this.sun[2]) {
      this.sun = [...sun];
      this.mapping = mapSunToSky(this.sun);
    }
    if (!active || this.skySun === this.sun) return null;
    this.skySun = this.sun;
    const key = `${this.mapping.time.toFixed(6)},${this.mapping.rotationY.toFixed(6)}`;
    if (key === this.skyKey) return wasClamped !== this.clamped ? 'warning' : null;
    this.skyKey = key;
    return 'sky';
  }
}
