/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #16117: exercise the real edit, STEP writer, confirmation host and download boundary. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { afterEach, it, mock } from 'node:test';
import { act } from 'react';
import { PropertyValueType } from '@ifc-lite/data';
import { exportMeshesToUsdz, exportRadianceFromMeshes, parseRadianceBundle, readUsdzArchive } from '@ifc-lite/export';
import { GeometryProcessor, exportRhinoScene, type MeshData } from '@ifc-lite/geometry';
import { readRhino3dm, writeRhino3dm } from '@ifc-lite/rhino3dm';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { cancelActivity, useActivityJournal } from '@/lib/activity/activity-journal';
import { radianceEngine } from '@/lib/export/native-energy';
import { usdzEngine } from '@/lib/export/native-scenes';
import { __setRhinoExportWorkerFactoryForTest } from '@/lib/export/rhino-export-client';
import { runRhinoExportJob } from '@/lib/export/rhino-export-job';
import { shownWarning } from '@/lib/export/shown-warning';
import { StepExporter, exportWarnings } from '@/lib/export/step-export-runtime';
import { useViewerStore } from '@/store';
import { fileBytes, parseStep, seed } from '@/test/agent-tools-fixture';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { advance, cleanup, click, press, render, waitFor } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { EXPORT_COMMANDS } from './toolbar/export-commands';

const initial = useViewerStore.getState();
const question = () => document.querySelector('[role="alertdialog"]');
const jobs = () => useActivityJournal.getState().jobs;
const shell = () => document.querySelector('[data-export-dialog-shell]')?.textContent ?? '';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const formats = ['usda', 'usdz', '3dm', 'hbjson', 'dfjson', 'radiance'] as const;
type Format = typeof formats[number];
interface Case {
  size?: boolean;
  unit?: boolean;
  textured?: boolean;
  properties?: 'attributes' | 'none';
  real?: boolean;
  explicit?: boolean;
}

afterEach(() => {
  cleanup();
  clearDownloads();
  mock.restoreAll();
  __setRhinoExportWorkerFactoryForTest(null);
  useActivityJournal.setState({ jobs: [] });
  useViewerStore.setState(initial, true);
});

const wasm = (name: string) => new URL('../../../../../packages/wasm/' + name, import.meta.url);
const main = wasm('pkg/ifc-lite_bg.wasm');
const extras = wasm('pkg-extras/ifc-lite-extras_bg.wasm');
const rhino = wasm('pkg-rhino/ifc-lite-rhino_bg.wasm');
const skip = [main, extras, rhino].every(path => existsSync(path)) ? false : 'Run pnpm build:wasm for native format checks';

async function engines(real: boolean) {
  if (real) {
    // happy-dom has a window but cannot fetch file: URLs.
    const { default: init, initExtras } = await import('@ifc-lite/wasm');
    await init({ module_or_path: new Uint8Array(await fileBytes(main)) });
    await initExtras({ module_or_path: new Uint8Array(await fileBytes(extras)) });
    await (await import('@ifc-lite/wasm/rhino')).default({ module_or_path: new Uint8Array(await fileBytes(rhino)) });
  } else {
    // Keep the consent witnesses runnable in the WASM-free revert job.
    const wall: MeshData = { expressId: 262, ifcType: 'IfcWall', positions: new Float32Array([0,0,0, 1,0,0, 0,1,0]),
      normals: new Float32Array([0,0,1, 0,0,1, 0,0,1]), indices: new Uint32Array([0,1,2]), color: [1,1,1,1] };
    mock.method(GeometryProcessor.prototype, 'init', async () => {});
    mock.method(GeometryProcessor.prototype, 'ensureExtras', async () => {});
    mock.method(GeometryProcessor.prototype, 'exportUsd', () => encoder.encode('#usda 1.0'));
    mock.method(GeometryProcessor.prototype, 'exportHbjsonWithStats', () => ({
      content: encoder.encode('{"rooms":[{}]}'),
      stats: { rooms: 1, spaces: 2, skipped: 1, apertures: 0, doors: 0, shades: 0, constructions: 0, interiorAdjacencies: 0 },
    }));
    mock.method(GeometryProcessor.prototype, 'exportDfjson', () => '{"buildings":[{"unique_stories":[{"room_2ds":[{}]}]}]}');
    mock.method(usdzEngine, 'exportFromIfc', async () => exportMeshesToUsdz([wall]));
    mock.method(radianceEngine, 'exportFromIfc', async () => exportRadianceFromMeshes([wall]));
  }
  __setRhinoExportWorkerFactoryForTest(() => ({
    onmessage: null, onerror: null, onmessageerror: null, terminate() {},
    postMessage(request) {
      if (real) {
        void runRhinoExportJob(request, data => this.onmessage?.(new MessageEvent('message', { data })),
          { buildScene: exportRhinoScene, writeScene: writeRhino3dm });
      } else {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'complete', id: request.id,
          bytes: new Uint8Array([1]), warnings: ['A layer was omitted'] } }));
      }
    },
  }));
}

