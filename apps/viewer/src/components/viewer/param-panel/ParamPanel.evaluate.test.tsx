/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The panel on a loaded model with both real evaluators: the npm `ifcx-param` for the checks and the
 * `@ifc-lite/wasm/ifcx-param` payload for the geometry, each in process, as Node has no module worker.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, before, it } from 'node:test';
import * as evaluator from 'ifcx-param';
import type { MeshData } from '@ifc-lite/geometry';
import type { IfcxDataStore } from '@/hooks/ingest/federatedIfcxComposition';
import { configureIfcxParamEvaluator, ifcxParamEvaluator } from '@/hooks/ingest/ifcxParamEvaluation';
import { parseIfcxViewerModel } from '@/hooks/ingest/viewerModelIngest';
import { useMeshPreviews } from '@/lib/mesh-preview';
import { createOccurrencePreview } from '@/lib/param-panel/occurrence-preview';
import { openValuesChecker, type OpenDefinition, type StatedValues } from '@/lib/param-panel/values-check';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import { InProcessWorker, PARAM_PAYLOAD_MISSING } from '@/test/ifcx-param-worker.js';
import { cleanup, click, press, render, type, waitFor } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { ParamPanel } from './ParamPanel';

const SAMPLE = new URL('../../../../public/samples/param-slice.ifcx', import.meta.url);
const OFFSET = 1_000_000;
const original = useViewerStore.getState();
before(() => evaluator.initSync(readFileSync(createRequire(import.meta.url).resolve('ifcx-param/wasm'))));
afterEach(() => { cleanup(); useViewerStore.setState(original); });

const services = (modelId: string, expressId: number) => ({
  evaluator: ifcxParamEvaluator, preview: createOccurrencePreview(modelId, expressId), dispose() {},
  checker: {
    check: async (open: OpenDefinition, values: StatedValues) => {
      const checker = openValuesChecker(evaluator, open);
      try { return checker.check(values); } finally { checker.free(); }
    },
  },
});

/** The longest side of the box around the meshes, in mm. */
function longest(meshes: readonly MeshData[]): number {
  const sides = [0, 1, 2].map((axis) => {
    const along = meshes.flatMap(({ positions }) => [...positions].filter((_, index) => index % 3 === axis));
    return Math.max(...along) - Math.min(...along);
  });
  return Math.round(Math.max(...sides) * 1000);
}

it('ifcx-param#95 a changed length is evaluated and previewed in a second model, and taken back', { skip: PARAM_PAYLOAD_MISSING }, async () => {
  configureIfcxParamEvaluator({ createWorker: () => new InProcessWorker() });
  const bytes = readFileSync(SAMPLE);
  const payload = await parseIfcxViewerModel(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const scene = (payload.dataStore as IfcxDataStore).parametric!;
  const expressId = [...scene.expressIds].find((id) => scene.occurrence(id)!.pin.definition.includes('lever-handle'))!;
  for (const mesh of payload.geometryResult.meshes) mesh.expressId += OFFSET;
  const model = { ...fixtureModel('param', { idOffset: OFFSET }), maxExpressId: 1000, ifcDataStore: payload.dataStore, geometryResult: payload.geometryResult } as FederatedModel;
  useViewerStore.setState(fixtureModels(fixtureModel('other'), model));
  const own = payload.geometryResult.meshes.filter((mesh) => mesh.expressId === OFFSET + expressId);
  const before = longest(own);

  const ui = render(<ParamPanel modelId="param" expressId={expressId} scene={scene} services={services} />);
  if (ui.querySelector('button')!.getAttribute('aria-expanded') !== 'true') click(ui.querySelector('button')!);
  const until = (is: string) => waitFor(() => ui.querySelector('output')?.dataset.paramStatus === is, `status ${is}: ${ui.textContent}`);
  const enter = (id: string, text: string) => {
    const field = ui.querySelector<HTMLInputElement>(`[data-param-input="${id}"] input`)!;
    type(field, text);
    press(field, 'Enter');
  };
  await until('file');
  enter('leverLength', '200');
  await until('shown');
  const preview = useMeshPreviews.getState().previews.get(OFFSET + expressId)!;
  assert.equal(longest(preview.meshes), before + 80);
  assert.equal(longest(own), before, 'the geometry of the file is not touched');

  enter('projection', '20');
  await until('invalid');
  assert.match(ui.querySelector('[data-param-input="projection"]')!.textContent!, /Outside the allowed range/);
  assert.equal(useMeshPreviews.getState().previews.get(OFFSET + expressId), preview, 'the last valid geometry stays');
  enter('projection', '65');
  enter('leverLength', '120');
  await until('file');
  assert.equal(useMeshPreviews.getState().previews.size, 0);
});
