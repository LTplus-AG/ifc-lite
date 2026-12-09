/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #7955 M2-C: the loader's geometry seam. A retained load must never put
 * exact geometry on screen — not from the geometry cache, not from the
 * server, not for a refused product — and the exact path must be untouched.
 *
 * `useIfcLoader` reads the cache only when `cachePlan.shouldCache` and asks the
 * server only when `serverEnabled`; both come from the kernel decided here.
 * The retained stream is driven through the real `RetainedClient` by a host
 * protocol fixture (no kernel or geometry implementation is imitated).
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_HUNG_JOB_TIMEOUT_MS, GeometryProcessor, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { getGeomWorkerOverride } from '@/store/constants';
import { chooseGeometryKernel } from '@/store/geometryKernel';
import { RetainedClient } from '@/lib/retained/retained-client';
import { beginRetainedLoad } from '@/lib/retained/retainedLoad';
import { ScriptedHostWorker, complete, published, refused, start, stepFile } from '@/test/retained-host-fixture';
import { planCacheWrite } from '../cacheTier.js';
import { forwardEntityIndexTo } from '../entityIndexHandoff.js';
import { createModelLoadActivity } from '../modelLoadCanceller.js';
import { adaptiveGeometryOptions } from './adaptiveGeometryOptions.js';
import { beginGeometryKernel, openGeometryEvents, type GeometryEventRequest } from './geometryEventSource.js';
import type { FastGeometryRun } from './fastPath.js';

const MIB = 1024 * 1024;
const TIERS = { meshOnlyEnabled: true, minSize: 10 * MIB, maxSourceSize: 150 * MIB, maxMeshOnlySize: 400 * MIB };

function seedModel(id: string): void {
  useViewerStore.getState().addModel({
    id, name: `${id}.ifc`, ifcDataStore: null, geometryResult: null, visible: true, collapsed: false,
    schemaVersion: 'IFC4', loadedAt: 0, fileSize: 0, idOffset: 0, maxExpressId: 0, loadState: 'streaming-geometry',
  });
}

function request(modelId: string): GeometryEventRequest {
  return {
    processor: new GeometryProcessor(), view: new Uint8Array([1, 2, 3]), fileSizeMB: 0,
    signal: new AbortController().signal, stallPhaseHandle: {}, onEntityIndex: forwardEntityIndexTo(() => null),
    trace: undefined, modelId, activity: createModelLoadActivity(`${modelId}.ifc`),
  };
}

