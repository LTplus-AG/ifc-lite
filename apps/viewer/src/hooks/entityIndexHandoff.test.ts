/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Issue #3790: on the load path a large model takes in the browser, the parser
 * never scans the file -- the geometry pre-pass hands it the entity index and
 * the model is built from those columns. When that pre-pass stopped at a
 * record whose quoted string or block comment never closed, every record after
 * it is absent from the columns, and the flag saying so is the only evidence
 * that survives the hop. Drop it here and the user gets a partially loaded
 * model with the load reported as clean.
 *
 * The diagnostic itself is emitted downstream, by `scanIfcEntities` on the
 * `pre-scanned` path (pinned in
 * `packages/parser/src/entity-scanner.prescanned-malformed.test.ts`). What
 * this file pins is the hop the viewer owns: the flag reaching the parser
 * worker at all.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryProcessor } from '@ifc-lite/geometry';
import type { WorkerParser } from '@ifc-lite/parser/browser';
import { forwardEntityIndexTo, type EntityIndexSink } from './entityIndexHandoff.js';

/** The slot `useIfcLoader` assigns this callback to, read off `processAdaptive`
 *  itself so it cannot drift from what geometry actually accepts. */
type OnEntityIndex = NonNullable<
  NonNullable<Parameters<GeometryProcessor['processAdaptive']>[1]>['onEntityIndex']
>;

type Call = [
  Uint32Array,
  Uint32Array,
  Uint32Array,
  number | undefined,
  number | undefined,
  Uint16Array | undefined,
  string[] | undefined,
];

function recordingSink(): { sink: EntityIndexSink; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    sink: {
      setEntityIndex(ids, starts, lengths, oversizedIdCount, malformedRecordCount, typeIndices, typeStrings) {
        calls.push([ids, starts, lengths, oversizedIdCount, malformedRecordCount, typeIndices, typeStrings]);
      },
    },
  };
}

const IDS = Uint32Array.from([1]);
const STARTS = Uint32Array.from([0]);
const LENGTHS = Uint32Array.from([10]);

describe('forwardEntityIndexTo (#3790 pre-pass handoff)', () => {
  it('forwards the malformed-record stop alongside the columns', () => {
    const { sink, calls } = recordingSink();

    forwardEntityIndexTo(() => sink)(IDS, STARTS, LENGTHS, 0, 1);

    assert.equal(calls.length, 1);
    assert.equal(calls[0][4], 1);
  });

  it('forwards the #3395 refusal count on the same call, not instead of it', () => {
    // Both numbers ride the same hop and are independently droppable -- a fix
    // that threads one and forgets the other is the failure this pins.
    const { sink, calls } = recordingSink();

    forwardEntityIndexTo(() => sink)(IDS, STARTS, LENGTHS, 3, 1);

    assert.equal(calls[0][3], 3);
    assert.equal(calls[0][4], 1);
  });

  it('passes a clean pre-pass through as 0, not as absent', () => {
    // A real zero is the statement "this producer reports, and it found none",
    // which is the only thing that makes a nonzero elsewhere mean anything.
    const { sink, calls } = recordingSink();

    forwardEntityIndexTo(() => sink)(IDS, STARTS, LENGTHS, 0, 0);

    assert.equal(calls[0][4], 0);
  });

  it('leaves an unreported count undefined rather than coercing it to 0', () => {
    // `undefined` means "this producer does not report", which is not the claim
    // `0` makes. The parser side decides what to do with the difference.
    const { sink, calls } = recordingSink();

    forwardEntityIndexTo(() => sink)(IDS, STARTS, LENGTHS);

    assert.equal(calls[0][3], undefined);
    assert.equal(calls[0][4], undefined);
  });

  it('is a no-op when the parser fell back to the main thread', () => {
    // `workerParserInstance` is null on that path; the callback still fires.
    assert.doesNotThrow(() => forwardEntityIndexTo(() => null)(IDS, STARTS, LENGTHS, 0, 1));
  });

  it('reads the sink when the callback fires, not when it is built', () => {
    // The hook's real ordering, and the whole reason this takes a resolver:
    // `processAdaptive` is called synchronously, while `workerParserInstance`
    // is not assigned until the `setTimeout(startDataModelParsing, 0)` task
    // runs. A helper that captured the VALUE would close over null forever and
    // silently drop every count on exactly the loads this issue is about.
    let instance: EntityIndexSink | null = null;
    const onEntityIndex = forwardEntityIndexTo(() => instance);

    const { sink, calls } = recordingSink();
    instance = sink;
    onEntityIndex(IDS, STARTS, LENGTHS, 3, 1);

    assert.equal(calls.length, 1);
    assert.equal(calls[0][3], 3);
    assert.equal(calls[0][4], 1);
  });

  it('declares all seven parameters, so a shortened forward is caught', () => {
    // The regression this guards: someone replaces the helper's body (or the
    // call site's use of it) with a shortened forward. TypeScript cannot see
    // that -- optional parameters match on both sides -- so `Function.length`
    // pins all seven parameters (columns, both refusal counts, and scan-time types).
    assert.equal(forwardEntityIndexTo(() => null).length, 7);
  });

  it('forwards scan-time typeIndices and typeStrings (args 6 and 7) immediately and on deferred release', () => {
    const typeIndices = Uint16Array.from([0]);
    const typeStrings = ['IFCWALL'];

    const imm = recordingSink();
    forwardEntityIndexTo(() => imm.sink)(IDS, STARTS, LENGTHS, 0, 0, typeIndices, typeStrings);
    assert.equal(imm.calls[0][5], typeIndices);
    assert.equal(imm.calls[0][6], typeStrings);

    const def = recordingSink();
    const handoff = forwardEntityIndexTo(() => def.sink, true);
    handoff(IDS, STARTS, LENGTHS, 1, 0, typeIndices, typeStrings);
    assert.equal(def.calls.length, 0);
    handoff.release();
    assert.equal(def.calls.length, 1);
    assert.equal(def.calls[0][5], typeIndices);
    assert.equal(def.calls[0][6], typeStrings);
  });
});

