/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import de from '@/i18n/locales/de';
import { registerLocale, setLocale } from '@/i18n/registry';
import { toast } from '@/components/ui/toast';
import type { TerrainImageryDrape } from '@/lib/terrain-imagery/drape-state';
import { parseWorldFile } from '@/lib/terrain-imagery/georaster';
import { ORTHO, orthoTerrainDocument, orthoWorldFile } from '@/lib/terrain-imagery/synthetic-orthophoto.fixture';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { setGlobalRendererRef } from '../useBCF';
import { parseLandXmlGeometry } from './landXmlIngest';
import { drapeRasterOnTerrains, reportDrapeOutcomes } from './terrainImageryDrape';

const original = { success: toast.success, error: toast.error };
let messages: string[];
beforeEach(() => {
  messages = [];
  toast.success = (message: string) => { messages.push(message); };
  toast.error = (message: string) => { messages.push(message); };
});
afterEach(() => { setLocale('en'); Object.assign(toast, original); });

const outcomes: Parameters<typeof reportDrapeOutcomes>[0] = [
  { modelId: 'a', modelName: 'Hang', result: { ok: true, value: { sourceName: 'ortho.tif', coveredVertices: 1, totalVertices: 8 } as TerrainImageryDrape } },
  { modelId: 'b', modelName: 'Tal', result: { ok: false, message: 'Not draped on Tal: X' } },
];

test('the result of draping an own image is told in the chosen language', () => {
  registerLocale('de', de);
  setLocale('de');
  reportDrapeOutcomes(outcomes);
  assert.ok(messages[0] === 'ortho.tif liegt auf Hang: 12,5 % der Geländepunkte sind abgedeckt.', `the draped terrain: ${messages[0]}`);
  assert.ok(messages[1] === 'Not draped on Tal: X', `the finished sentence is shown as it is: ${messages[1]}`);
});

test('the English wording of the result is unchanged', () => {
  reportDrapeOutcomes(outcomes);
  assert.ok(messages[0] === 'ortho.tif draped on Hang: 12.5 % of its vertices covered.', messages[0]);
});

test('an image without a terrain says so in the chosen language', async () => {
  registerLocale('de', de);
  setLocale('de');
  const raster = { name: 'ortho.tif', source: 'file' } as Parameters<typeof drapeRasterOnTerrains>[0];
  const reason = await drapeRasterOnTerrains(raster).then(() => 'draped', (error: Error) => error.message);
  assert.ok(reason === 'ortho.tif ist ein Bild und kein Modell: zuerst ein LandXML-Gelände laden, dann das Bild auflegen.', reason);
});

test('#14786 a language switch during the decode never mixes two languages in one message', async (t) => {
  registerLocale('de', de);
  const { semanticDocument, geometryResult } = parseLandXmlGeometry(orthoTerrainDocument());
  const terrain = (id: string, landXmlDocument: typeof semanticDocument) => ({ ...fixtureModel(id), sourceSchema: 'LandXML-1.2' as never, landXmlDocument, geometryResult });
  useViewerStore.setState(fixtureModels(terrain('Hang', semanticDocument), terrain('Tal', { ...semanticDocument, coordinateSystem: undefined })));
  setGlobalRendererRef({ current: {
    isReady: () => true, getScene: () => ({ removeMeshesForEntities() {} }), addMeshes: () => ({ ok: true }), requestRender() {},
  } as never });
  t.after(() => { setGlobalRendererRef({ current: null }); useViewerStore.getState().clearAllModels(); });
  const affine = parseWorldFile(orthoWorldFile());
  assert.ok(affine.ok);

  const drape = (duringDecode: () => void, crs: string = ORTHO.crs) => drapeRasterOnTerrains({
    name: 'ortho.png', source: 'file',
    placement: { width: ORTHO.width, height: ORTHO.height, affine: affine.value, crs, crsSource: 'test', placement: 'world file' },
    texture: async () => { duringDecode(); return { bitmap: {} as ImageBitmap, imageWidth: ORTHO.width, imageHeight: ORTHO.height }; },
  });
  const refusalOnTal = async (duringDecode: () => void) => {
    messages = [];
    reportDrapeOutcomes(await drape(duringDecode));
    assert.equal(messages.length, 2, 'setup: one terrain takes the image, one does not');
    return messages.find((message) => message.includes('Tal'));
  };
  const english = await refusalOnTal(() => {});
  setLocale('de');
  const german = await refusalOnTal(() => {});
  assert.match(english ?? '', /^Imagery not draped on Tal: The terrain declares no coordinate system/);
  assert.match(german ?? '', /^Bild nicht auf Tal gelegt: /);

  setLocale('en');
  assert.equal(await refusalOnTal(() => setLocale('de')), english);
  assert.equal(await refusalOnTal(() => setLocale('en')), german);

  // The switch comes right after the terrain was checked, before anything is awaited.
  setLocale('en');
  const outcomes = drape(() => {});
  setLocale('de');
  const refused = (await outcomes).find(({ modelId }) => modelId === 'Tal')!.result;
  assert.equal(refused.ok ? null : refused.message, english);

  // Every step that can refuse makes the whole sentence: here the projection, after a wait.
  setLocale('en');
  const [unknown] = await drape(() => {}, 'site grid 7');
  assert.match(unknown.result.ok ? '' : unknown.result.message, /^Imagery not draped on Hang: .*site grid 7/);

  // A terrain that changed during the decode is left alone, with a whole sentence too.
  const changed = (await drape(() => useViewerStore.getState().updateModel('Hang', { geometryResult: { ...geometryResult } })))
    .find(({ modelId }) => modelId === 'Hang')!;
  assert.equal(changed.outdated, true);
  assert.equal(changed.result.ok ? '' : changed.result.message, 'Imagery not draped on Hang: The terrain changed while its imagery was loading.');
});

