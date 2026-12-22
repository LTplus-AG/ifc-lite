/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The sharded pre-pass orchestration of `processParallel`, end to end against
 * scripted workers: the shard scans, the stitch and its early index delivery,
 * the style-slice fan-out, the styles finalize on worker 0, and the three
 * #4902 phase bounds (a silent shard scan, style slice or finalize) with their
 * fallbacks. A load below the shard threshold never enters that path.
 *
 * Each case records, in order, every message the pool posts to every worker,
 * so a change in what is sent, to which worker, or in what order shows up as
 * a transcript diff.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processParallel } from './geometry-parallel.js';
import { CoordinateHandler } from './coordinate-handler.js';
import type { StreamingGeometryEvent } from './index.js';

interface Posted { type?: string; [k: string]: unknown }

/** Class codes of the pre-pass (prepass-routing.ts): styled item, indexed colour map, rel-voids, rel-fills, rel-defines-by-type. */
const STYLED = 4, COLOUR_MAP = 5, VOIDS = 8, FILLS = 9, TYPES = 12;

/** Two shards that stitch at byte 40 into seven entities. */
const SHARDS = [
  { ids: [1, 2, 3, 4], starts: [0, 10, 20, 30], classes: [TYPES, STYLED, STYLED, VOIDS], handoff: 40 },
  { ids: [5, 6, 7], starts: [40, 50, 60], classes: [STYLED, COLOUR_MAP, FILLS], handoff: -1 },
];

interface Script {
  /** Shard scan that never answers. */
  silentShard?: number;
  /** Style slice that never answers. */
  silentSlice?: number;
  /** Worker 0 never answers `finalize-styles`. */
  silentFinalize?: boolean;
  abortOnScan?: AbortController;
}

const ids = (v: unknown) => Array.from(v as ArrayLike<number>);
const spanIds = (v: unknown) => ids(v).filter((_, i) => i % 3 === 0);

/** One transcript line per posted message: the worker, the type, and the fields that matter for this path. */
function summarize(worker: number, msg: Posted): string {
  const at = `w${worker}:${msg.type}`;
  switch (msg.type) {
    case 'scan-shard': return `${at} #${msg.shardIndex}`;
    case 'set-entity-index': return `${at} ${ids(msg.ids)}`;
    case 'resolve-styles-shard': return `${at} #${msg.sliceIndex} [${spanIds(msg.spans)}]`;
    case 'finalize-styles': return `${at} geom=[${ids(msg.geomIds)}] rgba=[${ids(msg.geomColors)}] orphan=[${ids(msg.orphanIds)}] angle=${msg.planeAngleToRadians}`
      + ` colourMaps=[${spanIds(msg.colourMapSpans)}] voids=[${spanIds(msg.voidSpans)}] fills=[${spanIds(msg.fillsSpans)}] types=[${spanIds(msg.definesByTypeSpans ?? [])}]`;
    case 'prepass-streaming-sharded': return `${at} index=[${ids(msg.indexIds)}] classes=[${ids(msg.indexClasses)}]`;
    case 'set-styles': return `${at} [${ids(msg.styleIds)}]`;
    case 'stream-chunk': return `${at} [${ids(msg.jobsFlat).filter((_, i) => i % 3 === 0)}]`;
    default: return at;
  }
}

class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(private readonly index: number, private readonly onPost: (self: FakeWorker, msg: Posted) => void) {}
  terminate(): void { transcript.push(`w${this.index}:terminate`); }
  postMessage(msg: Posted): void { this.onPost(this, msg); }
  reply(data: unknown): void { this.onmessage?.({ data }); }
}

let transcript: string[];
let pendingTimers: Record<string, number>;

