// SPDX-License-Identifier: MPL-2.0
import { yieldToTask } from '@ifc-lite/data';
import type { StepExportOptions } from './step-export-types.js';

/** Checkpoints have no side effects. The synchronous API just advances past them. */
export function finishStepWork<T>(work: Generator<void, T>): T {
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

/** One deadline across nested passes. A task lets timers and paints run without
 * accumulating the browser's nested timer clamp on a multi-second export. */
export async function runStepWork<T>(work: Generator<void, T>, started = performance.now()): Promise<T> {
  const budget = 14;
  let deadline = started + budget;
  for (;;) {
    // Taking an atomic snapshot of a large overlay can consume the first turn.
    if (performance.now() >= deadline) {
      await yieldToTask();
      deadline = performance.now() + budget;
    }
    const step = work.next();
    if (step.done) return step.value;
  }
}

/** Capture mutable option values at the same point as the overlay. Functions
 * (progress, GUID source) keep their identity and are invoked in writer order. */
export function snapshotStepOptions(options: StepExportOptions): StepExportOptions {
  const copy = { ...options };
  if (copy.hiddenEntityIds) copy.hiddenEntityIds = new Set(copy.hiddenEntityIds);
  if (copy.isolatedEntityIds) copy.isolatedEntityIds = new Set(copy.isolatedEntityIds);
  if (copy.subsetEntityIds) copy.subsetEntityIds = new Set(copy.subsetEntityIds);
  if (copy.subsetIdentifyingTypes) copy.subsetIdentifyingTypes = new Set(copy.subsetIdentifyingTypes);
  if (copy.georefMutations) copy.georefMutations = structuredClone(copy.georefMutations);
  return copy;
}
