/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13035: the viewer re-evaluates a stale parametric IFCX occurrence on load.
 * Real loader, the committed `param-slice.ifcx` sample and its one-value layer,
 * the real `@ifc-lite/param-runtime` client and the real `@ifc-lite/wasm/ifcx-param`
 * payload. Node has no module Worker, so the evaluator worker's body runs in process
 * behind the same message protocol. Checked at `models.size` 1 (a composed stack) and 2
 * (a stale file added after another model, so its ids carry an offset).
 */

import '@/test/setup-dom.js';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { MeshData } from '@ifc-lite/geometry';
import { parseIfcx, type EvaluationRequest } from '@ifc-lite/ifcx';
import type { IfcxParamFile } from '@ifc-lite/wasm/ifcx-param';
import { resolveEntityRef, useViewerStore } from '@/store';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { useIfcFederation } from './useIfcFederation.js';
import { useIfcLoader } from './useIfcLoader.js';
import { configureIfcxParamEvaluator, withIfcxParamEvaluation } from './ingest/ifcxParamEvaluation.js';
import { toast } from '../components/ui/toast.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const SAMPLES = resolve(REPO_ROOT, 'apps/viewer/public/samples');
const BASE = readFileSync(resolve(SAMPLES, 'param-slice.ifcx'), 'utf8');
const LAYER = readFileSync(resolve(SAMPLES, 'param-slice-lever-length.ifcx'), 'utf8');
const WASM = resolve(REPO_ROOT, 'packages/wasm/pkg-ifcx-param/ifc-lite-ifcx-param_bg.wasm');
const BUILT = existsSync(WASM);

const LEVER = 'ifcxparam::value::org.example::hardware.lever-handle::leverLength';
const ifcx = (text: string, name: string) => new File([text], name, { type: 'application/json' });
/** The base sample with the lever length the layer sets, written into the file itself. */
const STALE = BASE.replace(`"${LEVER}":0.12`, `"${LEVER}":0.2`);

/** The evaluator worker's body in process: init loads the payload, evaluate maps the result. */
class InProcessWorker extends EventTarget {
  static evaluations = 0;
  static released = 0;
  private readonly files = new Map<number, IfcxParamFile>();
  constructor(private readonly options: { fail?: string } = {}) {
    super();
  }
  postMessage(message: { type: 'init' } | { type: 'release'; file: number } | {
    type: 'evaluate'; id: number; file: number; open?: { documents: string[]; meshes: string[] };
    input: { definitionDigest: string; path: string; nodesJson: string; profile: string[] };
  }) {
    if (message.type === 'release') {
      InProcessWorker.released++;
      this.files.get(message.file)?.free();
      return;
    }
    void this.answer(message).then(
      (data) => this.dispatchEvent(new MessageEvent('message', { data })),
      () => this.dispatchEvent(new Event('error')),
    );
  }
  private async answer(message: Exclude<Parameters<InProcessWorker['postMessage']>[0], { type: 'release' }>) {
    const wasm = await import('@ifc-lite/wasm/ifcx-param');
    if (message.type === 'init') {
      wasm.initSync({ module: readFileSync(WASM) });
      return { type: 'ready' };
    }
    InProcessWorker.evaluations++;
    if (this.options.fail) return { type: 'result', id: message.id, result: { status: 'failed', message: this.options.fail } };
    if (message.open) this.files.set(message.file, new wasm.IfcxParamFile(message.open.documents, message.open.meshes));
    const { definitionDigest, path, nodesJson, profile } = message.input;
    const result = this.files.get(message.file)!.evaluate(definitionDigest, path, nodesJson, profile);
    if (result.status !== 'ok') return { type: 'result', id: message.id, result: { status: 'failed', message: result.message } };
    const meshes = result.children.map(({ name, invisible, mesh }) => ({ name, invisible, ...mesh }));
    return { type: 'result', id: message.id, result: { status: 'ok', sourceHash: result.sourceHash, records: result.records, meshes } };
  }
  terminate() { /* nothing to stop in process */ }
}
configureIfcxParamEvaluator({ createWorker: () => new InProcessWorker() });

let federation: ReturnType<typeof useIfcFederation> | null = null;
let loader: ReturnType<typeof useIfcLoader> | null = null;
function Probe(): null {
  loader = useIfcLoader();
  federation = useIfcFederation(loader.loadFile);
  return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(async () => {
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  InProcessWorker.evaluations = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<Probe />));
});

afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  container = null;
});

/** The extent along each axis of the handle (the file's one IfcDiscreteAccessory) as `modelId` renders it. */
function handleExtent(modelId: string): number[] {
  const model = useViewerStore.getState().models.get(modelId)!;
  const meshes = model.geometryResult!.meshes.filter((mesh: MeshData) => {
    const ref = resolveEntityRef(mesh.expressId);
    assert.equal(ref?.modelId, modelId, 'every rendered id resolves to its own model');
    return model.ifcDataStore!.entities.getTypeName(ref!.expressId) === 'IfcDiscreteAccessory';
  });
  assert.ok(meshes.length > 0, 'the handle renders');
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const { positions } of meshes) {
    for (let i = 0; i < positions.length; i++) {
      min[i % 3] = Math.min(min[i % 3], positions[i]);
      max[i % 3] = Math.max(max[i % 3], positions[i]);
    }
  }
  return max.map((v, i) => v - min[i]);
}

