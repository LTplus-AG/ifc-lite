/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifcx-param#94: products of a catalog in the viewer. The real loader reads `catalog-products.ifcx`, the
 * example file of ifcx-param: three basins whose types name a row of a catalog package, and an elbow whose
 * definition looks its sizes up in a data package. The real evaluator runs in process.
 */

import '@/test/setup-dom.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { canonicalStringify, type IfcxFile } from '@ifc-lite/ifcx';
import { resolveEntityRef, useViewerStore } from '@/store';
import { InProcessWorker, PARAM_PAYLOAD_MISSING } from '@/test/ifcx-param-worker.js';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { toast } from '../components/ui/toast.js';
import { useIfcFederation } from './useIfcFederation.js';
import { useIfcLoader } from './useIfcLoader.js';
import { configureIfcxParamEvaluator } from './ingest/ifcxParamEvaluation.js';

const FILE = readFileSync(new URL('../../../../tests/vectors/ifcx-param/catalog-products.ifcx', import.meta.url), 'utf8');
const B600 = 'f0a59a2d-77de-54d5-8145-ee357aaf21d8';
const B500 = 'c35e2902-bee5-5cdb-869d-b2556d3699f0';
const BASIN_500 = '2a59e2e1-d450-51d9-900d-6e0577513701';
const WIDTH = 'ifcxparam::value::org.example::sanitary.wall-basin::width';

type Attributes = Record<string, unknown>;
/** The example file after `edit` on the attributes of its nodes. */
function edited(edit: (attributes: (path: string) => Attributes, all: Attributes[], file: IfcxFile) => void): File {
  const file = JSON.parse(FILE) as IfcxFile;
  const of = (path: string) => file.data.find((node) => node.path === path)!.attributes as Attributes;
  edit(of, file.data.flatMap((node) => (node.attributes ? [node.attributes as Attributes] : [])), file);
  return new File([JSON.stringify(file)], 'catalog-products.ifcx', { type: 'application/json' });
}

/** The example's width is type-scoped. Give only the 500 mm basin an instance-scoped
 * definition, so the evaluator checks its own width against the rows of a valid type. */
function unmatchedOccurrence(of: (path: string) => Attributes, file: IfcxFile) {
  const pin = of(B500)['ifcxparam::ref'] as { digest: string };
  const key = 'definition:' + pin.digest.slice('sha256-'.length);
  const project = file.data.find(node => node.children?.[key])!;
  const children = project.children!;
  const original = of(children[key]!)['ifcxparam::definition'] as string;
  const definition = JSON.parse(original) as { inputs: { width: { scope?: string } } };
  definition.inputs.width.scope = 'instance';
  const json = canonicalStringify(definition);
  const digest = createHash('sha256').update(json).digest('hex');
  const path = 'basin-instance-width';
  file.data.push({ path, attributes: { 'ifcxparam::definition': json } });
  children['definition:' + digest] = path;
  pin.digest = 'sha256-' + digest;
  const occurrence = of(BASIN_500);
  const record = occurrence['ifcxparam::derived'] as { dependencies: { definition: string } };
  record.dependencies.definition = pin.digest;
  occurrence[WIDTH] = 0.51; // On the 10 mm step and in range, but no catalog row has this width.
}

