/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { yieldForPaint } from '@ifc-lite/data';

/**
 * Progress information during STEP export
 */
export interface StepExportProgress {
  /** Current phase of export */
  phase: 'preparing' | 'entities' | 'assembling';
  /** Progress 0-1 */
  percent: number;
  /** Number of entities processed so far */
  entitiesProcessed: number;
  /** Total entities to process */
  entitiesTotal: number;
}

/** Preserve the async export's progress callbacks and cancellation boundaries. */
export async function reportStepExportProgress(
  report: ((progress: StepExportProgress) => void) | undefined, phase: StepExportProgress['phase'], percent: number, total: number,
): Promise<void> {
  report?.({ phase, percent, entitiesProcessed: phase === 'assembling' ? total : 0, entitiesTotal: total });
  await yieldForPaint();
}
