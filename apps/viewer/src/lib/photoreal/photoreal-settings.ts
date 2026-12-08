/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Render mode settings (#12386): the user-facing knobs and how each maps onto
 * MuTracer. Pure and MuTracer-free so the panel, the persisted store and the
 * session agree on one normalised shape.
 *
 * Settings fall into three cost classes, which the session uses to decide
 * what an edit costs:
 *   • display — tone mapping, exposure, grading, bloom, vignette. Applied at
 *     composition: the accumulated samples are kept and the image updates at
 *     once.
 *   • trace   — quality, environment, sun, ground, depth of field. The path
 *     tracer restarts from the current camera.
 *   • none    — viewer colour ↔ transparent background (CSS behind the
 *     overlay). Switching to or from the sky is a trace change.
 */

export type PhotorealQuality = 'draft' | 'standard' | 'high' | 'final';
export type PhotorealToneMapping = 'agx' | 'aces' | 'linear';
export type PhotorealBackground = 'viewer' | 'sky' | 'transparent';
export type PhotorealEnvironment = 'sky' | 'hdri';
export type PhotorealSunSource = 'lighting' | 'manual';
export type PhotorealFocus = 'target' | 'manual';

export interface PhotorealSettings {
  quality: PhotorealQuality;
  toneMapping: PhotorealToneMapping;
  /** Exposure compensation in stops (EV); 0 is neutral. */
  exposureEv: number;
  contrast: number;
  saturation: number;
  /** 0 = off. */
  vignette: number;
  bloom: boolean;
  background: PhotorealBackground;
  environment: PhotorealEnvironment;
  /** Environment light strength multiplier. */
  environmentIntensity: number;
  /** HDRI rotation about the vertical, degrees (the sky follows the sun instead). */
  environmentRotationDeg: number;
  sunSource: PhotorealSunSource;
  /** Manual sun, degrees above the horizon. */
  sunElevationDeg: number;
  /** Manual sun, compass degrees clockwise from north (viewer frame: −Z north, +X east). */
  sunAzimuthDeg: number;
  /** Invisible ground that catches the model's shadows. */
  ground: boolean;
  depthOfField: boolean;
  fStop: number;
  focus: PhotorealFocus;
  /** Manual focus distance in metres. */
  focusDistance: number;
}

export interface PhotorealQualityPreset {
  samples: number;
  bounces: number;
}

/**
 * Samples per pixel and bounces per preset. OIDN denoises every preset, so
 * Draft is already smooth; higher presets resolve glass, soft shadows and
 * interreflections more faithfully.
 */
export const PHOTOREAL_QUALITY_PRESETS: Readonly<Record<PhotorealQuality, PhotorealQualityPreset>> = {
  draft: { samples: 32, bounces: 4 },
  standard: { samples: 64, bounces: 5 },
  high: { samples: 256, bounces: 6 },
  final: { samples: 1024, bounces: 8 },
};

export const PHOTOREAL_QUALITY_ORDER: readonly PhotorealQuality[] = ['draft', 'standard', 'high', 'final'];

export const PHOTOREAL_LIMITS = {
  exposureEv: [-3, 3],
  contrast: [0.5, 1.5],
  saturation: [0, 2],
  vignette: [0, 1],
  environmentIntensity: [0, 4],
  environmentRotationDeg: [0, 360],
  sunElevationDeg: [1, 50],
  sunAzimuthDeg: [0, 360],
  fStop: [1.4, 22],
  focusDistance: [0.1, 10_000],
} as const satisfies Record<string, readonly [number, number]>;

export const DEFAULT_PHOTOREAL_SETTINGS: Readonly<PhotorealSettings> = Object.freeze({
  quality: 'standard',
  toneMapping: 'agx',
  exposureEv: 0,
  contrast: 1,
  saturation: 1,
  vignette: 0,
  bloom: false,
  background: 'viewer',
  environment: 'sky',
  environmentIntensity: 1,
  environmentRotationDeg: 0,
  sunSource: 'lighting',
  sunElevationDeg: 35,
  sunAzimuthDeg: 225,
  ground: true,
  depthOfField: false,
  fStop: 5.6,
  focus: 'target',
  focusDistance: 10,
});

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function clampNumber(value: unknown, [min, max]: readonly [number, number], fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Any (persisted, partial, hostile) value → a complete, in-range settings object. */
export function normalizePhotorealSettings(input: unknown): PhotorealSettings {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const d = DEFAULT_PHOTOREAL_SETTINGS;
  const L = PHOTOREAL_LIMITS;
  return {
    quality: pick(raw.quality, PHOTOREAL_QUALITY_ORDER, d.quality),
    toneMapping: pick(raw.toneMapping, ['agx', 'aces', 'linear'] as const, d.toneMapping),
    exposureEv: clampNumber(raw.exposureEv, L.exposureEv, d.exposureEv),
    contrast: clampNumber(raw.contrast, L.contrast, d.contrast),
    saturation: clampNumber(raw.saturation, L.saturation, d.saturation),
    vignette: clampNumber(raw.vignette, L.vignette, d.vignette),
    bloom: bool(raw.bloom, d.bloom),
    background: pick(raw.background, ['viewer', 'sky', 'transparent'] as const, d.background),
    environment: pick(raw.environment, ['sky', 'hdri'] as const, d.environment),
    environmentIntensity: clampNumber(raw.environmentIntensity, L.environmentIntensity, d.environmentIntensity),
    environmentRotationDeg: clampNumber(raw.environmentRotationDeg, L.environmentRotationDeg, d.environmentRotationDeg),
    sunSource: pick(raw.sunSource, ['lighting', 'manual'] as const, d.sunSource),
    sunElevationDeg: clampNumber(raw.sunElevationDeg, L.sunElevationDeg, d.sunElevationDeg),
    sunAzimuthDeg: clampNumber(raw.sunAzimuthDeg, L.sunAzimuthDeg, d.sunAzimuthDeg),
    ground: bool(raw.ground, d.ground),
    depthOfField: bool(raw.depthOfField, d.depthOfField),
    fStop: clampNumber(raw.fStop, L.fStop, d.fStop),
    focus: pick(raw.focus, ['target', 'manual'] as const, d.focus),
    focusDistance: clampNumber(raw.focusDistance, L.focusDistance, d.focusDistance),
  };
}

/** MuTracer `DisplaySettings` for these settings (composition only, no re-trace). */
export function photorealDisplaySettings(s: PhotorealSettings) {
  return {
    toneMapping: s.toneMapping,
    toneMappingExposure: Math.pow(2, s.exposureEv),
    contrast: s.contrast,
    saturation: s.saturation,
    vignette: s.vignette,
    bloomIntensity: s.bloom ? 0.15 : 0,
    bloomThreshold: 1,
  };
}

/** MuTracer `RenderSettings` for the quality preset. */
export function photorealRenderSettings(s: PhotorealSettings) {
  const preset = PHOTOREAL_QUALITY_PRESETS[s.quality];
  return { maxSamples: preset.samples, bounces: preset.bounces };
}

/** Lens for the MuTracer camera; `targetDistance` is the orbit target's distance in metres. */
export function photorealLens(s: PhotorealSettings, targetDistance: number) {
  if (!s.depthOfField) return { fStop: 0, focusDistance: 10 };
  const distance = s.focus === 'target' ? targetDistance : s.focusDistance;
  return {
    fStop: s.fStop,
    focusDistance: clampNumber(distance, PHOTOREAL_LIMITS.focusDistance, DEFAULT_PHOTOREAL_SETTINGS.focusDistance),
  };
}

/**
 * Unit vector toward a manual sun in the viewer's Y-up frame, which matches
 * `geo/solar-direction.ts` with no grid rotation: east → +X, north → −Z.
 * Azimuth is compass degrees clockwise from north (90 = east).
 */
export function manualSunDirection(elevationDeg: number, azimuthDeg: number): [number, number, number] {
  const e = (elevationDeg * Math.PI) / 180;
  const a = (azimuthDeg * Math.PI) / 180;
  return [Math.cos(e) * Math.sin(a), Math.sin(e), -Math.cos(e) * Math.cos(a)];
}

export type PhotorealSettingsCost = 'none' | 'display' | 'trace';

const DISPLAY_KEYS: ReadonlySet<keyof PhotorealSettings> = new Set([
  'toneMapping', 'exposureEv', 'contrast', 'saturation', 'vignette', 'bloom',
]);
/** The most expensive consequence of going from `prev` to `next`. */
export function photorealSettingsCost(prev: PhotorealSettings, next: PhotorealSettings): PhotorealSettingsCost {
  let cost: PhotorealSettingsCost = 'none';
  for (const key of Object.keys(next) as (keyof PhotorealSettings)[]) {
    if (prev[key] === next[key]) continue;
    // Viewer colour vs transparent is CSS behind the overlay; only showing the
    // sky changes what a missed ray returns.
    if (key === 'background') {
      if (prev.background === 'sky' || next.background === 'sky') return 'trace';
      continue;
    }
    if (!DISPLAY_KEYS.has(key)) return 'trace';
    cost = 'display';
  }
  return cost;
}