describe('#13035 the viewer re-evaluates stale parametric IFCX', { skip: !BUILT && 'run `scripts/build-wasm.sh` to build packages/wasm/pkg-ifcx-param' }, () => {
  it('models.size 1: the sample loads its stored bake; its one-value layer re-evaluates the handle', async () => {
    const warn = mock.method(console, 'warn');
    const log = mock.method(console, 'info');
    const unverified = () => log.mock.calls.map((c) => String(c.arguments[0])).filter((m) => m.startsWith('[ifcx-param] unverified'));
    try {
      await act(async () => loader!.loadFile(ifcx(BASE, 'param-slice.ifcx')));
      let state = useViewerStore.getState();
      assert.equal(state.error, null);
      const [base] = [...state.models.values()];
      const stored = handleExtent(base.id);
      assert.equal(InProcessWorker.evaluations, 0, 'matching stamps need no evaluation');
      assert.match(unverified().join(), /unverified, 2 occurrences/, 'neither bake was evaluated here');

      await act(async () => federation!.addIfcxOverlays([ifcx(LAYER, 'param-slice-lever-length.ifcx')]));
      state = useViewerStore.getState();
      assert.equal(state.error, null);
      assert.equal(state.models.size, 1);
      const [composed] = [...state.models.values()];
      assert.equal(InProcessWorker.evaluations, 1, 'only the handle is stale');
      assert.match(unverified().at(-1)!, /unverified 15bbc808-/, 'the evaluated handle is current, the basin is not');
      const evaluated = handleExtent(composed.id);
      // leverLength 0.12 m -> 0.2 m: one axis grows by the difference, the others hold.
      const grown = evaluated.map((v, i) => v - stored[i]);
      assert.ok(grown.some((d) => Math.abs(d - 0.08) < 1e-6), `the lever grew by 0.08 m: ${grown.join(', ')}`);
      assert.equal(grown.filter((d) => Math.abs(d) > 1e-9).length, 1, `only the lever axis changed: ${grown.join(', ')}`);
      assert.equal(warn.mock.calls.filter((c) => String(c.arguments[0]).startsWith('[ifcx-param]')).length, 0, 'no problems');
    } finally {
      warn.mock.restore();
      log.mock.restore();
    }
  });

  it('models.size 2: a stale file added after another model re-evaluates under its id offset', async () => {
    const glbId = await federation!.addModel(new File([buildTriangleGlb(1)], 'site.glb', { type: 'model/gltf-binary' }));
    assert.ok(glbId);
    const paramId = await federation!.addModel(ifcx(STALE, 'param-slice-stale.ifcx'));
    assert.ok(paramId);
    const state = useViewerStore.getState();
    assert.equal(state.models.size, 2);
    assert.ok(state.models.get(paramId)!.idOffset > 0, 'the second model carries an offset');
    assert.equal(InProcessWorker.evaluations, 1);
    const evaluated = handleExtent(paramId);

    useViewerStore.getState().clearAllModels();
    await act(async () => loader!.loadFile(ifcx(BASE, 'param-slice.ifcx')));
    const [base] = [...useViewerStore.getState().models.values()];
    const grown = evaluated.map((v, i) => v - handleExtent(base.id)[i]);
    assert.ok(grown.some((d) => Math.abs(d - 0.08) < 1e-6), `the lever grew by 0.08 m: ${grown.join(', ')}`);
  });

  it('an evaluation that fails keeps the stored bake and reports the occurrence', async () => {
    await act(async () => loader!.loadFile(ifcx(BASE, 'param-slice.ifcx')));
    const [base] = [...useViewerStore.getState().models.values()];
    const stored = handleExtent(base.id);
    useViewerStore.getState().clearAllModels();

    configureIfcxParamEvaluator({ createWorker: () => new InProcessWorker({ fail: 'Bad input' }) });
    const warn = mock.method(console, 'warn');
    try {
      await act(async () => loader!.loadFile(ifcx(STALE, 'param-slice-stale.ifcx')));
      const [model] = [...useViewerStore.getState().models.values()];
      assert.deepEqual(handleExtent(model.id), stored, 'the stored handle renders');
      const reports = warn.mock.calls.map((c) => String(c.arguments[0])).filter((m) => m.startsWith('[ifcx-param]'));
      assert.deepEqual(reports, ['[ifcx-param] failed dc58ae99-8394-5794-8306-a2579fbe2abb: Bad input']);
    } finally {
      warn.mock.restore();
      configureIfcxParamEvaluator({ createWorker: () => new InProcessWorker() });
    }
  });
});