describe('deferred entity-index handoff for cold-load memory', () => {
  it('ends an unfulfilled index wait on stream shutdown, not on early release (#16104)', async () => {
    let releases = 0;
    let wake!: () => void;
    const waiting = new Promise<void>(resolve => { wake = resolve; });
    const handoff = forwardEntityIndexTo(() => null, true, null, () => { releases++; wake(); });
    handoff.release();
    assert.equal(releases, 0);
    handoff.release(true);
    handoff.release(true);
    await Promise.race([waiting, new Promise((_, reject) =>
      setTimeout(() => reject(new Error('still waiting for an index after shutdown')), 50))]);
    assert.equal(releases, 1);
  });

  it('delivers an index that arrived before the parser started (#16104)', () => {
    let parser: EntityIndexSink | null = null;
    const handoff = forwardEntityIndexTo(() => parser, false, null, () => assert.fail('index was available'));
    handoff(IDS, STARTS, LENGTHS, 1, 1);
    handoff.release(true);
    const { sink, calls } = recordingSink();
    parser = sink;
    handoff.connect();
    assert.deepEqual(calls, [[IDS, STARTS, LENGTHS, 1, 1, undefined, undefined]]);
  });

  it('keeps the original shared views and both refusal diagnostics until release', () => {
    const { sink, calls } = recordingSink();
    const handoff = forwardEntityIndexTo(() => sink, true);
    handoff(IDS, STARTS, LENGTHS, 3, 1);
    assert.equal(calls.length, 0, 'metadata must not allocate before the worker-completion signal');
    handoff.release();
    handoff.release();
    assert.equal(calls.length, 1, 'completion followed by shutdown must not deliver twice');
    assert.equal(calls[0][0], IDS, 'do not copy the shared index');
    assert.equal(calls[0][1], STARTS);
    assert.equal(calls[0][2], LENGTHS);
    assert.deepEqual(calls[0].slice(3, 5), [3, 1]);
  });

  it('forwards a late index when the geometry completion signal arrived first', () => {
    const { sink, calls } = recordingSink();
    const handoff = forwardEntityIndexTo(() => sink, true);
    handoff.release();
    handoff(IDS, STARTS, LENGTHS, 0, 0);
    assert.deepEqual(calls, [[IDS, STARTS, LENGTHS, 0, 0, undefined, undefined]]);
  });

  it('uses the current parser when an empty or failed stream releases metadata', () => {
    let parser: EntityIndexSink | null = null;
    const handoff = forwardEntityIndexTo(() => parser, true);
    handoff(IDS, STARTS, LENGTHS);
    const { sink, calls } = recordingSink();
    parser = sink;
    handoff.release();
    assert.deepEqual(calls, [[IDS, STARTS, LENGTHS, undefined, undefined, undefined, undefined]]);
  });

  it('#13015: a File index waits for the shared source even after the contiguous-path deadline', (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    let parser: EntityIndexSink | null = null;
    const handoff = forwardEntityIndexTo(() => parser, true, null);
    const typeIndices = Uint16Array.of(0);
    const typeStrings = ['IFCWALL'];
    handoff(IDS, STARTS, LENGTHS, 3, 1, typeIndices, typeStrings);
    context.mock.timers.tick(10_001);

    const { sink, calls } = recordingSink();
    parser = sink;
    handoff.release();
    assert.deepEqual(calls, [[IDS, STARTS, LENGTHS, 3, 1, typeIndices, typeStrings]]);
  });

  it('does not retain an obsolete handoff after the parser falls back', () => {
    let parser: EntityIndexSink | null = null;
    const handoff = forwardEntityIndexTo(() => parser, true);
    handoff(IDS, STARTS, LENGTHS, 3, 1);
    handoff.release();
    const { sink, calls } = recordingSink();
    parser = sink;
    handoff.release();
    assert.equal(calls.length, 0);
    handoff(IDS, STARTS, LENGTHS, 0, 0);
    assert.deepEqual(calls, [[IDS, STARTS, LENGTHS, 0, 0, undefined, undefined]]);
  });

  it('releases a slow geometry stream before the parser needs its own fallback scan', { timeout: 2000 }, async () => {
    const { sink, calls } = recordingSink();
    await new Promise<void>(resolve => {
      const handoff = forwardEntityIndexTo(() => ({
        setEntityIndex(...args) { sink.setEntityIndex(...args); resolve(); },
      }), true, 1);
      handoff(IDS, STARTS, LENGTHS, 3, 1);
    });
    assert.deepEqual(calls, [[IDS, STARTS, LENGTHS, 3, 1, undefined, undefined]]);
  });

  it('reports delivery failure without retrying stale columns at shutdown', () => {
    const failure = new Error('parser stopped');
    let attempts = 0;
    const handoff = forwardEntityIndexTo(() => ({ setEntityIndex() { attempts++; throw failure; } }), true);
    handoff(IDS, STARTS, LENGTHS);
    assert.throws(() => handoff.release(), failure);
    handoff.release();
    assert.equal(attempts, 1);
  });
});