beforeEach(() => {
  transcript = [];
  pendingTimers = {};
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function installWorkers(script: Script): void {
  let created = 0;
  vi.stubGlobal('Worker', vi.fn().mockImplementation(function () {
    const index = created++;
    const worker = new FakeWorker(index, (self, msg) => {
      transcript.push(summarize(index, msg));
      // Sample before the next phase arms its timer and before generator teardown.
      if (msg.type === 'set-entity-index' || msg.type === 'finalize-styles' || msg.type === 'stream-chunk') {
        pendingTimers[msg.type] ??= vi.getTimerCount();
      }
      const later = (data: unknown) => queueMicrotask(() => self.reply(data));
      const emit = (event: Record<string, unknown>) => later({ type: 'prepass-stream', event });
      switch (msg.type) {
        case 'scan-shard': {
          const i = msg.shardIndex as number;
          const controller = script.abortOnScan;
          if (controller) {
            if (i === 0) queueMicrotask(() => {
              pendingTimers.beforeAbort = vi.getTimerCount();
              controller.abort();
              pendingTimers.afterAbort = vi.getTimerCount();
            });
            return;
          }
          if (i === script.silentShard) return;
          const s = SHARDS[i] ?? { ids: [], starts: [], classes: [], handoff: -1 };
          later({
            type: 'shard-result', shardIndex: i,
            ids: Uint32Array.from(s.ids), starts: Uint32Array.from(s.starts),
            lengths: new Uint32Array(s.ids.length).fill(10), classes: Uint8Array.from(s.classes), handoff: s.handoff,
          });
          return;
        }
        case 'resolve-styles-shard': {
          const i = msg.sliceIndex as number;
          if (i === script.silentSlice) return;
          const geom = spanIds(msg.spans);
          // Slice 1 claims #2 in red. Slice 2 also claims #2, in blue.
          if (i === 2) geom.push(2);
          const rgba = i === 1 ? [1, 0, 0, 1] : [0, 0, 1, 1];
          later({
            type: 'styles-shard-result', sliceIndex: i,
            orphanIds: Uint32Array.of(100 + i), orphanColors: new Float32Array(4).fill(0.25),
            geomIds: Uint32Array.from(geom), geomColors: Float32Array.from(geom.flatMap(() => rgba)),
            geomFinishes: new Float32Array(geom.length * 2).fill(Number.NaN),
          });
          return;
        }
        case 'finalize-styles': {
          if (script.silentFinalize) return;
          const styleIds = Uint32Array.from(ids(msg.geomIds));
          later({
            type: 'styles-final',
            payload: {
              styleIds, styleColors: new Uint8Array(styleIds.length * 4).fill(128),
              voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0),
            },
          });
          return;
        }
        case 'prepass-streaming':
        case 'prepass-streaming-sharded': {
          const serial = msg.type === 'prepass-streaming';
          emit({ type: 'meta', unitScale: 1, planeAngleToRadians: 0.5, rtcOffset: new Float64Array(3), needsShift: false });
          if (serial) {
            emit({
              type: 'entity-index', ids: Uint32Array.of(1, 2), starts: Uint32Array.of(0, 10), lengths: Uint32Array.of(10, 10),
            });
            emit({
              type: 'styles', styleIds: Uint32Array.of(2), styleColors: new Uint8Array(4).fill(64),
              voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0),
            });
          }
          emit({ type: 'jobs', jobs: Uint32Array.of(1, 0, 10, 2, 10, 10) });
          emit({ type: 'complete', totalJobs: 2 });
          return;
        }
        case 'stream-chunk':
          self.reply({ type: 'batch', meshes: [] });
          self.reply({ type: 'slice-done', seq: msg.seq });
          return;
        case 'stream-end':
          self.reply({ type: 'complete', totalMeshes: 0 });
          return;
        default:
      }
    });
    return worker;
  }));
}

