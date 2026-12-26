/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import { landXmlWarningText } from './landXmlWarningText.js';
import assert from 'node:assert/strict';
import { IfcAPI } from '@ifc-lite/wasm';
import { parseLandXmlViewerModelAsync, parseLandXmlViewerModelFromBlobAsync } from './landXmlViewerModel.js';
import { streamLandXmlSourceBlobWithApi } from './landXmlBlobCursor.js';
import { initLandXmlWasm } from './landXmlWasmInit.js';

it('refuses stale worker-less LandXML parsing before initializing WASM (#5041)', async () => {
  const originalWorker = globalThis.Worker;
  try {
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: undefined });
    await assert.rejects(
      parseLandXmlViewerModelAsync(new ArrayBuffer(8), () => false),
      /LandXML parsing cancelled/,
    );
  } finally {
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: originalWorker });
  }
});

it('terminates LandXML worker parsing within the cancellation polling bound (#5041)', async (t) => {
  // The bound is the 25 ms cancellation poll, judged on a mocked interval
  // clock: a wall-clock budget (< 250 ms) could be exceeded by a loaded
  // runner with correct code, and could not tell one poll from ten.
  t.mock.timers.enable({ apis: ['setInterval'] });
  const originalWorker = globalThis.Worker;
  let terminated = 0;
  class PendingWorker {
    onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    postMessage(): void {}
    terminate(): void { terminated++; }
  }
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    value: PendingWorker as unknown as typeof Worker,
  });
  let current = true;
  try {
    const pending = parseLandXmlViewerModelAsync(new ArrayBuffer(8), () => current);
    let outcome: unknown;
    pending.then(() => { outcome = 'resolved'; }, (error: unknown) => { outcome = error; });
    current = false;
    t.mock.timers.tick(25);
    await Promise.resolve();
    assert.ok(outcome instanceof Error, 'cancellation must not wait for synchronous WASM completion: one 25 ms poll rejects');
    assert.match(outcome.message, /LandXML parsing cancelled/);
    assert.equal(terminated, 1);
  } finally {
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: originalWorker });
  }
});

it('holds the second cursor pass until main has acknowledged preflight (#5050)', async () => {
  const originalWorker = globalThis.Worker;
  const workers: PreflightWorker[] = [];
  class PreflightWorker {
    onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    readonly posted: unknown[] = [];
    constructor() { workers.push(this); }
    postMessage(message: unknown): void {
      this.posted.push(message);
      if (this.posted.length === 1) queueMicrotask(() => this.onmessage?.({ data: {
        preflight: { componentCount: 1, frame: { originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false } },
      } } as MessageEvent<unknown>));
    }
    terminate(): void {}
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: PreflightWorker as unknown as typeof Worker });
  let approve: (() => void) | undefined;
  try {
    const pending = parseLandXmlViewerModelFromBlobAsync(
      new Blob(['<LandXML/>']),
      () => true,
      undefined,
      () => new Promise<void>((resolve) => { approve = resolve; }),
    );
    await Promise.resolve();
    await Promise.resolve();
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    assert.equal(workers[0]?.posted.length, 1, 'worker must not begin pass two before reservation approval');
    approve?.();
    await Promise.resolve();
    await Promise.resolve();
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    assert.deepEqual(workers[0]?.posted[1], { type: 'preflight-approved', federatedStreaming: false });
    workers[0]?.onmessage?.({ data: { ok: false, error: 'stop after handshake' } } as MessageEvent<unknown>);
    await assert.rejects(pending, /stop after handshake/);
  } finally {
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: originalWorker });
  }
});

it('rejects and terminates when a synchronous preflight callback fails (#5050)', async () => {
  const originalWorker = globalThis.Worker;
  let terminated = 0;
  class PreflightWorker {
    onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    postMessage(): void {
      queueMicrotask(() => this.onmessage?.({ data: {
        preflight: { componentCount: 1, frame: null },
      } } as MessageEvent<unknown>));
    }
    terminate(): void { terminated++; }
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: PreflightWorker as unknown as typeof Worker });
  try {
    await assert.rejects(
      parseLandXmlViewerModelFromBlobAsync(new Blob(['<LandXML/>']), () => true, undefined, () => {
        throw new Error('reservation failed');
      }),
      /reservation failed/,
    );
    assert.equal(terminated, 1, 'a rejected callback must release the worker rather than strand the load');
  } finally {
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: originalWorker });
  }
});

