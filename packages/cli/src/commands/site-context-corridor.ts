/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Finite CLI corridor planning over the shared Rust context WASM runtime.
 * Accepts a bounded polyline + qualified frame/partition JSON request and emits
 * planned corridor windows plus chainage receipt summaries without copying any
 * alignment math into TypeScript.
 */

import { SiteContextFormatError, summarizeCorridorCoverage, type CorridorPlanResult } from '@ifc-lite/site-context';
import { planContextCorridor } from '@ifc-lite/tiles3d';
import { printJson } from '../output.js';
import { assertDistinctContextOutput, readBoundedContextFile, writeDistinctContextOutput } from './site-context-file.js';

export async function planCorridorCommand(input: string, output: string, json: boolean): Promise<void> {
  await assertDistinctContextOutput(input, output);
  const bytes = await readBoundedContextFile(input, 4 * 1024 * 1024, '--plan-corridor');
  const raw = bytes.toString('utf8');
  let plan: CorridorPlanResult;
  try {
    plan = JSON.parse(await planContextCorridor(raw)) as CorridorPlanResult;
  } catch (error) {
    throw new SiteContextFormatError(`Corridor planning refused: ${error instanceof Error ? error.message : String(error)}`);
  }
  // Planning emits bounded corridor windows only; no tile reads have occurred yet.
  const summary = summarizeCorridorCoverage(plan, new Set<number>());
  const report = {
    input,
    output,
    stop: plan.stop,
    windows: plan.windows.length,
    plannedWindows: plan.windows.length,
    receivedWindows: 0,
    evaluations: plan.evaluations,
    workUnits: plan.work_units,
    plannedDistanceEndMetres: plan.planned_distance_end_m,
    omittedDistanceRangeMetres: plan.omitted_distance_range_m,
    coverage: summary,
    plan,
  };
  await writeDistinctContextOutput(input, output, Buffer.from(JSON.stringify(report, null, 2), 'utf8'));
  if (json) {
    printJson(report);
  } else {
    process.stdout.write(
      `Corridor plan (${plan.stop}): ${plan.windows.length} windows, ${plan.planned_distance_end_m.toFixed(1)}m planned -> ${output}\n`,
    );
  }
}