async function drain(events: AsyncIterable<StreamingGeometryEvent>): Promise<StreamingGeometryEvent[]> {
  const out: StreamingGeometryEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

afterEach(() => {
  chooseGeometryKernel('exact');
  useViewerStore.getState().clearAllModels();
});

describe('#7955 M2-C geometry event source', () => {
  it('a processed model (no source bytes) is exact even when retained is chosen', () => {
    chooseGeometryKernel('retained');
    const kernel = beginGeometryKernel(new File([], 'stored.ifc'), { kind: 'primary' }, () => {}, { hasSourceBytes: false });
    assert.equal(kernel.kind, 'exact', 'the retained engine has no bytes to run on');
    assert.equal(kernel.refused, undefined, 'never waits for or fetches the retained engine');
    assert.equal(kernel.serverEnabled, true);
  });

  it('a retained load never reads or writes the exact geometry cache and never asks the server', () => {
    chooseGeometryKernel('retained');
    const kernel = beginGeometryKernel(stepFile(), { kind: 'primary' }, () => {}, { hasSourceBytes: true });
    assert.equal(kernel.kind, 'retained');
    assert.equal(kernel.refused, undefined, 'a primary STEP load is in retained scope');
    for (const bytes of [20 * MIB, 200 * MIB]) {
      const exactPlan = planCacheWrite(bytes, TIERS);
      assert.equal(exactPlan.shouldCache, true, `precondition: an exact load of ${bytes / MIB} MiB would use the cache`);
      const plan = kernel.cachePlan(exactPlan);
      assert.equal(plan.shouldCache, false, `retained ${bytes / MIB} MiB: the loader must not call getCached nor write the cache`);
      assert.equal(plan.tier, 'none');
    }
    assert.equal(kernel.serverEnabled, false, 'retained: the loader must not call loadFromServer');
  });

  it('the exact kernel keeps the cache plan and the server exactly as planned', () => {
    const kernel = beginGeometryKernel(stepFile(), { kind: 'primary' }, () => {}, { hasSourceBytes: true });
    assert.equal(kernel.kind, 'exact');
    assert.equal(kernel.events, undefined, 'exact streams through processAdaptive');
    const plan = planCacheWrite(20 * MIB, TIERS);
    assert.deepEqual(kernel.cachePlan(plan), plan);
    assert.equal(kernel.serverEnabled, true);
    assert.equal(kernel.refuseSource('ifcx', 1, { modelId: 'm', activity: createModelLoadActivity('m') }), false);
  });

  it('passes the shared adaptive options with hung-call recovery to the exact stream (#4884)', async (t) => {
    // Distinct values for every optional source field, so a swapped or dropped field fails below.
    const input: GeometryEventRequest = {
      ...request('m'),
      existingSab: new SharedArrayBuffer(8),
      sharedRtcOffset: { x: 1, y: 2, z: 3 },
      sourceFingerprint: new SharedArrayBuffer(16),
    };
    const kernel = beginGeometryKernel(undefined, { kind: 'primary' }, () => {}, { hasSourceBytes: false });
    const processAdaptive = t.mock.method(input.processor, 'processAdaptive', async function* (
      ..._args: Parameters<GeometryProcessor['processAdaptive']>
    ) {});

    await drain(openGeometryEvents(kernel, input));

    assert.equal(processAdaptive.mock.callCount(), 1);
    const [view, options] = processAdaptive.mock.calls[0].arguments;
    assert.equal(view, input.view);
    assert.equal(options?.hungJobTimeoutMs, DEFAULT_HUNG_JOB_TIMEOUT_MS);
    assert.equal(options?.existingSab, input.existingSab);
    assert.equal(options?.sharedRtcOffset, input.sharedRtcOffset);
    assert.equal(options?.sourceFingerprint, input.sourceFingerprint);
    assert.equal(options?.signal, input.signal);
    assert.equal(options?.trace, input.trace);
    assert.deepEqual(options, adaptiveGeometryOptions({
      fileSizeMB: input.fileSizeMB,
      signal: input.signal,
      stallPhaseHandle: input.stallPhaseHandle,
      existingSab: input.existingSab,
      sharedRtcOffset: input.sharedRtcOffset,
      onEntityIndex: input.onEntityIndex,
      sourceFingerprint: input.sourceFingerprint,
      workerCountOverride: getGeomWorkerOverride(),
      trace: input.trace,
    }));
  });

  it('marks the fast-path first batch on the load trace once (#13126)', async () => {
    const marks: string[] = [];
    const trace = { milestone: (name: string) => marks.push(name) } as unknown as GeometryEventRequest['trace'];
    const batch = { type: 'batch', meshes: [] } as unknown as StreamingGeometryEvent;
    const fastRun = {
      events: (async function* () { yield { type: 'start', totalEstimate: 1 } as StreamingGeometryEvent; yield batch; yield batch; })(),
      cancel() {},
    } as unknown as FastGeometryRun;
    const kernel = beginGeometryKernel(undefined, { kind: 'primary' }, () => {}, { hasSourceBytes: false });

    await drain(openGeometryEvents(kernel, { ...request('m'), trace, fastRun }));

    assert.deepEqual(marks, ['geometry.fastPathFirstBatch']);
  });

  it('a fast-path claim that falls back marks no fast-path first batch (#13126)', async (t) => {
    const marks: string[] = [];
    const trace = { milestone: (name: string) => marks.push(name) } as unknown as GeometryEventRequest['trace'];
    const input: GeometryEventRequest = {
      ...request('m'),
      trace,
      fastRun: {
        events: { [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error('spare died')) }) },
        cancel() {},
      } as unknown as FastGeometryRun,
    };
    t.mock.method(console, 'warn', () => {});
    t.mock.method(input.processor, 'processAdaptive', async function* () {
      yield { type: 'batch', meshes: [] } as unknown as StreamingGeometryEvent;
    });
    const kernel = beginGeometryKernel(undefined, { kind: 'primary' }, () => {}, { hasSourceBytes: false });

    const events = await drain(openGeometryEvents(kernel, input));

    assert.equal(events.length, 1, 'the fallback pipeline still delivers its batch');
    assert.deepEqual(marks, []);
  });

  it('refused products never appear in any batch and are listed with code and origin', async () => {
    seedModel('m');
    const worker = new ScriptedHostWorker([
      start([10, 20, 30, 40]),
      published(10),
      refused(20, 'opening_strategy', { site: 'opening', entity: 77, cause: 'unsupported_profile' }),
      published(30, 5),
      refused(40, 'operation_unsupported'),
      complete,
    ]);
    const client = new RetainedClient(() => worker);
    chooseGeometryKernel('retained');
    const kernel = beginRetainedLoad(client, stepFile(), { kind: 'primary' }, () => {});
    assert.ok(kernel);
    const events = await drain(openGeometryEvents(kernel, request('m')));
    client.unload();

    const batched = events.flatMap((event) => event.type === 'batch' ? event.meshes.map((mesh) => mesh.expressId) : []);
    assert.deepEqual(batched, [10, 30], 'only published products reach the renderer');
    assert.equal(events.at(-1)?.type, 'complete');
    assert.equal(worker.requests.length, 1);
    assert.equal(worker.requests[0].options.detail, 'view');

    const summary = useViewerStore.getState().models.get('m')?.retainedGeometry;
    assert.ok(summary, 'the retained summary is on the model');
    assert.equal(summary.candidates, 4);
    assert.equal(summary.published, 2);
    assert.deepEqual(summary.refused.map(({ expressId, code }) => [expressId, code]), [[20, 'opening_strategy'], [40, 'operation_unsupported']]);
    assert.deepEqual(summary.refused[0].origin, { site: 'opening', entity: 77, cause: 'unsupported_profile' });
    assert.equal(summary.completeness, 'incomplete');
    assert.deepEqual(summary.obligationsUnmet, ['IfcAppearance', 'OpeningClosure']);
  });
});
