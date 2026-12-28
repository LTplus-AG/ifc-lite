/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `confirmRelayHoldsState` (#4446): keeps asking the relay until its state
 * vector covers the owner's, backs off between probes, charges the
 * unreachable budget only to failing probes, caps the whole wait, stops the
 * moment the join is abandoned, and has nothing to confirm without a relay.
 * The cover check is the real `stateVectorCovers` over a real session's state
 * vector; only the socket read is scripted — a relay that catches up one
 * owner write per probe. (Each `set` of a fresh key is one Yjs struct, so a
 * client's clock after N such writes is N.)
 */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createCollabSession, stateVectorCovers, type CollabSession } from '@ifc-lite/collab';
import { confirmRelayHoldsState, type ConfirmRelayInput, type RelayProbe } from './relay-confirm.js';

const user = { id: 'owner', name: 'Owner', color: '#000' };

/** A memory session with `writes` fresh keys set, i.e. an own clock of `writes`. */
async function ownerWith(writes: number): Promise<CollabSession> {
  const session = await createCollabSession({ roomId: `relay-${Math.random()}`, user, provider: 'memory' });
  for (let i = 0; i < writes; i++) session.doc.getMap('m').set(`k${i}`, i);
  return session;
}

/** A relay whose held clock for the owner advances by one per probe, starting at `from`. */
function laggingRelay(clientId: number, from: number, upTo: number) {
  let probes = 0;
  return {
    probes: () => probes,
    collab: {
      stateVectorCovers,
      fetchRoomStateVector: async () => {
        const clock = Math.min(from + probes, upTo);
        probes++;
        return new Map<number, number>(clock > 0 ? [[clientId, clock]] : []);
      },
    },
  };
}

function inputFor(
  owner: CollabSession,
  collab: RelayProbe,
  overrides: Partial<ConfirmRelayInput> = {},
): ConfirmRelayInput {
  return {
    collab,
    serverUrl: 'ws://relay',
    roomId: 'r',
    token: 't',
    stateVector: owner.captureBaseline(),
    isCurrent: () => true,
    intervalMs: 1,
    ...overrides,
  };
}

/**
 * Runs `run` on a virtual clock that starts at 0, for at most `limitMs`, and
 * says how long it took. Real timers fire late on a busy machine, so the number
 * of probes within a real budget depends on the load.
 */
async function onVirtualClock<T>(limitMs: number, run: () => Promise<T>): Promise<{ result: T; tookMs: number }> {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    let tookMs = -1;
    const pending = run().finally(() => { tookMs = Date.now(); });
    // In 1 ms steps, so that each `setTimeout` of the production loop gets its
    // own turn to schedule the next one.
    for (let ms = 0; ms < limitMs && tookMs < 0; ms++) {
      mock.timers.tick(1);
      // Drain the microtask queue fully (via a REAL setImmediate, not the
      // mocked clock) before the next tick, so the production loop's
      // `await` chain settles at each 1 ms mark instead of racing ahead.
      await new Promise((resolve) => { setImmediate(resolve); });
    }
    assert.ok(tookMs >= 0, `still waiting after ${limitMs} ms`);
    return { result: await pending, tookMs };
  } finally {
    mock.timers.reset();
  }
}

