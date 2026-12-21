/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Context-only hard capacities. Identity allocation belongs to FederationRegistry. */
export interface ContextBudgetAmounts {
  inFlightBytes: number;
  decodedBytes: number;
  gpuBytes: number;
  textureBytes: number;
  entityIds: number;
}

export type ContextBudgetResource = keyof ContextBudgetAmounts | 'gpuTextureBytes' | 'reservations';
export type ContextBudgetDecision =
  | { ok: true }
  | { ok: false; reason: 'capacity'; resource: ContextBudgetResource }
  | { ok: false; reason: 'stale-generation' | 'disposed' | 'released' | 'already-adopted' };

export interface ContextBudgetReservation {
  readonly generation: number;
  readonly amounts: Readonly<ContextBudgetAmounts>;
  readonly state: 'reserved' | 'adopted' | 'released';
  /** Replace the whole reservation atomically BEFORE allocating larger buffers. */
  adjust(amounts: ContextBudgetAmounts): ContextBudgetDecision;
  /** Transfer cleanup ownership. A stale result is disposed immediately. */
  adopt(dispose: () => void): ContextBudgetDecision;
  /** Dispose synchronously before refunding live accounting; retryable on throw. */
  release(): boolean;
}

export interface ContextBudgetSnapshot {
  readonly generation: number;
  readonly disposed: boolean;
  readonly capacities: Readonly<ContextBudgetAmounts>;
  readonly gpuTextureBytes: number;
  readonly maxReservations: number;
  readonly used: Readonly<ContextBudgetAmounts>;
  /** Released identities cannot be recycled until the next AOI generation. */
  readonly retiredEntityIds: number;
  readonly reservations: number;
  readonly adopted: number;
}