/** `to` states what `from` states and nothing else. */
function replace(to: Attributes, from: Attributes): void {
  for (const key of Object.keys(to)) delete to[key];
  Object.assign(to, from);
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
  InProcessWorker.released = 0;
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

/** Opens `file` alone and gives the size of each product it renders, and what the viewer reports. */
async function open(file: File) {
  const warn = mock.method(console, 'warn', () => undefined);
  const info = mock.method(toast, 'info', () => undefined);
  try {
    useViewerStore.getState().clearAllModels();
    await act(async () => loader!.loadFile(file));
    assert.equal(useViewerStore.getState().error, null);
    const [model] = [...useViewerStore.getState().models.values()];
    const reports = warn.mock.calls.map((call) => String(call.arguments[0])).filter((text) => text.startsWith('[ifcx-param]'));
    return { sizes: sizes(model.id), reports, toasts: info.mock.calls.length };
  } finally {
    warn.mock.restore();
    info.mock.restore();
  }
}

/** The extent along each axis of every product `modelId` renders, by type name, in the order of their ids. */
function sizes(modelId: string): Record<string, number[][]> {
  const model = useViewerStore.getState().models.get(modelId)!;
  const boxes = new Map<number, { min: number[]; max: number[] }>();
  for (const { expressId, positions } of model.geometryResult!.meshes) {
    const box = boxes.get(expressId) ?? { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    boxes.set(expressId, box);
    for (let i = 0; i < positions.length; i++) {
      box.min[i % 3] = Math.min(box.min[i % 3], positions[i]);
      box.max[i % 3] = Math.max(box.max[i % 3], positions[i]);
    }
  }
  const byType: Record<string, number[][]> = {};
  for (const [id, { min, max }] of [...boxes].sort(([a], [b]) => a - b)) {
    const ref = resolveEntityRef(id);
    assert.equal(ref?.modelId, modelId, 'every rendered id resolves to its own model');
    (byType[model.ifcDataStore!.entities.getTypeName(ref!.expressId)] ??= []).push(max.map((v, i) => v - min[i]));
  }
  return byType;
}

const same = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-5);
const has = (size: number[], length: number) => size.some((v) => Math.abs(v - length) < 1e-5);

describe('ifcx-param#94 catalog products in the viewer', { skip: PARAM_PAYLOAD_MISSING }, () => {
  it('they render from their stored bakes, which match their stamps', async () => {
    const { sizes: stored, reports, toasts } = await open(edited(() => {}));
    assert.deepEqual([stored.IfcSanitaryTerminal.length, stored.IfcPipeFitting.length], [3, 1]);
    assert.deepEqual(stored.IfcSanitaryTerminal.map((size) => has(size, 0.6)).sort(), [false, true, true], 'two of 600 mm');
    assert.deepEqual(stored.IfcSanitaryTerminal.map((size) => has(size, 0.5)).sort(), [false, false, true], 'one of 500 mm');
    assert.deepEqual([InProcessWorker.evaluations, reports, toasts], [0, [], 0]);
  });

  it('each one evaluates to the source hash of its record', async () => {
    const stored = await open(edited(() => {}));
    // Another input hash makes a bake stale. The evaluation then has to give the stored source hash.
    const { sizes: now, reports } = await open(edited((_, all) => {
      for (const attributes of all) {
        const derived = attributes['ifcxparam::derived'] as { inputsHash: string } | undefined;
        if (derived) derived.inputsHash = `sha256-${'0'.repeat(64)}`;
      }
    }));
    assert.deepEqual([InProcessWorker.evaluations, InProcessWorker.released], [4, 1]);
    assert.deepEqual(now, stored.sizes, 'an equal source hash keeps the stored geometry');
    // The mesh of the example's basins is older than the mesh rules of 0.5.0. The elbow is current.
    assert.equal(reports.length, 1, reports.join('\n'));
    assert.match(reports[0], /unverified, 3 occurrences:/);
    assert.equal(reports[0].match(/Evaluated geometry differs from the stored bake/g)?.length, 3);
  });

  it('keeps the last geometry when an occurrence value matches no catalog row', async () => {
    const stored = await open(edited(() => {}));
    const { sizes: now, reports, toasts } = await open(edited((of, _, file) => unmatchedOccurrence(of, file)));
    assert.equal(InProcessWorker.evaluations, 1);
    assert.deepEqual(now, stored.sizes);
    assert.equal(toasts, 1);
    assert.equal(reports.length, 1, reports.join('\n'));
    assert.ok(reports[0].startsWith(`[ifcx-param] failed ${BASIN_500}:`), reports[0]);
    assert.match(reports[0], /rowNoMatch/);
    assert.ok(reports[0].includes(WIDTH), reports[0]);
  });

  it('models.size 2: a type that takes another row of the package gives its basins the new size', async () => {
    const warn = mock.method(console, 'warn', () => undefined);
    try {
      assert.ok(await federation!.addModel(new File([buildTriangleGlb(1)], 'site.glb', { type: 'model/gltf-binary' })));
      const id = await federation!.addModel(edited((of) => { replace(of(B600), of(B500)); }));
      assert.ok(id);
      const { IfcSanitaryTerminal: basins, IfcPipeFitting: elbows } = sizes(id);
      assert.deepEqual([basins.length, elbows.length, InProcessWorker.evaluations], [3, 1, 2]);
      assert.ok(basins.every((size) => has(size, 0.5) && same(size, basins[0])), JSON.stringify(basins));
      const reports = warn.mock.calls.map((call) => String(call.arguments[0])).filter((text) => text.startsWith('[ifcx-param]'));
      assert.deepEqual(reports, []);
    } finally {
      warn.mock.restore();
    }
  });
});