describe('confirmRelayHoldsState (#4446)', () => {
  it('polls until the relay has caught up, then confirms', async () => {
    const owner = await ownerWith(2);
    try {
      const relay = laggingRelay(owner.clientId, 0, 2);
      assert.equal(await confirmRelayHoldsState(inputFor(owner, relay.collab)), true);
      assert.equal(relay.probes(), 3, 'two probes said "behind" (clock 0, then 1), the third covered');
    } finally {
      owner.dispose();
    }
  });

  it('a reachable relay that is still behind is waited for past the unreachable budget, up to the hard cap', async () => {
    const owner = await ownerWith(1);
    try {
      const relay = laggingRelay(owner.clientId, 0, 0);
      const { result: ok, tookMs } = await onVirtualClock(200, () => confirmRelayHoldsState(
        inputFor(owner, relay.collab, { unreachableMs: 5, maxWaitMs: 60, intervalMs: 2, maxIntervalMs: 4 }),
      ));
      assert.equal(ok, false);
      assert.ok(tookMs >= 60, `the 5 ms unreachable budget did not apply to a relay that answered, took ${tookMs}`);
      assert.ok(relay.probes() >= 5, 'it kept asking until the cap');
    } finally {
      owner.dispose();
    }
  });

  it('gives up once the relay has been out of reach for the whole budget', async () => {
    const owner = await ownerWith(1);
    try {
      let calls = 0;
      const collab: RelayProbe = {
        stateVectorCovers,
        fetchRoomStateVector: async () => {
          calls++;
          throw new Error('ECONNREFUSED');
        },
      };
      const { result: ok, tookMs } = await onVirtualClock(6_000, () =>
        confirmRelayHoldsState(inputFor(owner, collab, { unreachableMs: 30, maxWaitMs: 5_000, intervalMs: 2, maxIntervalMs: 4 })));
      assert.equal(ok, false);
      assert.ok(tookMs >= 30 && tookMs < 100, `the unreachable budget, not the hard cap, ended the wait, took ${tookMs}`);
      assert.ok(calls >= 3, 'it retried while the budget lasted');
    } finally {
      owner.dispose();
    }
  });

  it('backs off between probes: 20 → 40 → 80 ms, capped, first probe immediate', async () => {
    // A fake clock (node:test's `mock.timers`) replaces the real-timer wall-clock
    // assertions this test used to make: under CPU contention a `setTimeout(r, 80)`
    // can fire a few ms late, and a lower bound close to the nominal delay was
    // observed to fail once ("later gaps capped at ~80 ms, got 77,80"). Advancing
    // a virtual clock makes the backoff schedule exact and load-independent, and
    // this test runs in real time close to zero.
    const owner = await ownerWith(1);
    try {
      const at: number[] = [];
      const relay = laggingRelay(owner.clientId, 0, 0);
      const collab: RelayProbe = {
        stateVectorCovers,
        fetchRoomStateVector: async () => {
          at.push(Date.now());
          return relay.collab.fetchRoomStateVector();
        },
      };
      const { result: ok } = await onVirtualClock(400, () => confirmRelayHoldsState(
        inputFor(owner, collab, { intervalMs: 20, maxIntervalMs: 80, maxWaitMs: 300 }),
      ));
      assert.equal(ok, false, 'the relay never catches up, so the wait times out');
      assert.equal(at[0], 0, 'first probe fired immediately');
      const gaps = at.slice(1).map((t, i) => t - at[i]);
      // The fake clock is exact; a gap can still land 1-2 ms past its nominal
      // value because it takes the production code a couple of microtask turns,
      // after a probe resolves, to register the next `setTimeout` — turns this
      // harness's tick loop can straddle. That slack is fixed by the harness,
      // not by wall-clock scheduling, so it does not reintroduce flakiness.
      const nominal = [20, 40, 80, 80];
      assert.deepEqual(gaps.length, nominal.length, `expected ${nominal.length} probes, got gaps ${gaps.join(',')}`);
      gaps.forEach((gap, i) => {
        assert.ok(
          gap >= nominal[i] && gap <= nominal[i] + 3,
          `gap ${i} should be ${nominal[i]} (+0..3 ms of harness slack), got ${gap}`,
        );
      });
    } finally {
      owner.dispose();
    }
  });

  it('treats a failing probe as "not yet" and still confirms once one succeeds', async () => {
    const owner = await ownerWith(1);
    try {
      let calls = 0;
      const collab: RelayProbe = {
        stateVectorCovers,
        fetchRoomStateVector: async () => {
          calls++;
          if (calls === 1) throw new Error('socket closed before the handshake');
          return new Map([[owner.clientId, 1]]);
        },
      };
      assert.equal(await confirmRelayHoldsState(inputFor(owner, collab)), true);
      assert.equal(calls, 2);
    } finally {
      owner.dispose();
    }
  });

  it('stops probing the moment the join is abandoned', async () => {
    const owner = await ownerWith(1);
    try {
      let current = true;
      let calls = 0;
      const collab: RelayProbe = {
        stateVectorCovers,
        fetchRoomStateVector: async () => {
          calls++;
          current = false; // Leave landed mid-probe
          return new Map<number, number>();
        },
      };
      assert.equal(await confirmRelayHoldsState(inputFor(owner, collab, { isCurrent: () => current })), false);
      assert.equal(calls, 1);
    } finally {
      owner.dispose();
    }
  });

  it('a local-only session (no relay) has nothing to confirm', async () => {
    const collab: RelayProbe = {
      stateVectorCovers,
      fetchRoomStateVector: async () => {
        throw new Error('must not be called');
      },
    };
    assert.equal(
      await confirmRelayHoldsState({ collab, serverUrl: null, roomId: 'r', token: undefined, stateVector: new Uint8Array([0]), isCurrent: () => true }),
      true,
    );
  });
});