async function load(sourceMB: number, script: Script = {}): Promise<{ events: StreamingGeometryEvent[]; failure: unknown }> {
  installWorkers(script);
  const shared = new SharedArrayBuffer(sourceMB * 1024 * 1024);
  const events: StreamingGeometryEvent[] = [];
  let failure: unknown;
  const drain = (async () => {
    try {
      for await (const event of processParallel(new Uint8Array(shared), new CoordinateHandler(), undefined, shared, {
        workerCountOverride: 2, signal: script.abortOnScan?.signal,
      })) events.push(event);
    } catch (err) {
      failure = err;
    }
  })();
  // Stop immediately after the relevant bound so another phase's leaked timer cannot expire unnoticed.
  const timeout = script.silentShard !== undefined || script.silentSlice !== undefined || script.silentFinalize;
  await vi.advanceTimersByTimeAsync(timeout ? 16_000 : 0);
  await drain;
  expect(vi.getTimerCount()).toBe(0);
  return { events, failure };
}

const failureReasons = (events: StreamingGeometryEvent[]) => {
  const complete = events.find((e) => e.type === 'complete') as { diagnostics?: { failuresByReason: { reason: string }[] } } | undefined;
  return complete?.diagnostics?.failuresByReason.map((r) => r.reason) ?? [];
};

/** What every geometry worker hears when it is created (worker-init.ts), before any load message. */
const created = (w: number) => [
  'init', 'set-merge-layers', 'set-instancing-enabled', 'set-gpu-parametric',
  'set-compute-geometry-hashes', 'set-tessellation-quality', 'set-skip-small-cuts',
].map((type) => `w${w}:${type}`);

/** The stitched index, its slice fan-out (two slices per worker) and the sharded pre-pass, in dispatch order. */
const SHARDED_PREPASS = [
  'w0:scan-shard #0',
  'w1:scan-shard #1',
  'w0:set-entity-index 1,2,3,4,5,6,7',
  'w1:set-entity-index 1,2,3,4,5,6,7',
  'w0:resolve-styles-shard #0 []',
  'w1:resolve-styles-shard #1 [2]',
  'w0:resolve-styles-shard #2 [3]',
  'w1:resolve-styles-shard #3 [5]',
  'w2:prepass-streaming-sharded index=[1,2,3,4,5,6,7] classes=[12,4,4,8,4,5,9]',
];

/** Worker `w` hung in a pre-worker phase: terminated, replaced by worker `by`, which gets the stitched index. */
const replaced = (w: number, by: number) => [`w${w}:terminate`, ...created(by), `w${by}:set-entity-index 1,2,3,4,5,6,7`];

/** The end of a load: each worker's stream-end and terminate, then the pool's teardown. */
const teardown = (a: number, b: number) => [
  'w2:terminate', `w${a}:stream-end`, `w${a}:terminate`, `w${b}:stream-end`, `w${b}:terminate`,
  `w${a}:terminate`, `w${b}:terminate`, 'w2:terminate',
];