describe('#13035 viewer diagnostics for parametric IFCX', () => {
  it('warns when an unknown ports-prefixed stamp member prevents a stale handle from being evaluated', async () => {
    const info = mock.method(toast, 'info', (_message: string) => undefined);
    try {
      const invalid = STALE.replace('"ifcxparam::derived":{', '"ifcxparam::derived":{"portsExtra":true,');
      const buffer = new TextEncoder().encode(invalid).buffer;
      await withIfcxParamEvaluation(options => parseIfcx(buffer, options));
      assert.equal(info.mock.calls.length, 1);
      assert.match(String(info.mock.calls[0].arguments[0]), /\/portsExtra/);
    } finally {
      info.mock.restore();
    }
  });

  const request = {
    file: { documents: [], meshes: [] }, definitionDigest: 'sha256-d', nodesJson: '{}', profile: [],
    occurrence: { expressId: 1, node: { path: 'p', attributes: new Map(), children: new Map() }, scene: new Map() },
  } as unknown as EvaluationRequest;

  it('a replaced load neither evaluates nor reports; tried or broken evaluations toast; logs group by status', async () => {
    const warn = mock.method(console, 'warn');
    const info = mock.method(toast, 'info', () => undefined);
    const evaluations = InProcessWorker.evaluations;
    try {
      const replaced = await withIfcxParamEvaluation(async ({ evaluator, onParamDiagnostic }) => {
        const result = await evaluator.evaluate(request);
        onParamDiagnostic({ path: 'p', status: 'pending', message: 'late' });
        return result;
      }, { isCurrent: () => false });
      assert.equal(replaced.status, 'pending');
      assert.equal(InProcessWorker.evaluations, evaluations, 'no worker request for a replaced load');
      assert.equal(warn.mock.calls.length, 0, 'a replaced load stays quiet');

      await withIfcxParamEvaluation(async ({ onParamDiagnostic }) => {
        onParamDiagnostic({ path: 'p', status: 'unresolved', message: 'Pinned parametric definition is unavailable' });
      });
      assert.equal(warn.mock.calls.length, 1, 'unresolved is logged');
      assert.equal(info.mock.calls.length, 0, 'replaced and unresolved show no toast');

      for (const status of ['failed', 'pending', 'stale', 'invalid'] as const) {
        await withIfcxParamEvaluation(async ({ onParamDiagnostic }) => {
          onParamDiagnostic({ path: 'p', status, message: status });
          onParamDiagnostic({ path: 'q', status, message: status });
        });
      }
      assert.equal(info.mock.calls.length, 4, 'failed, pending, stale and invalid toast');
      assert.equal(warn.mock.calls.length, 5, 'one console line per status, not per occurrence');
      assert.match(String(warn.mock.calls.at(-1)?.arguments[0]), /invalid, 2 occurrences:\n {2}p: invalid\n {2}q: invalid/);

      // ifcx-param#34: a matching bake is normal, a check that could not finish is not.
      const log = mock.method(console, 'info', () => undefined);
      await withIfcxParamEvaluation(async ({ onParamDiagnostic }) => {
        onParamDiagnostic({ path: 'p', status: 'unverified', message: 'matches' });
        onParamDiagnostic({ path: 'q', status: 'unverified', message: 'matches' });
      });
      assert.deepEqual([log.mock.calls.length, warn.mock.calls.length, info.mock.calls.length], [1, 5, 4]);
      await withIfcxParamEvaluation(async ({ onParamDiagnostic }) => {
        onParamDiagnostic({ path: 'p', status: 'unverified', code: 'unverified', message: 'unchecked' });
      });
      assert.deepEqual([log.mock.calls.length, warn.mock.calls.length, info.mock.calls.length], [1, 6, 5]);
      await withIfcxParamEvaluation(async ({ onParamDiagnostic }) => {
        onParamDiagnostic({ path: 'p', status: 'unresolved', code: 'limitMesh', message: 'unchecked' });
      });
      assert.deepEqual([log.mock.calls.length, warn.mock.calls.length, info.mock.calls.length], [1, 7, 6]);
      await withIfcxParamEvaluation(async ({ onParamDiagnostic }) => {
        onParamDiagnostic({ path: 'p', status: 'invalid', code: 'portDigest', pointer: '/portsDigest', message: 'ports' });
        onParamDiagnostic({ path: 'q', status: 'invalid', code: 'portShape', pointer: '/ports/p/size', message: 'size' });
        onParamDiagnostic({ path: 'r', status: 'unverified', code: 'unverified', pointer: '/ports', message: 'mismatch' });
      });
      assert.deepEqual([log.mock.calls.length, warn.mock.calls.length, info.mock.calls.length], [1, 9, 6], 'ports are logged');
      log.mock.restore();

      // Replaced while the evaluator chunk was loading: no request reaches the worker.
      let checks = 0;
      const late = await withIfcxParamEvaluation(
        async ({ evaluator }) => evaluator.evaluate(request),
        { isCurrent: () => ++checks === 1 },
      );
      assert.deepEqual(late, { status: 'pending', message: 'Evaluation was cancelled' });
      assert.equal(InProcessWorker.evaluations, evaluations, 'no worker request after the import');
    } finally {
      warn.mock.restore();
      info.mock.restore();
    }
  });
});