it('acknowledges each federated preflight and raw component before the next worker phase (#5050)', async () => {
  const originalWorker = globalThis.Worker;
  const workers: FederatedWorker[] = [];
  const component = {
    expressId: 1, positions: new Float32Array([0, 0, 0]), normals: new Float32Array([0, 1, 0]),
    indices: new Uint32Array([0, 0, 0]), color: [0.42, 0.62, 0.32, 1], origin: [0, 0, 0],
  };
  class FederatedWorker {
    onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    readonly posted: unknown[] = [];
    constructor() { workers.push(this); }
    postMessage(message: unknown): void {
      this.posted.push(message);
      const reply = (data: unknown) => queueMicrotask(() => this.onmessage?.({ data } as MessageEvent<unknown>));
      if (this.posted.length === 1) reply({
        preflight: { componentCount: 1, frame: null }, sourceCoordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 }, originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
          shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } }, hasLargeCoordinates: false,
        },
      });
      else if (this.posted.length === 2) reply({ preflightComponent: { mesh: component, frameGroup: 1 } });
      else if (this.posted.length === 3) reply({ preflightComplete: true });
      else if (this.posted.length === 4) reply({ federatedAdmissionComponent: { mesh: component, frameGroup: 1 } });
      else if (this.posted.length === 5) reply({ federatedAdmissionComplete: true });
      else if (this.posted.length === 6) reply({ component: {
        mesh: component, surfaceName: 'grade', surfaceSourceId: 'surface-1', pipeSourceId: null,
        renderedFaceSourceIds: ['surface-1:face:1'],
      } });
      else if (this.posted.length === 7) reply({ ok: false, error: 'stop after federated acknowledgements' });
    }
    terminate(): void {}
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FederatedWorker as unknown as typeof Worker });
  const phases: string[] = [];
  try {
    const pending = parseLandXmlViewerModelFromBlobAsync(
      new Blob(['<LandXML/>']),
      () => true,
      undefined,
      undefined,
      () => { phases.push('raw'); },
      () => { phases.push('preflight'); return true; },
      () => { phases.push('measure'); },
      () => { phases.push('freeze'); },
      () => { phases.push('admit'); },
      () => { phases.push('admit-freeze'); },
    );
    await assert.rejects(pending, /stop after federated acknowledgements/);
    assert.deepEqual(phases, ['preflight', 'measure', 'freeze', 'admit', 'admit-freeze', 'raw']);
    assert.deepEqual((workers[0]?.posted[0] as { streamFederatedPreflight?: boolean }).streamFederatedPreflight, true);
    assert.deepEqual(workers[0]?.posted.slice(1), [
      { type: 'preflight-approved', federatedStreaming: true }, { type: 'component-uploaded' },
      { type: 'preflight-approved' }, { type: 'component-uploaded' },
      { type: 'preflight-approved' }, { type: 'component-uploaded' },
    ]);
  } finally {
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: originalWorker });
  }
});

it('uses the primary frozen frame when a Worker-present federated factory declines a renderer plan (#5161)', async () => {
  const originalWorker = globalThis.Worker;
  const component = {
    expressId: 1,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.42, 0.62, 0.32, 1] as [number, number, number, number],
    origin: [0, 0, 0] as [number, number, number],
  };
  const terrain = {
    format: 'landxml', schema: 'LandXML-1.2', capabilities: { renderable_tin: false, preserved_only_surfaces: 0, unknown_extensions: 0 }, version: '1.2', units: null, surfaces: [],
    extensions: [], warnings: [], alignments: [], profiles: [], cross_sections: [], cross_section_surfaces: [], roadways: [], capability_diagnostics: [], preserved_only_extensions: [], pipe_networks: null,
  };
  class PrimaryWorker {
    onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    readonly posted: unknown[] = [];
    postMessage(message: unknown): void {
      this.posted.push(message);
      const reply = (data: unknown) => queueMicrotask(() => this.onmessage?.({ data } as MessageEvent<unknown>));
      if (this.posted.length === 1) reply({ preflight: {
        componentCount: 2, frame: { originShift: { x: 2_600_000, y: 0, z: 0 }, hasLargeCoordinates: true },
      }, sourceCoordinateInfo: {
        originShift: { x: 2_600_000, y: 0, z: 0 }, originalBounds: { min: { x: 2_600_000, y: 0, z: 0 }, max: { x: 2_600_001, y: 1, z: 0 } },
        shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } }, hasLargeCoordinates: true,
      } });
      else if (this.posted.length === 2) reply({ component: {
        mesh: component, surfaceName: 'grade', surfaceSourceId: 'surface-1', pipeSourceId: null, renderedFaceSourceIds: ['surface-1:face:1'],
      } });
      else if (this.posted.length === 3) reply({ skippedComponent: { expressId: 2 } });
      else if (this.posted.length === 4) reply({ sourceEvent: {
        kind: 'metadata', metadata_kind: 'header', stream: {}, terrain,
        plan: {
          schema: 'LandXML-1.2', version: '1.2', capability_diagnostics: [], area_unit: null, area_scale_to_square_meters: null,
          cogo_points: [], monuments: [], plan_features: [], parcels: [], warnings: [],
        },
        alignments: { alignments: [], warnings: [] }, pipe_networks: {
          schema: 'LandXML-1.2', version: '1.2', capability_diagnostics: [], root_units: null,
          collections: [], features: [], networks: [], refusals: [],
        },
      } });
      else if (this.posted.length === 5) reply({ sourceEvent: { kind: 'metadata', metadata_kind: 'end', has_pipe_networks: false } });
      else if (this.posted.length === 6) reply({ ok: true, streamed: {
        preflight: { componentCount: 2, frame: { originShift: { x: 2_600_000, y: 0, z: 0 }, hasLargeCoordinates: true } },
        droppedPrimaryComponents: 1,
      } });
    }
    terminate(): void {}
  }
  const workers: PrimaryWorker[] = [];
  class TrackingPrimaryWorker extends PrimaryWorker {
    constructor() { super(); workers.push(this); }
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: TrackingPrimaryWorker as unknown as typeof Worker });
  const uploaded: number[] = [];
  const skipped: number[] = [];
  try {
    const model = await parseLandXmlViewerModelFromBlobAsync(
      new Blob(['<LandXML/>']),
      () => true,
      undefined,
      undefined,
      (mesh) => { uploaded.push(mesh.expressId); },
      () => false,
      undefined,
      undefined,
      undefined,
      undefined,
      (slot) => { skipped.push(slot.expressId); },
    );
    assert.equal((workers[0]?.posted[0] as { streamFederatedPreflight?: boolean }).streamFederatedPreflight, true);
    assert.deepEqual(workers[0]?.posted[1], { type: 'preflight-approved', federatedStreaming: false });
    assert.deepEqual(uploaded, [1]);
    assert.deepEqual(skipped, [2]);
    assert.deepEqual(model.geometryResult.meshes.map((mesh) => mesh.expressId), [1]);
    assert.ok(model.warnings.map(landXmlWarningText).some((warning) => /Skipped 1 LandXML surface component/.test(warning)),
      'the credited worker terminal preserves frozen-frame drops through completion');
    assert.equal(model.geometryResult.coordinateInfo.originalBounds.max.x, 2_600_001,
      'the worker must not select raw federation mode and apply the frozen origin twice');
  } finally {
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: originalWorker });
  }
});