describe('processParallel sharded pre-pass orchestration', () => {
  it('stitches the shards, fans the style slices out, and finalizes the merged styles on worker 0', async () => {
    const { events, failure } = await load(8);
    expect(failure).toBeUndefined();
    expect(failureReasons(events)).toEqual([]);
    expect(pendingTimers).toEqual({ 'set-entity-index': 0, 'finalize-styles': 0, 'stream-chunk': 0 });
    expect(transcript).toEqual([
      ...created(0), ...created(1),
      ...SHARDED_PREPASS,
      // Slice order, first claim wins; every slice's orphans; the meta event's angle; the support spans by class.
      'w0:finalize-styles geom=[2,3,5] rgba=[1,0,0,1,0,0,1,1,0,0,1,1] orphan=[100,101,102,103] angle=0.5 colourMaps=[6] voids=[4] fills=[7] types=[1]',
      'w0:stream-start', 'w1:stream-start',
      'w2:terminate',
      'w0:set-styles [2,3,5]', 'w1:set-styles [2,3,5]',
      'w0:stream-chunk [1]', 'w1:stream-chunk [2]',
      'w0:stream-end', 'w0:terminate', 'w1:stream-end', 'w1:terminate', 'w0:terminate', 'w1:terminate', 'w2:terminate',
    ]);
  });

  it('tears down pending shard scans on abort without starting the serial fallback', async () => {
    const { events, failure } = await load(8, { abortOnScan: new AbortController() });
    expect(failure).toBeUndefined();
    expect(events.map(event => event.type)).toEqual(['start', 'model-open']);
    expect(pendingTimers).toEqual({ beforeAbort: 1, afterAbort: 0 });
    expect(transcript).toContain('w0:scan-shard #0');
    expect(transcript).not.toContain('w2:prepass-streaming');
    expect(transcript.slice(-3)).toEqual(['w0:terminate', 'w1:terminate', 'w2:terminate']);
  });

  it('falls back to the serial pre-pass when a shard scan stays silent (#4902), replacing the silent worker', async () => {
    const { events, failure } = await load(8, { silentShard: 1 });
    expect(failure).toBeUndefined();
    expect(failureReasons(events)).toEqual(['shard-scan-timeout']);
    expect(transcript).toEqual([
      ...created(0), ...created(1),
      'w0:scan-shard #0', 'w1:scan-shard #1',
      'w1:terminate', ...created(3),
      'w2:prepass-streaming',
      'w0:stream-start', 'w3:stream-start',
      'w0:set-entity-index 1,2', 'w3:set-entity-index 1,2',
      'w0:set-styles [2]', 'w3:set-styles [2]',
      'w0:stream-chunk [1]', 'w3:stream-chunk [2]',
      ...teardown(0, 3),
    ]);
  });

  it('finalizes with the slices that answered when a style slice stays silent (#4902), on a replacement worker 0', async () => {
    const { events, failure } = await load(8, { silentSlice: 2 });
    expect(failure).toBeUndefined();
    expect(failureReasons(events)).toEqual(['style-slice-timeout']);
    expect(transcript).toEqual([
      ...created(0), ...created(1),
      ...SHARDED_PREPASS,
      'w0:stream-start', 'w1:stream-start',
      'w2:terminate',
      // Slice 2 went to worker 0: it is replaced before the finalize, which goes to the new worker 0.
      ...replaced(0, 3), 'w3:stream-start',
      'w3:finalize-styles geom=[2,5] rgba=[1,0,0,1,0,0,1,1] orphan=[100,101,103] angle=0.5 colourMaps=[6] voids=[4] fills=[7] types=[1]',
      'w3:set-styles [2,5]', 'w1:set-styles [2,5]',
      'w3:stream-chunk [1]', 'w1:stream-chunk [2]',
      ...teardown(3, 1).slice(1),
    ]);
  });

  it('drains with default colours when the styles finalize stays silent (#4902), replacing worker 0', async () => {
    const { events, failure } = await load(8, { silentFinalize: true });
    expect(failure).toBeUndefined();
    expect(failureReasons(events)).toEqual(['styles-finalize-timeout']);
    expect(transcript).toEqual([
      ...created(0), ...created(1),
      ...SHARDED_PREPASS,
      'w0:finalize-styles geom=[2,3,5] rgba=[1,0,0,1,0,0,1,1,0,0,1,1] orphan=[100,101,102,103] angle=0.5 colourMaps=[6] voids=[4] fills=[7] types=[1]',
      'w0:stream-start', 'w1:stream-start',
      'w2:terminate',
      ...replaced(0, 3), 'w3:stream-start',
      'w3:set-styles []', 'w1:set-styles []',
      'w3:stream-chunk [1]', 'w1:stream-chunk [2]',
      ...teardown(3, 1).slice(1),
    ]);
  });

  it('never enters the sharded path below the shard threshold: one serial pre-pass, no shard, slice or finalize message', async () => {
    const { events, failure } = await load(1);
    expect(failure).toBeUndefined();
    expect(failureReasons(events)).toEqual([]);
    expect(transcript).toEqual([
      ...created(0), ...created(1),
      'w2:prepass-streaming',
      'w0:stream-start', 'w1:stream-start',
      'w0:set-entity-index 1,2', 'w1:set-entity-index 1,2',
      'w0:set-styles [2]', 'w1:set-styles [2]',
      'w0:stream-chunk [1]', 'w1:stream-chunk [2]',
      ...teardown(0, 1),
    ]);
  });
});
