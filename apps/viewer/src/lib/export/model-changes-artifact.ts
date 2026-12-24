/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What `buildChangedArtifacts` hands to the exporter of one model, and what it gets back. */

import type { GeometryResult } from '@ifc-lite/geometry';
import type { ExportScheduleState } from '@/sdk/adapters/export-schedule-splice';
import type { FederatedModel } from '@/store/types';
import type { GeorefMutationData } from '@/store/slices/mutationSlice';

/** A produced export payload for one model, before final naming. */
export interface ChangesExportArtifact {
  content: string | Uint8Array;
  ext: 'ifc' | 'ifczip' | 'ifcx';
  mime: string;
  /** Edits the format could not represent and left out, e.g. an empty pset in IFCX (#5201). */
  skippedCount?: number;
  /** Whether the changes of the schedule are in the file. */
  scheduleWritten?: boolean;
}

/** The first reason why models were skipped, and the one for the schedule when another model hides it. */
export function skippedReason(skipped: readonly { reason: string }[], scheduleRefused: string | null): string {
  const first = skipped[0].reason;
  return scheduleRefused && first !== scheduleRefused && skipped.some(({ reason }) => reason === scheduleRefused)
    ? `${first}; ${scheduleRefused}` : first;
}

/** STEP export request handed to the injected `exportStep` dep. */
export interface StepExportInvocation {
  schema: 'IFC2X3' | 'IFC4' | 'IFC4X3';
  georefMutations?: GeorefMutationData;
  /** Real schedule state ONLY for the schedule-target model; null otherwise. */
  scheduleState: ExportScheduleState | null;
  description: string;
}

/** IFC5 export request handed to the injected `exportIfcx` dep. */
export interface IfcxExportInvocation {
  geometryResult: GeometryResult | null;
  idOffset: number;
  /**
   * This model's `FederatedModel.maxExpressId`, so `exportIfcx` can scope
   * `withInstancedMeshes` to `{ idOffset, maxExpressId }` rather than every
   * loaded model's instanced occurrences (#2865/#2878 follow-up — GPU
   * instancing stopped being primary-only on 2026-08-06, #2255). `undefined`
   * only for the legacy single-model slot, which is provably the sole model
   * loaded — nothing else to wrongly include.
   */
  maxExpressId?: number; models: ReadonlyMap<string, FederatedModel>; // models: resolves the renderer index
  /** Room slot prefix a recipient's room model must drop from its node paths (#4444). */
  stripPathPrefix?: string;
}
