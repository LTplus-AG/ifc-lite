/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type {
  ContextBudgetAmounts, ContextBudgetDecision, ContextBudgetReservation,
  ContextBudgetSnapshot,
} from './context-budget-types.js';

const RESOURCES = ['inFlightBytes', 'decodedBytes', 'gpuBytes', 'textureBytes', 'entityIds'] as const;
const zero = (): ContextBudgetAmounts => ({ inFlightBytes: 0, decodedBytes: 0, gpuBytes: 0, textureBytes: 0, entityIds: 0 });

function amount(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a nonnegative safe integer`);
  return value;
}
function amounts(values: ContextBudgetAmounts): ContextBudgetAmounts {
  return {
    inFlightBytes: amount(values.inFlightBytes, 'inFlightBytes'),
    decodedBytes: amount(values.decodedBytes, 'decodedBytes'),
    gpuBytes: amount(values.gpuBytes, 'gpuBytes'),
    textureBytes: amount(values.textureBytes, 'textureBytes'),
    entityIds: amount(values.entityIds, 'entityIds'),
  };
}

interface Entry {
  generation: number;
  amounts: ContextBudgetAmounts;
  state: ContextBudgetReservation['state'];
  dispose?: () => void;
  releasing: boolean;
}

type ReservationResult =
  | { ok: true; reservation: ContextBudgetReservation }
  | Exclude<ContextBudgetDecision, { ok: true }>;

/**
 * Hard context admission beneath the Scene's existing soft eviction target.
 * No scheduling or BIM eviction occurs here. Owners reserve conservative decode
 * capacity before fetch, adjust before allocating, and release after real cleanup.
 */
export class ContextBudgetLedger {
  private readonly capacities: ContextBudgetAmounts;
  private readonly combinedCapacity: number;
  private readonly maxReservations: number;
  private used = zero();
  private retiredEntityIds = 0;
  private readonly entries = new Set<Entry>();
  private currentGeneration = 0;
  private disposed = false;

  constructor(capacities: ContextBudgetAmounts, options: { gpuTextureBytes?: number; maxReservations?: number } = {}) {
    this.capacities = amounts(capacities);
    this.combinedCapacity = amount(options.gpuTextureBytes ?? capacities.gpuBytes, 'gpuTextureBytes');
    this.maxReservations = amount(options.maxReservations ?? 4096, 'maxReservations');
  }

  get generation(): number { return this.currentGeneration; }

  /**
   * Invalidate stale work, keeping every live allocation charged. The owner
   * terminates stale workers/requests and releases their reservations afterwards.
   * Prior adopted models can stay visible until a replacement is adopted.
   */
  nextGeneration(): number {
    if (this.disposed) throw new Error('Context budget ledger is disposed');
    this.currentGeneration = amount(this.currentGeneration + 1, 'generation');
    this.retiredEntityIds = 0;
    return this.currentGeneration;
  }

  tryReserve(generation: number, requested: ContextBudgetAmounts): ReservationResult {
    amount(generation, 'generation');
    const values = amounts(requested);
    const unavailable = this.unavailable(generation);
    if (unavailable) return unavailable;
    if (this.entries.size >= this.maxReservations) return { ok: false, reason: 'capacity', resource: 'reservations' };
    const decision = this.check(zero(), values);
    if (!decision.ok) return decision;
    const entry: Entry = { generation, amounts: values, state: 'reserved', releasing: false };
    this.apply(zero(), values, generation);
    this.entries.add(entry);
    const ledger = this;
    return {
      ok: true,
      reservation: {
        get generation() { return entry.generation; },
        get amounts() { return Object.freeze({ ...entry.amounts }); },
        get state() { return entry.state; },
        adjust(next) { return ledger.adjust(entry, next); },
        adopt(dispose) { return ledger.adopt(entry, dispose); },
        release() { return ledger.release(entry); },
      },
    };
  }

  snapshot(): ContextBudgetSnapshot {
    let adopted = 0;
    for (const entry of this.entries) if (entry.state === 'adopted') adopted++;
    return Object.freeze({
      generation: this.currentGeneration, disposed: this.disposed,
      capacities: Object.freeze({ ...this.capacities }), gpuTextureBytes: this.combinedCapacity,
      maxReservations: this.maxReservations,
      used: Object.freeze({ ...this.used }), retiredEntityIds: this.retiredEntityIds,
      reservations: this.entries.size, adopted,
    });
  }

  /** Attempt every cleanup even after a failure. Failed owners remain charged. */
  dispose(): void {
    this.disposed = true;
    const failures: unknown[] = [];
    for (const entry of [...this.entries]) {
      try { this.release(entry); }
      catch (error) { failures.push(error); }
    }
    if (this.entries.size === 0) this.retiredEntityIds = 0;
    if (failures.length) throw new AggregateError(failures, 'Context resource disposal failed; failed reservations remain charged');
  }

  private unavailable(generation: number): Exclude<ContextBudgetDecision, { ok: true }> | undefined {
    if (this.disposed) return { ok: false, reason: 'disposed' };
    if (generation !== this.currentGeneration) return { ok: false, reason: 'stale-generation' };
    return undefined;
  }

  private check(previous: ContextBudgetAmounts, next: ContextBudgetAmounts): ContextBudgetDecision {
    for (const key of RESOURCES) {
      // Subtract before adding, and compare remaining capacity before any sum:
      // caller-provided safe integers must never overflow through accumulation.
      const retained = this.used[key] - previous[key];
      const retired = key === 'entityIds' ? this.retiredEntityIds : 0;
      const decrease = key === 'entityIds' ? Math.max(0, previous[key] - next[key]) : 0;
      if (retired > this.capacities[key] - retained ||
          decrease > this.capacities[key] - retained - retired ||
          next[key] > this.capacities[key] - retained - retired - decrease) {
        return { ok: false, reason: 'capacity', resource: key };
      }
    }
    const gpu = this.used.gpuBytes - previous.gpuBytes + next.gpuBytes;
    const texture = this.used.textureBytes - previous.textureBytes + next.textureBytes;
    if (gpu > this.combinedCapacity || texture > this.combinedCapacity - gpu) {
      return { ok: false, reason: 'capacity', resource: 'gpuTextureBytes' };
    }
    return { ok: true };
  }

  private apply(previous: ContextBudgetAmounts, next: ContextBudgetAmounts, generation: number): void {
    if (generation === this.currentGeneration) this.retiredEntityIds += Math.max(0, previous.entityIds - next.entityIds);
    for (const key of RESOURCES) this.used[key] = this.used[key] - previous[key] + next[key];
  }

  private adjust(entry: Entry, requested: ContextBudgetAmounts): ContextBudgetDecision {
    const values = amounts(requested);
    if (entry.state === 'released') return { ok: false, reason: 'released' };
    const unavailable = this.unavailable(entry.generation);
    if (unavailable) return unavailable;
    const decision = this.check(entry.amounts, values);
    if (!decision.ok) return decision;
    this.apply(entry.amounts, values, entry.generation);
    entry.amounts = values;
    return decision;
  }

  private adopt(entry: Entry, dispose: () => void): ContextBudgetDecision {
    if (typeof dispose !== 'function') throw new TypeError('Resource disposer must be a function');
    if (entry.state === 'adopted') return { ok: false, reason: 'already-adopted' };
    const unavailable = this.unavailable(entry.generation);
    if (unavailable || entry.state === 'released') {
      // A late worker reply can arrive after cancellation/release. Its NEW
      // payload still needs cleanup, but cannot regain this reservation's slot.
      if (entry.state === 'released') dispose();
      else {
        entry.dispose = dispose;
        this.release(entry);
      }
      return unavailable ?? { ok: false, reason: 'released' };
    }
    entry.dispose = dispose;
    entry.state = 'adopted';
    return { ok: true };
  }

  private release(entry: Entry): boolean {
    if (entry.state === 'released' || entry.releasing) return false;
    entry.releasing = true;
    try {
      entry.dispose?.();
      this.apply(entry.amounts, zero(), entry.generation);
      entry.amounts = zero();
      entry.state = 'released';
      this.entries.delete(entry);
      return true;
    } finally { entry.releasing = false; }
  }
}