it('cancels a held terminal pipe publication after worker completion (#5161)', async () => {
  const originalWorker = globalThis.Worker;
  const source = `<?xml version="1.0"?><LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2"><Units><Metric linearUnit="meter" widthUnit="meter" heightUnit="meter"/></Units><PipeNetworks><PipeNetwork name="storm" pipeNetType="storm"><Structs><Struct name="A"><Center>0 0 0</Center><CircStruct diameter="1"/></Struct><Struct name="B"><Center>10 0 0</Center><CircStruct diameter="1"/></Struct></Structs><Pipes><Pipe name="good" refStart="A" refEnd="B"><CircPipe diameter="1"/></Pipe></Pipes></PipeNetwork></PipeNetworks></LandXML>`;
  await initLandXmlWasm();
  const api = new IfcAPI();
  const events: unknown[] = [];
  try {
    await streamLandXmlSourceBlobWithApi(api, new Blob([source]), { onEvent: (event) => { events.push(event); } });
  } finally {
    api.free();
  }
  let terminated = 0;
  class TerminalPipeWorker {
    onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    private sent = 0;
    postMessage(message: unknown): void {
      const reply = (data: unknown) => queueMicrotask(() => this.onmessage?.({ data } as MessageEvent<unknown>));
      if (this.sent === 0) {
        this.sent++;
        reply({ preflight: { componentCount: 1, frame: null } });
        return;
      }
      const type = (message as { type?: unknown }).type;
      if (type === 'preflight-approved' || type === 'source-event-processed') {
        const sourceEvent = events.shift();
        if (sourceEvent !== undefined) {
          reply({ sourceEvent });
        } else {
          reply({ ok: true, streamed: { preflight: { componentCount: 1, frame: null }, droppedPrimaryComponents: 0 } });
        }
      }
    }
    terminate(): void { terminated++; }
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: TerminalPipeWorker as unknown as typeof Worker });
  let current = true;
  let enteredPublication: (() => void) | undefined;
  const publishing = new Promise<void>((resolve) => { enteredPublication = resolve; });
  let releasePublication: (() => void) | undefined;
  try {
    const pending = parseLandXmlViewerModelFromBlobAsync(
      new Blob([source]),
      () => current,
      undefined,
      undefined,
      () => {
        enteredPublication?.();
        return new Promise<void>((resolve) => { releasePublication = resolve; });
      },
    );
    await publishing;
    current = false;
    await assert.rejects(pending, /LandXML parsing cancelled/);
    assert.equal(terminated, 1, 'the terminal worker is released while cancellation keeps polling pipe publication');
  } finally {
    releasePublication?.();
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: originalWorker });
  }
});