/**
 * The two ends of the hop, pinned as types. Compile-time; `pnpm typecheck`
 * is what runs them.
 *
 * `useIfcLoader` holds its parser as `(WorkerParser & EntityIndexSink) | null`,
 * so the first is the same check the hook's own declaration makes: if
 * `WorkerParser.setEntityIndex` stops accepting the two counts, this fails to
 * compile rather than the numbers going quietly missing.
 *
 * The second is the other end, and it compares PARAMETER TUPLES rather than
 * the two function types. Plain assignability is no good here in either
 * direction: TypeScript lets a function with fewer parameters stand in for one
 * with more, so geometry could widen `onEntityIndex` with a sixth argument
 * while this handoff kept forwarding five and silently dropped it -- this
 * issue's own failure mode, one release later. Verified by mutation: an
 * optional sixth parameter added to geometry's callback leaves a both-ways
 * assignability check green, and turns this one red.
 */
type Exactly<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

const _sinkIsTheParser: EntityIndexSink = null as unknown as WorkerParser;
const _handoffTakesExactlyTheSlotsArguments: Exactly<
  Parameters<OnEntityIndex>,
  Parameters<ReturnType<typeof forwardEntityIndexTo>>
> = true;
void _sinkIsTheParser;
void _handoffTakesExactlyTheSlotsArguments;
