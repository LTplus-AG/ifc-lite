/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ContextBudgetLedger } from './context-budget.js';
import type { ContextBudgetAmounts, ContextBudgetReservation } from './context-budget-types.js';

const values = (change: Partial<ContextBudgetAmounts> = {}): ContextBudgetAmounts => ({
  inFlightBytes: 0, decodedBytes: 0, gpuBytes: 0, textureBytes: 0, entityIds: 0, ...change,
});
const capacities = values({ inFlightBytes: 128, decodedBytes: 128, gpuBytes: 128, textureBytes: 128, entityIds: 50 });
function reserve(ledger: ContextBudgetLedger, amounts: ContextBudgetAmounts): ContextBudgetReservation {
  const result = ledger.tryReserve(ledger.generation, amounts);
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error('Reservation refused');
  return result.reservation;
}

describe('context hard budget (#13091 W08)', () => {
  it('refuses each resource and combined GPU/texture at the boundary without changing any accounting', () => {
    for (const resource of Object.keys(capacities) as (keyof ContextBudgetAmounts)[]) {
      const ledger = new ContextBudgetLedger(capacities, { gpuTextureBytes: 256 });
      const first = reserve(ledger, values({ [resource]: capacities[resource] }));
      const before = ledger.snapshot();
      assert.deepEqual(ledger.tryReserve(ledger.generation, values({ [resource]: 1 })), { ok: false, reason: 'capacity', resource });
      assert.deepEqual(ledger.snapshot(), before);
      first.release(); ledger.dispose(); assert.deepEqual(ledger.snapshot().used, values());
    }
    const ledger = new ContextBudgetLedger(capacities, { gpuTextureBytes: 128 });
    reserve(ledger, values({ gpuBytes: 80, textureBytes: 48 }));
    const before = ledger.snapshot();
    assert.deepEqual(ledger.tryReserve(0, values({ textureBytes: 1 })), { ok: false, reason: 'capacity', resource: 'gpuTextureBytes' });
    assert.deepEqual(ledger.snapshot(), before);
  });

  it('validates integers and handles exact safe-integer capacity without arithmetic overflow', () => {
    for (const invalid of [-1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => new ContextBudgetLedger(values({ decodedBytes: invalid })), RangeError);
      const ledger = new ContextBudgetLedger(capacities);
      assert.throws(() => ledger.tryReserve(0, values({ gpuBytes: invalid })), RangeError);
      assert.throws(() => ledger.tryReserve(invalid, values()), RangeError);
    }
    const ledger = new ContextBudgetLedger(values({ decodedBytes: Number.MAX_SAFE_INTEGER }));
    reserve(ledger, values({ decodedBytes: Number.MAX_SAFE_INTEGER - 1 }));
    reserve(ledger, values({ decodedBytes: 1 }));
    assert.equal(ledger.snapshot().used.decodedBytes, Number.MAX_SAFE_INTEGER);
    assert.deepEqual(ledger.tryReserve(0, values({ decodedBytes: 1 })), { ok: false, reason: 'capacity', resource: 'decodedBytes' });
    ledger.dispose(); assert.deepEqual(ledger.snapshot().used, values());
  });

  it('adjusts atomically before larger allocations and never recycles source identities within an AOI generation', () => {
    const ledger = new ContextBudgetLedger(capacities);
    const lease = reserve(ledger, values({ inFlightBytes: 32, decodedBytes: 64, entityIds: 50 }));
    const before = ledger.snapshot();
    assert.deepEqual(lease.adjust(values({ gpuBytes: 129 })), { ok: false, reason: 'capacity', resource: 'gpuBytes' });
    assert.deepEqual(ledger.snapshot(), before);
    assert.equal(lease.adjust(values({ decodedBytes: 64, gpuBytes: 96, entityIds: 40 })).ok, true);
    assert.equal(ledger.snapshot().retiredEntityIds, 10);
    assert.deepEqual(ledger.tryReserve(0, values({ entityIds: 1 })), { ok: false, reason: 'capacity', resource: 'entityIds' });
    lease.release(); assert.deepEqual(ledger.snapshot().used, values());
    assert.equal(ledger.snapshot().retiredEntityIds, 50);
    assert.equal(ledger.tryReserve(0, values({ entityIds: 1 })).ok, false);
    ledger.nextGeneration();
    assert.equal(ledger.tryReserve(1, values({ entityIds: 50 })).ok, true);
    ledger.dispose(); assert.deepEqual(ledger.snapshot().used, values());
  });

  it('keeps stale workers charged until their real cleanup and disposes a late payload exactly once', () => {
    const ledger = new ContextBudgetLedger(capacities);
    const pending = reserve(ledger, values({ inFlightBytes: 64, decodedBytes: 128 }));
    const buffer = new Uint8Array(128);
    let live: Uint8Array | undefined = buffer;
    ledger.nextGeneration();
    assert.equal(ledger.snapshot().used.decodedBytes, live.byteLength);
    assert.deepEqual(pending.adjust(values()), { ok: false, reason: 'stale-generation' });
    assert.equal(ledger.tryReserve(0, values()).ok, false);
    assert.equal(ledger.tryReserve(1, values({ decodedBytes: 1 })).ok, false);
    let cleanups = 0;
    assert.deepEqual(pending.adopt(() => { live = undefined; cleanups++; }), { ok: false, reason: 'stale-generation' });
    assert.equal(live, undefined); assert.equal(cleanups, 1);
    assert.equal(pending.release(), false); assert.equal(cleanups, 1);
    assert.deepEqual(ledger.snapshot().used, values());
  });

  it('preserves accounting when stale adoption cleanup throws and retries cleanup through disposal', () => {
    const ledger = new ContextBudgetLedger(capacities);
    const pending = reserve(ledger, values({ decodedBytes: 32 }));
    ledger.nextGeneration();
    let fail = true; let released = false;
    assert.throws(() => pending.adopt(() => { if (fail) throw new Error('worker cleanup failed'); released = true; }), /worker cleanup failed/);
    assert.equal(ledger.snapshot().used.decodedBytes, 32);
    fail = false; ledger.dispose();
    assert.equal(released, true); assert.deepEqual(ledger.snapshot().used, values());
  });

  it('attempts all disposers after an error, retains failed owners and is idempotent after successful disposal', () => {
    const ledger = new ContextBudgetLedger(capacities);
    const a = reserve(ledger, values({ decodedBytes: 32 }));
    const b = reserve(ledger, values({ gpuBytes: 64 }));
    let fail = true; let aCalls = 0; let bCalls = 0;
    a.adopt(() => { aCalls++; if (fail) throw new Error('a failed'); });
    b.adopt(() => { bCalls++; });
    assert.throws(() => ledger.dispose(), AggregateError);
    assert.equal(aCalls, 1); assert.equal(bCalls, 1);
    assert.equal(ledger.snapshot().used.decodedBytes, 32); assert.equal(ledger.snapshot().used.gpuBytes, 0);
    assert.equal(ledger.tryReserve(ledger.generation, values()).ok, false);
    fail = false; ledger.dispose(); ledger.dispose();
    assert.equal(aCalls, 2); assert.equal(bCalls, 1);
    assert.deepEqual(ledger.snapshot().used, values());
    assert.equal(ledger.snapshot().reservations, 0);
  });

  it('keeps a parent visible until replacement adoption and releases exactly to zero across 20 AOI replacements', () => {
    const ledger = new ContextBudgetLedger(capacities);
    let cpu = 0; let gpu = 0; let retained: ContextBudgetReservation | undefined;
    for (let aoi = 0; aoi < 20; aoi++) {
      const stale = reserve(ledger, values({ inFlightBytes: 8, decodedBytes: 8 }));
      let staleBytes: Uint8Array | undefined = new Uint8Array(8);
      ledger.nextGeneration();
      assert.equal(stale.adopt(() => { staleBytes = undefined; }).ok, false);
      assert.equal(staleBytes, undefined);
      const incoming = reserve(ledger, values({ inFlightBytes: 16, decodedBytes: 64, gpuBytes: 64, entityIds: 5 }));
      const positions = new Float32Array(16); cpu += positions.byteLength; gpu += 64;
      assert.equal(ledger.snapshot().used.decodedBytes, cpu);
      assert.equal(ledger.snapshot().used.gpuBytes, gpu);
      assert.ok(cpu <= capacities.decodedBytes && gpu <= capacities.gpuBytes);
      incoming.adjust(values({ decodedBytes: 64, gpuBytes: 64, entityIds: 5 }));
      let live = true;
      assert.equal(incoming.adopt(() => { if (live) { live = false; cpu -= positions.byteLength; gpu -= 64; } }).ok, true);
      retained?.release(); // Only after successful child adoption.
      retained = incoming;
      assert.equal(cpu, 64); assert.equal(gpu, 64);
    }
    retained?.release(); ledger.dispose();
    assert.equal(cpu, 0); assert.equal(gpu, 0);
    assert.deepEqual(ledger.snapshot().used, values());
    assert.equal(ledger.snapshot().retiredEntityIds, 0);
    assert.equal(ledger.snapshot().reservations, 0);
  });
});

it('#13091 bounds even zero-byte reservation metadata and never exposes mutable accounting', () => {
  const ledger = new ContextBudgetLedger(capacities, { maxReservations: 2 });
  const first = reserve(ledger, values());
  reserve(ledger, values());
  assert.deepEqual(ledger.tryReserve(0, values()), { ok: false, reason: 'capacity', resource: 'reservations' });
  assert.equal(Object.isFrozen(first.amounts), true);
  assert.equal(Object.isFrozen(ledger.snapshot().used), true);
  assert.equal(first.release(), true);
  assert.equal(first.release(), false);
  assert.equal(ledger.tryReserve(0, values()).ok, true);
  ledger.dispose();
  assert.equal(ledger.snapshot().reservations, 0);
});