test('closes the decoded bitmap when every terrain is outdated and invokes onApplied synchronously on apply', async (t) => {
  const { semanticDocument, geometryResult } = parseLandXmlGeometry(orthoTerrainDocument());
  const terrain = { ...fixtureModel('Hang'), sourceSchema: 'LandXML-1.2' as never, landXmlDocument: semanticDocument, geometryResult };
  useViewerStore.setState(fixtureModels(terrain));
  setGlobalRendererRef({ current: {
    isReady: () => true, getScene: () => ({ removeMeshesForEntities() {} }), addMeshes: () => ({ ok: true }), requestRender() {},
  } as never });
  t.after(() => { setGlobalRendererRef({ current: null }); useViewerStore.getState().clearAllModels(); });
  const affine = parseWorldFile(orthoWorldFile());
  assert.ok(affine.ok);

  let closed = 0;
  let appliedDuringOutdated = 0;
  const [outdated] = await drapeRasterOnTerrains({
    name: 'ortho.png', source: 'file',
    placement: { width: ORTHO.width, height: ORTHO.height, affine: affine.value, crs: ORTHO.crs, crsSource: 'test', placement: 'world file' },
    canApply: () => false,
    onApplied: () => { appliedDuringOutdated += 1; },
    texture: async () => ({
      bitmap: { close() { closed += 1; } } as ImageBitmap,
      imageWidth: ORTHO.width, imageHeight: ORTHO.height,
    }),
  });
  assert.equal(outdated.outdated, true);
  assert.equal(closed, 1, 'un-adopted texture bitmap is closed');
  assert.equal(appliedDuringOutdated, 0, 'onApplied is skipped when outdated');

  let adoptedClosed = 0;
  let appliedModelId: string | null = null;
  let appliedSourceName: string | null = null;
  const [ok] = await drapeRasterOnTerrains({
    name: 'ortho.png', source: 'file',
    placement: { width: ORTHO.width, height: ORTHO.height, affine: affine.value, crs: ORTHO.crs, crsSource: 'test', placement: 'world file' },
    onApplied: (modelId, drape) => {
      appliedModelId = modelId;
      appliedSourceName = drape.sourceName;
    },
    texture: async () => ({
      bitmap: { close() { adoptedClosed += 1; } } as ImageBitmap,
      imageWidth: ORTHO.width, imageHeight: ORTHO.height,
    }),
  });
  assert.equal(ok.result.ok, true);
  assert.equal(adoptedClosed, 0, 'adopted texture bitmap stays open for the GPU');
  assert.equal(appliedModelId, 'Hang');
  assert.equal(appliedSourceName, 'ortho.png');

  let thrownClosed = 0;
  await assert.rejects(
    drapeRasterOnTerrains({
      name: 'ortho.png', source: 'file',
      placement: { width: ORTHO.width, height: ORTHO.height, affine: affine.value, crs: ORTHO.crs, crsSource: 'test', placement: 'world file' },
      onApplied: () => { throw new Error('post-apply hook failed'); },
      texture: async () => ({
        bitmap: { close() { thrownClosed += 1; } } as ImageBitmap,
        imageWidth: ORTHO.width, imageHeight: ORTHO.height,
      }),
    }),
    /post-apply hook failed/,
  );
  assert.equal(thrownClosed, 0, 'bitmap already stored in live meshes stays open when onApplied throws');
});
