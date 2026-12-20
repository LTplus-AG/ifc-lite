/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real neighborhood solar & shadow occlusion analysis combining `@ifc-lite/solar`
 * ephemeris sun vectors with the Rust/WASM ray-triangle occlusion engine.
 */

import { dayPath } from '@ifc-lite/solar';
import { analyzeContextShadows } from '@ifc-lite/tiles3d';

export type ShadowCasterRole = 'subject' | 'terrain' | 'neighbor';

export interface ShadowMeshInput {
  id: string;
  role: ShadowCasterRole;
  /** Flat metric XYZ in one shared ENU/projected metre frame. */
  positions: readonly number[];
  indices: readonly number[];
}

export interface SolarSamplePoint {
  id: string;
  owner_id: string;
  owner_role: ShadowCasterRole;
  position: readonly [number, number, number];
  normal: readonly [number, number, number];
}

export interface SunVectorStep {
  label: string;
  /** Unit vector pointing FROM ground TOWARD the sun in [east, north, up]. */
  direction_enu: readonly [number, number, number];
  weight_hours: number;
}

export interface SolarShadowRequest {
  meshes: readonly ShadowMeshInput[];
  samples: readonly SolarSamplePoint[];
  sun_steps: readonly SunVectorStep[];
  /** Optional right-to-light threshold: flag neighbors losing more than this many hours. */
  max_allowed_neighbor_loss_hours?: number;
}

export interface SampleShadowResult {
  id: string;
  owner_id: string;
  owner_role: ShadowCasterRole;
  baseline_sun_hours: number;
  proposed_sun_hours: number;
  sun_hours_lost: number;
  terrain_blocked_hours: number;
  neighbor_blocked_hours: number;
  subject_blocked_hours: number;
  possible_sun_hours: number;
}

export interface OwnerShadowSummary {
  owner_id: string;
  owner_role: ShadowCasterRole;
  sample_count: number;
  avg_baseline_sun_hours: number;
  avg_proposed_sun_hours: number;
  max_sun_hours_lost: number;
  avg_sun_hours_lost: number;
  exceeds_threshold: boolean;
}

export interface SolarShadowResult {
  samples: SampleShadowResult[];
  owners: OwnerShadowSummary[];
  total_sun_steps: number;
  total_possible_hours: number;
}

const MAX_DAILY_SUN_STEPS = 1440;

/** Generate above-horizon ENU sun steps for a UTC date at `(latitude, longitude)` using `@ifc-lite/solar`. */
export function buildSunVectorStepsForDay(
  date: Date,
  latitude: number,
  longitude: number,
  stepMinutes = 30,
): SunVectorStep[] {
  if (!Number.isFinite(stepMinutes) || stepMinutes <= 0) return [];
  if (Math.ceil(1440 / stepMinutes) > MAX_DAILY_SUN_STEPS) {
    throw new RangeError(`stepMinutes (${stepMinutes}) exceeds maximum daily sample budget (${MAX_DAILY_SUN_STEPS} steps)`);
  }
  const dayStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const dayEnd = dayStart + 24 * 60 * 60_000;
  const samples = dayPath(date, latitude, longitude, { stepMinutes, aboveHorizonOnly: true });
  return samples
    .filter((s) => {
      const t = s.time.getTime();
      return t >= dayStart && t < dayEnd && s.dir.u > 0.01;
    })
    .map((s) => ({
      label: s.time.toISOString(),
      direction_enu: [s.dir.e, s.dir.n, s.dir.u] as const,
      weight_hours: Math.min(stepMinutes, (dayEnd - s.time.getTime()) / 60_000) / 60,
    }));
}

/** Run neighborhood solar/shadow occlusion analysis (Context-on-BIM & BIM-on-Neighbor) in Rust/WASM. */
export async function analyzeSiteSolarShadows(request: SolarShadowRequest): Promise<SolarShadowResult> {
  const json = await analyzeContextShadows(JSON.stringify(request));
  return JSON.parse(json) as SolarShadowResult;
}
