/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript contract for Rust-backed bounded corridor planning (W12 / P5).
 * No alignment math is copied into TypeScript; callers pass the shared Rust
 * WASM or native planner function (`plan_context_corridor`).
 */

export interface CorridorFrameInput {
  id: string;
  qualification: string;
  geographic_bounds: [number, number, number, number];
  metric_bounds: [number, number, number, number];
}

export interface CorridorPartitionInput {
  source: string;
  frame_id: string;
  distance_range_m: [number, number];
  frame?: CorridorFrameInput;
}

export interface CorridorRequestInput {
  frame: CorridorFrameInput;
  distance_range_m: [number, number];
  half_width_m: number;
  chord_error_m: number;
  max_step_m: number;
  max_evaluations: number;
  max_work_units: number;
  max_windows: number;
  partitions: CorridorPartitionInput[];
}

export interface CorridorPointResult {
  distance_m: number;
  xy_m: [number, number];
  station_m: [number, number] | null;
}

export interface CorridorWindowResult {
  source: string;
  frame_id: string;
  start: CorridorPointResult;
  end: CorridorPointResult;
  bounds_m: [number, number, number, number];
}

export interface CorridorPlanResult {
  frame: CorridorFrameInput;
  windows: CorridorWindowResult[];
  evaluations: number;
  work_units: number;
  stop: 'complete' | 'cancelled' | 'evaluation_limit' | 'window_limit';
  planned_distance_end_m: number;
  omitted_distance_range_m: [number, number] | null;
  half_width_m: number;
  chord_error_m: number;
}

export interface CorridorChainageSummary {
  totalLengthMetres: number;
  plannedEndMetres: number;
  receivedRanges: Array<[number, number]>;
  omittedRanges: Array<[number, number]>;
  complete: boolean;
}

/** Invoke the shared Rust polyline corridor planner with explicit finite budgets. */
export function planCorridorPolyline(
  points: ReadonlyArray<readonly [number, number]>,
  request: CorridorRequestInput,
  rustPlanCorridorJson: (inputJson: string) => string,
): CorridorPlanResult {
  if (points.length < 2) throw new RangeError('Corridor polyline requires at least 2 points');
  const raw = rustPlanCorridorJson(JSON.stringify({ points, request }));
  return JSON.parse(raw) as CorridorPlanResult;
}

/** Summarize received vs omitted chainage ranges from window delivery outcomes. */
export function summarizeCorridorCoverage(
  plan: CorridorPlanResult,
  receivedWindowIndices: ReadonlySet<number>,
): CorridorChainageSummary {
  const receivedRanges: Array<[number, number]> = [];
  const omittedRanges: Array<[number, number]> = [];
  for (let i = 0; i < plan.windows.length; i++) {
    const w = plan.windows[i];
    const target = receivedWindowIndices.has(i) ? receivedRanges : omittedRanges;
    const prev = target[target.length - 1];
    if (prev && Math.abs(prev[1] - w.start.distance_m) < 1e-6) {
      prev[1] = w.end.distance_m;
    } else {
      target.push([w.start.distance_m, w.end.distance_m]);
    }
  }
  if (plan.omitted_distance_range_m) {
    omittedRanges.push([...plan.omitted_distance_range_m]);
  }
  const totalLengthMetres = plan.omitted_distance_range_m
    ? plan.omitted_distance_range_m[1]
    : plan.planned_distance_end_m;
  return {
    totalLengthMetres,
    plannedEndMetres: plan.planned_distance_end_m,
    receivedRanges,
    omittedRanges,
    complete: plan.stop === 'complete' && omittedRanges.length === 0,
  };
}
