/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy refusal catalogue for terrain cutting/replacement, zone emission,
 * comparison and BCF publication review (#14777). Must never be imported at startup.
 */

import type { ContextBudgetReservation } from '@ifc-lite/renderer/core';
import { registerEnglish } from '@/i18n/registry';
import { terrainRefusalsEn } from '@/i18n/catalogues/terrain-refusals.en';
import { refusal, RefusalError, type Refusal, type RefusalMessage } from './refusal';

registerEnglish(terrainRefusalsEn);

type Tail = keyof typeof terrainRefusalsEn extends `terrainRefusal.${infer Key}` ? Key : never;

export const terrainRefusal = (key: Tail, params?: RefusalMessage['params']): Refusal =>
  refusal(`terrainRefusal.${key}`, params);

/** A RefusalError whose `.name` stays `'Error'` for callers/tests matching `^Error: ...`. */
export function terrainRefusalError(key: Tail, params?: RefusalMessage['params']): RefusalError {
  const error = new RefusalError(terrainRefusal(key, params));
  error.name = 'Error';
  return error;
}

const CLIPPER_BUDGET_RE = /invalid terrain clipping geometry|terrain (?:clipping (?:work|output|JSON)|intermediate) budget exceeded/i;

type BudgetRefusalDecision = Exclude<ReturnType<ContextBudgetReservation['adjust']>, { ok: true }>;
type BudgetResource = Extract<BudgetRefusalDecision, { reason: 'capacity' }>['resource'];

const BUDGET_RESOURCE_KEY = {
  inFlightBytes: 'terrain.budget.inFlightBytes',
  decodedBytes: 'terrain.budget.decodedBytes',
  gpuBytes: 'terrain.budget.gpuBytes',
  textureBytes: 'terrain.budget.textureBytes',
  gpuTextureBytes: 'terrain.budget.gpuTextureBytes',
  entityIds: 'terrain.budget.entityIds',
  reservations: 'terrain.budget.reservations',
} as const satisfies Record<BudgetResource, Tail>;

/** Map a context-budget ledger refusal (`tryReserve` / `adjust`) to a localized refusal without exposing raw ledger codes. */
export function budgetLedgerRefusal(decision: BudgetRefusalDecision): Refusal {
  switch (decision.reason) {
    case 'capacity': return terrainRefusal(BUDGET_RESOURCE_KEY[decision.resource]);
    case 'stale-generation': return terrainRefusal('terrain.budget.staleGeneration');
    case 'disposed': return terrainRefusal('terrain.budget.disposed');
    case 'released': return terrainRefusal('terrain.budget.released');
    case 'already-adopted': return terrainRefusal('terrain.budget.alreadyAdopted');
  }
}

/** Map raw Rust `terrain_clip.rs` budget/geometry errors to a localized user refusal. */
export function clipTerrainRefusalError(error: unknown): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (CLIPPER_BUDGET_RE.test(message)) {
    console.warn('[site-context] terrain clipper refused:', error);
    return terrainRefusalError('terrain.clipperLimit');
  }
  return error;
}