function button(label: string, root: ParentNode = document) {
  const node = [...root.querySelectorAll('button')].find(b => b.textContent?.trim() === label);
  assert.ok(node, label);
  return node;
}

const submitButtonLabel = (format: Format) =>
  format === 'hbjson' ? 'Export HBJSON' : format === 'dfjson' ? 'Export DFJSON' : format === 'radiance' ? 'Export Radiance' : 'Export';

async function open(format: Format, options: Case) {
  const { size, unit, properties, textured, real = false } = options;
  await engines(real);
  const sample = await fileBytes(new URL('../../../public/samples/building-architecture.ifc', import.meta.url));
  // Keep the sample's building, walls and extruded rooms. The surviving project reads
  // their numbers as millimetres after the project that owns them is deleted.
  let text = decoder.decode(sample);
  if (size) text = text.replace('.LENGTHUNIT.,.MILLI.', '.LENGTHUNIT.,$').replace('DATA;', `DATA;
#90001=IFCPROJECT('0ProjectB0000000000000',$,'B',$,$,$,$,(#90004),#90002);
#90002=IFCUNITASSIGNMENT((#90003));
#90003=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#90004=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#7,$);`);
  if (textured) text = text.replace('DATA;', "DATA;\n#90005=IFCIMAGETEXTURE(.T.,.T.,$,$,$,'unused.png');");
  const store = await parseStep(encoder.encode(text));
  const id = 'building';
  const model = { ...fixtureModel(id), name: 'building.ifc', sourceFile: new File([text], 'building.ifc'),
    ifcDataStore: store, schemaVersion: 'IFC4' as const, maxExpressId: 100_000 };
  seed([model]);
  const state = useViewerStore.getState();
  assert.ok(state.setProperty(id, 262, 'Pset_New', 'Checked', 'Reviewed', PropertyValueType.Label));
  const view = state.getMutationView(id)!;
  if (unit) view.setProperty(262, 'Pset_New', 'Width', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
  if (size) assert.ok(state.removeEntity(id, 13));
  const expected = new StepExporter(store, state.getMutationView(id)!).export({ schema: 'IFC4' });
  const lines = exportWarnings(expected.stats);
  const carries = format === 'usda' || (format === 'usdz' && !textured) || (format === '3dm' && !properties);
  const key = (line: typeof lines[number]) => typeof line === 'string' ? '' : line.message?.labelKey ?? '';
  assert.equal(lines.some(line => key(line) === 'exportWarning.deletedProjectElements'), !!size, expected.stats.warnings.join('\n'));
  assert.equal(lines.some(line => key(line) === 'exportWarning.unwrittenUnit'), !!unit);
  const asked = lines.filter(line => /^exportWarning\.deletedProject/.test(key(line)) || (carries && key(line) === 'exportWarning.unwrittenUnit'));
  const blobs: Blob[] = [];
  mock.method(URL, 'createObjectURL', (blob: Blob) => { blobs.push(blob); return 'blob:test'; });
  const commandId = format === '3dm' ? '3dm' : format.startsWith('usd') ? 'usd' : 'energy';
  const command = EXPORT_COMMANDS.find(entry => entry.id === commandId);
  assert.ok(command?.kind === 'dialog');
  const { Dialog } = command;
  const root = render(<><Dialog surface="ribbon" trigger={<button type="button">Open</button>} /><ConfirmDialogHost /></>);
  click(root.querySelector('button')!);
  await waitFor(() => !!document.querySelector('[data-export-dialog-shell]'), 'open export command');
  if (properties) {
    press(document.querySelector('[aria-label="Properties"]')!, 'ArrowDown');
    await advance(10);
    const label = properties === 'attributes' ? 'Attributes only' : 'None';
    click([...document.querySelectorAll('[role="option"]')].find(node => node.textContent === label)!);
    await advance(10);
    click(document.querySelector('[aria-label="Only visible elements"]')!);
  }
  if (format === 'usdz' || format === 'dfjson' || format === 'radiance' || options.explicit) {
    if (options.explicit) {
      click(document.querySelector('input[value="dfjson"]')!);
      await advance(5);
    }
    click(document.querySelector(`input[value="${format}"]`)!);
    await advance(5);
  }
  const submitLabel = submitButtonLabel(format);
  async function start() {
    click(button(submitLabel));
    await waitFor(() => !!question() || downloadedNames().length > 0 || jobs().some(job => job.outcome === 'failed'), 'no export outcome');
    assert.equal(!!question(), !!asked.length, shell());
    if (asked.length) {
      assert.deepEqual(downloadedNames(), []);
      assert.equal(blobs.length, 0);
      assert.equal(document.activeElement?.textContent, 'Cancel');
      assert.ok(question()!.textContent?.startsWith(size ? 'Export with wrong sizes or positions?' : 'Export with wrong values?'));
      assert.deepEqual([...question()!.querySelectorAll('li')].map(li => li.textContent), asked.map(line => shownWarning(line)));
    }
  }
  async function save() {
    await start();
    if (asked.length) click(button('Export anyway', question()!));
    await waitFor(() => jobs().some(job => job.outcome !== 'running'), 'no result');
    assert.deepEqual(downloadedNames(), [`building.${format === 'radiance' ? 'radiance.zip' : format}`], shell());
    assert.equal(blobs.length, 1);
    assert.equal(jobs()[0].outcome, 'completed');
    assert.doesNotMatch(shell(), /was deleted|furlong/);
    if (size) assert.match(shell(), /Relationship #21/);
    return blobs[0];
  }
  return { start, save };
}

for (const format of formats) {
  it(`#16117 ${format}: cancel, retry and save after deletion with a unit edit`, async () => {
    const { start, save } = await open(format, { size: true, unit: true });
    await start();
    click(button('Cancel', question()!));
    await waitFor(() => !question() && !jobs().length && [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === submitButtonLabel(format) && !b.disabled), 'cancel did not discard activity');
    assert.deepEqual(downloadedNames(), []);
    await save();
    if (format === '3dm') assert.match(shell(), /A layer was omitted/);
    if (format === 'hbjson') assert.match(shell(), /skipped/i);
  });

  it(`#16117 ${format}: a property unit alone only matters to property writers`, async () => {
    await (await open(format, { unit: true })).save();
  });
}

for (const properties of ['attributes', 'none'] as const) {
  it(`#16117 visible Rhino with ${properties} excludes property units`, async () => {
    await (await open('3dm', { properties, unit: true, size: properties === 'attributes' })).save();
  });
}

it('#16117 replacing a model during confirmation discards its file', async () => {
  const { start } = await open('usda', { unit: true });
  await start();
  act(() => useViewerStore.setState(({ models }) => ({
    models: new Map(models).set('building', { ...models.get('building')!, sourceFile: new File([], 'replacement.ifc') }),
  })));
  click(button('Export anyway', question()!));
  await waitFor(() => !jobs().length, 'discard stale export');
  assert.deepEqual(downloadedNames(), []);
});

it('#16117 a mesh stage with zero images ignores property units', async () => {
  await (await open('usdz', { textured: true, unit: true })).save();
});

it('#16117 Escape and a Rhino activity cancellation during confirmation write nothing', async () => {
  const { start } = await open('3dm', { size: true });
  await start();
  press(question()!, 'Escape');
  await waitFor(() => !question() && !jobs().length, 'Escape');
  await start();
  assert.equal(document.querySelector('[data-rhino-export-progress]'), null);
  act(() => cancelActivity(jobs()[0].id));
  click(button('Export anyway', question()!));
  await waitFor(() => !jobs().length, 'abort');
  assert.deepEqual(downloadedNames(), []);
});

for (const format of formats) {
  it(`#16117 real ${format} asks before saving the edited building in another length unit`, { skip }, async () => {
    await (await open(format, { real: true, unit: true, size: true })).save();
  });

  it(`#16117 real ${format} saves an ordinary edited building without asking`, { skip }, async () => {
    const blob = await (await open(format, { real: true })).save();
    const data = new Uint8Array(await blob.arrayBuffer());
    if (format === 'hbjson') assert.equal(JSON.parse(decoder.decode(data)).rooms.length, 2);
    if (format === 'dfjson') assert.equal(JSON.parse(decoder.decode(data)).buildings[0].unique_stories[0].room_2ds.length, 2);
    if (format === 'radiance') assert.ok(parseRadianceBundle(data).opaquePolygons.length > 0);
    if (format === '3dm') {
      const { entities } = await readRhino3dm(data);
      assert.ok(entities.some(entity => entity.userStrings.some(([, value]) => value === 'Reviewed')));
    }
    if (format.startsWith('usd')) {
      const stage = decoder.decode(format === 'usdz' ? readUsdzArchive(data).entries[0].data : data);
      assert.match(stage, /^#usda/);
      assert.match(stage, /ifc:pset:.*Reviewed/);
    }
  });
}

it('#16117 explicit Honeybee selection saves real rooms', { skip }, async () => {
  const blob = await (await open('hbjson', { real: true, explicit: true })).save();
  assert.equal(JSON.parse(await blob.text()).rooms.length, 2);
});

it('#16117 a textured USDZ with no embedded images omits properties and keeps its diagnostic', { skip }, async () => {
  const blob = await (await open('usdz', { real: true, textured: true, unit: true })).save();
  const entries = readUsdzArchive(new Uint8Array(await blob.arrayBuffer())).entries;
  assert.equal(entries.length, 1);
  assert.doesNotMatch(decoder.decode(entries[0].data), /ifc:pset:/);
  assert.match(shell(), /Textures were embedded on 0/);
});
