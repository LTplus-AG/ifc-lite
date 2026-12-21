/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { act, useState } from 'react';
import { initSync } from '@ifc-lite/wasm/solar';
import { IfcParser } from '@ifc-lite/parser';
import type { GeometryResult } from '@ifc-lite/geometry';
import { IDBFactory } from 'fake-indexeddb';
import { cleanup, render, settle, waitFor } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { emptySurroundings, installSolarWorker } from '@/test/solar-worker-fixture';
import { analysisStampFrom, isAnalysisStale } from '@/hooks/useAnalysisStaleness';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import { useViewerStore } from '@/store';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import { Setup } from '@/components/viewer/solar-analysis/Setup';
import { useStaleStudy } from '@/components/viewer/solar-analysis/SolarAnalysisPanel';
import { useSolarEnvironment, type SolarEnvironmentGeoref } from '@/hooks/useSolarEnvironment';
import { useAnalysisHost, type ResolvedSite } from './host';
import { collectSources } from './geometry';
import { loadStudy, modelFingerprint, rebindStudy, saveStudy } from './library';
import { open as openLibraryStudy, save as saveLibraryStudy } from './library-actions';
import { StudyScene } from './scene';
import { current, patch, prepare, showMap, studyParticipants, useAnalysis } from './session';
import type { Snapshot } from './surroundings-types';
import type { Study, StudyOptions } from './types';

initSync({
  module: readFileSync(new URL('ifc-lite-solar_bg.wasm', import.meta.resolve('@ifc-lite/wasm/solar'))),
});

const initialStore = useViewerStore.getInitialState();
const initialAnalysis = useAnalysis.getInitialState();
const initialHost = useAnalysisHost.getInitialState();
const originalIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
let restoreWorker: () => void;

const ROOF_IFC = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCROOF('0000000000000000000001',$,'Main roof',$,$,$,$,.FLAT_ROOF.);
#2=IFCPROJECT('0000000000000000000002',$,'Site',$,$,$,$,$,#3);
#3=IFCUNITASSIGNMENT((#4));
#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
ENDSEC;
END-ISO-10303-21;`;

const CONTEXT_IFC = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCBUILDINGELEMENTPROXY('0000000000000000000099',$,'Context neighbour',$,$,$,$,$,.NOTDEFINED.);
#2=IFCPROJECT('0000000000000000000098',$,'Context',$,$,$,$,$,#3);
#3=IFCUNITASSIGNMENT((#4));
#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
ENDSEC;
END-ISO-10303-21;`;

const SITE: ResolvedSite = {
  latitude: 47,
  longitude: 8,
  east: [1, 0, 0],
  north: [0, 0, -1],
  zone: 'Europe/Zurich',
  assumed: false,
  projected: true,
};

function contextInfo(kind: 'buildings' | 'terrain'): SiteContextModelInfo {
  return {
    kind,
    attribution: [],
    issues: [],
    complete: true,
    origin: [2680000, 1250000, 400],
  };
}

async function buildRoofAndContextModels() {
  const parser = new IfcParser();
  const roofStore = await parser.parseColumnar(new TextEncoder().encode(ROOF_IFC).buffer, { disableWorkerScan: true });
  const ctxStore = await parser.parseColumnar(new TextEncoder().encode(CONTEXT_IFC).buffer, { disableWorkerScan: true });

  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 4, z: 2 } };
  const roofGeom: GeometryResult = {
    meshes: [{
      expressId: 1,
      ifcType: 'IfcRoof',
      origin: [0, 0, 0],
      positions: new Float32Array([0, 4, 0, 0, 4, 2, 2, 4, 2, 2, 4, 0]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [1, 1, 1, 1],
    }],
    totalTriangles: 2,
    totalVertices: 4,
    coordinateInfo: { originShift: bounds.min, shiftedBounds: bounds, originalBounds: bounds, hasLargeCoordinates: false },
  };
  // Tall south wall (+Z is south because north = [0, 0, -1]) that would completely shade the roof if included.
  const wallGeom: GeometryResult = {
    meshes: [{
      expressId: 1_000_001,
      ifcType: 'IfcBuildingElementProxy',
      origin: [0, 0, 0],
      positions: new Float32Array([-20, 0, 4, 20, 0, 4, 20, 40, 4, -20, 40, 4]),
      normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [0.8, 0.8, 0.8, 1],
    }],
    totalTriangles: 2,
    totalVertices: 4,
    coordinateInfo: { originShift: bounds.min, shiftedBounds: bounds, originalBounds: bounds, hasLargeCoordinates: false },
  };

  const roof = {
    ...fixtureModel('building', { idOffset: 0 }),
    name: 'Building.ifc',
    maxExpressId: 4,
    sourceContentHash: 'building-hash-1',
    ifcDataStore: roofStore,
    geometryResult: roofGeom,
  };
  const contextBuildings = {
    ...fixtureModel('ctx-buildings', { idOffset: 1_000_000 }),
    name: 'Site context · Buildings',
    maxExpressId: 4,
    sourceContentHash: undefined,
    ifcDataStore: ctxStore,
    geometryResult: wallGeom,
  };
  const contextTerrain = {
    ...fixtureModel('ctx-terrain', { idOffset: 2_000_000 }),
    name: 'Site context · Terrain',
    maxExpressId: 4,
    sourceContentHash: undefined,
    ifcDataStore: ctxStore,
    geometryResult: wallGeom,
  };
  return { roof, contextBuildings, contextTerrain };
}

beforeEach(() => {
  restoreWorker = installSolarWorker();
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
});

afterEach(() => {
  cleanup();
  restoreWorker();
  if (originalIndexedDB) Object.defineProperty(globalThis, 'indexedDB', originalIndexedDB);
  else Reflect.deleteProperty(globalThis, 'indexedDB');
  useViewerStore.setState(initialStore, true);
  useAnalysis.setState(initialAnalysis, true);
  useAnalysisHost.setState(initialHost, true);
});

test('Setup excludes siteContextModels from automatic solar participation', async () => {
  const { roof, contextBuildings, contextTerrain } = await buildRoofAndContextModels();
  useAnalysisHost.setState({ site: SITE });
  useViewerStore.setState({
    ...fixtureModels(roof, contextBuildings, contextTerrain),
    siteContextModels: new Map([
      [contextBuildings.id, contextInfo('buildings')],
      [contextTerrain.id, contextInfo('terrain')],
    ]),
  });

  const root = render(<Setup />);
  const text = root.textContent ?? '';
  assert.ok(text.includes('Building.ifc'));
  assert.equal(text.includes('Site context · Buildings'), false);
  assert.equal(text.includes('Site context · Terrain'), false);

  // When only site-context models are loaded, Setup reports no participating IFC model.
  cleanup();
  useViewerStore.setState({
    ...fixtureModels(contextBuildings),
    siteContextModels: new Map([[contextBuildings.id, contextInfo('buildings')]]),
  });
  const emptyRoot = render(<Setup />);
  assert.equal(emptyRoot.textContent?.includes('Site context · Buildings'), false);
  assert.equal(emptyRoot.querySelectorAll('fieldset').length, 0);
});

test('siteContextModels cast no double shadows alongside Solar Analysis surroundings', async () => {
  const { roof, contextBuildings } = await buildRoofAndContextModels();
  const siteContextModels = new Map([[contextBuildings.id, contextInfo('buildings')]]);

  const options: StudyOptions = { site: SITE, year: 2025, month: 6, minutes: 30, step: 1 };
  const near = { size: 5, step: 250, heights: Array(25).fill(0) };
  const far = { size: 5, step: 5000, heights: Array(25).fill(0) };
  const snap: Snapshot = {
    ...SITE,
    acquired: new Date().toISOString(),
    hash: 'b'.repeat(64),
    settings: { origin: [0, 0, 0], radius: 100, terrainRadius: 500, horizonRadius: 10000, excluded: [], overrides: {} },
    terrain: { near, far, elevation: 0, attribution: 'test' },
    osm: '{"elements":[]}',
  };

  const evaluate = (sources: Awaited<ReturnType<typeof collectSources>>) => {
    const scene = new StudyScene({ snapshot: snap, sources, options });
    try {
      const { preview } = scene.review(snap.settings);
      assert.equal(preview.length, 1);
      const [result] = scene.run([preview[0].key], () => undefined);
      return result.values;
    } finally {
      scene.free();
    }
  };

  // Baseline: only the IFC building is loaded.
  useViewerStore.setState({ ...fixtureModels(roof), siteContextModels: new Map() });
  const baselineSources = await collectSources([], new AbortController().signal);
  const baselineValues = evaluate(baselineSources);

  // With the tall south site-context building loaded and tracked in siteContextModels.
  const withContext = fixtureModels(roof, contextBuildings);
  useViewerStore.setState({ ...withContext, siteContextModels });

  assert.deepEqual(
    studyParticipants(withContext.models, [], siteContextModels),
    { ids: [roof.id], names: ['Building.ifc'] },
  );

  const filteredSources = await collectSources([], new AbortController().signal);
  assert.equal(filteredSources.some(s => s.model === contextBuildings.id), false);
  const filteredValues = evaluate(filteredSources);

  assert.deepEqual(filteredValues.hours, baselineValues.hours);
  assert.deepEqual(filteredValues.shadow, baselineValues.shadow);

  // Sanity proof: if that wall WERE mistakenly included, it would drastically reduce sun hours.
  const leakedSources = await collectSources([], new AbortController().signal, [roof.id, contextBuildings.id]);
  const leakedValues = evaluate(leakedSources);
  assert.ok(leakedValues.hours[0] < baselineValues.hours[0], 'south context wall would cast duplicate shadow if leaked');
});

test('saved solar studies fingerprint and rebind cleanly when siteContextModels are loaded or unloaded', async () => {
  const { roof, contextBuildings, contextTerrain } = await buildRoofAndContextModels();
  const siteContextModels = new Map([
    [contextBuildings.id, contextInfo('buildings')],
    [contextTerrain.id, contextInfo('terrain')],
  ]);

  const makeStudy = (name: string): Study => ({
    version: 1,
    name,
    created: '2026-06-21T00:00:00.000Z',
    fingerprint: modelFingerprint(),
    options: { year: 2026, month: 6, step: 1, minutes: 30, site: SITE },
    faces: [{
      key: 'roof-face',
      id: 1,
      model: roof.id,
      guid: '0000000000000000000001',
      name: 'Main roof',
      origin: [0, 4, 0],
      u: [1, 0, 0],
      v: [0, 0, -1],
      normal: [0, 1, 0],
      width: 1,
      height: 1,
      nx: 1,
      ny: 1,
      areas: [1],
      triangles: [0, 0, 1, 0, 0, 1],
      values: { hours: [10], shadow: [2] },
    }],
    models: ['Building.ifc'],
    spec: { width: 1, height: 1, watts: 430, count: 1, margin: 0, gap: 0 },
    placements: [],
    pinned: [],
    excluded: [],
    metric: 'hours',
    active: 'roof-face',
    viewpoint: null,
    context: emptySurroundings(SITE),
  });

  // 1. Save without site-context loaded, then load site-context layers and rebind.
  useViewerStore.setState({ ...fixtureModels(roof), siteContextModels: new Map() });
  const fpWithout = modelFingerprint();
  assert.ok(fpWithout.length > 0);
  await saveStudy(makeStudy('SavedBeforeContext'));

  useViewerStore.setState({
    ...fixtureModels(roof, contextBuildings, contextTerrain),
    siteContextModels,
  });
  const fpWith = modelFingerprint();
  assert.equal(fpWith, fpWithout, 'site-context models must not alter saved-study fingerprint');

  const loadedBefore = await loadStudy('SavedBeforeContext');
  assert.ok(loadedBefore);
  const reboundWithContext = rebindStudy(loadedBefore);
  assert.ok(reboundWithContext, 'study saved before loading site context rebinds after site context loads');
  assert.equal(reboundWithContext.faces[0].model, roof.id);

  // 2. Save while site-context layers are loaded, then unload site-context and rebind.
  await saveStudy(makeStudy('SavedWithContext'));
  useViewerStore.setState({ ...fixtureModels(roof), siteContextModels: new Map() });
  const loadedWith = await loadStudy('SavedWithContext');
  assert.ok(loadedWith);
  const reboundWithoutContext = rebindStudy(loadedWith);
  assert.ok(reboundWithoutContext, 'study saved with site context loaded rebinds after site context unloads');
  assert.equal(reboundWithoutContext.faces[0].model, roof.id);
});

test('context-first georeferenced/RTC anchor removal rebinds saved solar study, while real frame/input changes reject', async () => {
  const geoIfc = (crs: string, eastings: number, northings: number, height: number, entityLine: string) => `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${entityLine}
#2=IFCPROJECT('0000000000000000000002',$,'Site',$,$,$,$,(#5),#3);
#3=IFCUNITASSIGNMENT((#4));
#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);
#6=IFCAXIS2PLACEMENT3D(#7,$,$);
#7=IFCCARTESIANPOINT((0.,0.,0.));
#8=IFCPROJECTEDCRS('${crs}','${crs}','Datum',$,$,$,#4);
#9=IFCMAPCONVERSION(#5,#8,${eastings}.,${northings}.,${height}.,1.,0.,1.);
ENDSEC;
END-ISO-10303-21;`;

  const parser = new IfcParser();
  const parseStore = (text: string) => parser.parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const ctxGeoStore = await parseStore(geoIfc('EPSG:2056', 2683100, 1247900, 410,
    "#1=IFCBUILDINGELEMENTPROXY('0000000000000000000099',$,'Context neighbour',$,$,$,$,$,.NOTDEFINED.);"));
  const roofGeoStore = await parseStore(geoIfc('EPSG:32632', 464900, 5246700, 405,
    "#1=IFCROOF('0000000000000000000001',$,'Main roof',$,$,$,$,.FLAT_ROOF.);"));
  const shiftedCrsStore = await parseStore(geoIfc('EPSG:32633', 464900, 5246700, 405,
    "#1=IFCROOF('0000000000000000000001',$,'Main roof',$,$,$,$,.FLAT_ROOF.);"));

  const { roof, contextBuildings } = await buildRoofAndContextModels();
  const ctxFirst = {
    ...contextBuildings,
    id: 'ctx-first',
    loadedAt: 1,
    federationAlignmentStatus: 'anchor' as const,
    ifcDataStore: ctxGeoStore,
    geometryResult: {
      ...contextBuildings.geometryResult,
      coordinateInfo: {
        ...contextBuildings.geometryResult.coordinateInfo,
        originShift: { x: 100, y: 200, z: 300 },
        wasmRtcOffset: { x: 99_000, y: 88_000, z: 77_000 },
      },
    },
  };
  const roofSecond = {
    ...roof,
    id: 'roof-second',
    loadedAt: 2,
    federationAlignmentStatus: 'reprojected' as const,
    ifcDataStore: roofGeoStore,
    geometryResult: {
      ...roof.geometryResult,
      coordinateInfo: {
        ...roof.geometryResult.coordinateInfo,
        originShift: { x: 10, y: 20, z: 30 },
        wasmRtcOffset: { x: 1_000, y: 2_000, z: 300 },
      },
    },
  };

  // Context loaded first as anchor with distinct CRS, originShift, RTC, and primary geometryResult.
  const siteContextModels = new Map([[ctxFirst.id, contextInfo('buildings')]]);
  useViewerStore.setState({
    ...fixtureModels(ctxFirst, roofSecond),
    geometryResult: ctxFirst.geometryResult,
    siteContextModels,
  });
  const fpContextFirst = modelFingerprint();
  assert.ok(fpContextFirst.length > 0);

  const study: Study = {
    version: 1,
    name: 'ContextFirstAnchorStudy',
    created: '2026-06-21T00:00:00.000Z',
    fingerprint: fpContextFirst,
    options: { year: 2026, month: 6, step: 1, minutes: 30, site: SITE },
    faces: [{
      key: 'roof-face',
      id: 1,
      model: roofSecond.id,
      guid: '0000000000000000000001',
      name: 'Main roof',
      origin: [0, 4, 0],
      u: [1, 0, 0],
      v: [0, 0, -1],
      normal: [0, 1, 0],
      width: 1,
      height: 1,
      nx: 1,
      ny: 1,
      areas: [1],
      triangles: [0, 0, 1, 0, 0, 1],
      values: { hours: [10], shadow: [2] },
    }],
    models: ['Building.ifc'],
    spec: { width: 1, height: 1, watts: 430, count: 1, margin: 0, gap: 0 },
    placements: [],
    pinned: [],
    excluded: [],
    metric: 'hours',
    active: 'roof-face',
    viewpoint: null,
    context: emptySurroundings(SITE),
  };
  await saveStudy(study);

  // Remove the context-first model: IFC inputs are unchanged, so saved study MUST still rebind.
  useViewerStore.setState({
    ...fixtureModels(roofSecond),
    geometryResult: roofSecond.geometryResult,
    siteContextModels: new Map(),
  });
  assert.equal(modelFingerprint(), fpContextFirst, 'removing context-first anchor must not change solar frame key');
  const loaded = await loadStudy('ContextFirstAnchorStudy');
  assert.ok(loaded);
  const rebound = rebindStudy(loaded);
  assert.ok(rebound, 'saved study must rebind after removing context-first anchor');
  assert.equal(rebound.faces[0].model, roofSecond.id);

  // Also verify non-georeferenced context-first distinct RTC fallback (sharedRenderFrame / state.geometryResult).
  const ctxRtcOnly = { ...ctxFirst, ifcDataStore: contextBuildings.ifcDataStore };
  const roofRtcOnly = { ...roofSecond, ifcDataStore: roof.ifcDataStore };
  useViewerStore.setState({
    ...fixtureModels(ctxRtcOnly, roofRtcOnly),
    geometryResult: ctxRtcOnly.geometryResult,
    siteContextModels: new Map([[ctxRtcOnly.id, contextInfo('buildings')]]),
  });
  const fpNonGeoContextFirst = modelFingerprint();
  useViewerStore.setState({
    ...fixtureModels(roofRtcOnly),
    geometryResult: roofRtcOnly.geometryResult,
    siteContextModels: new Map(),
  });
  assert.equal(modelFingerprint(), fpNonGeoContextFirst, 'non-georef context-first RTC must not leak into solar frame');

  // Real changing-frame controls: genuine participant changes MUST still reject rebind.
  // 1. Participant transform changed.
  useViewerStore.setState({
    ...fixtureModels(roofSecond),
    geometryResult: roofSecond.geometryResult,
    siteContextModels: new Map(),
    modelPlacement: importPlacements(emptyPlacementState(), new Map([[roofSecond.id, { translation: [5, 0, 0], locked: false }]])),
  });
  assert.equal(rebindStudy(loaded), null, 'changed participant transform must reject rebind');

  // 2. Participant CRS changed.
  useViewerStore.setState({
    ...fixtureModels({ ...roofSecond, ifcDataStore: shiftedCrsStore }),
    geometryResult: roofSecond.geometryResult,
    siteContextModels: new Map(),
    modelPlacement: emptyPlacementState(),
  });
  assert.equal(rebindStudy(loaded), null, 'changed participant CRS must reject rebind');

  // 3. Committed workspace realignment frame changed.
  useViewerStore.setState({
    ...fixtureModels(roofSecond),
    geometryResult: roofSecond.geometryResult,
    siteContextModels: new Map(),
    modelPlacement: { ...emptyPlacementState(), realignedFrameKey: 'realigned:epsg:32633' },
  });
  assert.equal(rebindStudy(loaded), null, 'changed workspace realignment frame must reject rebind');

  // 4. Participant RTC changed.
  const shiftedRtcRoof = {
    ...roofSecond,
    geometryResult: {
      ...roofSecond.geometryResult,
      coordinateInfo: {
        ...roofSecond.geometryResult.coordinateInfo,
        wasmRtcOffset: { x: 1_500, y: 2_000, z: 300 },
      },
    },
  };
  useViewerStore.setState({
    ...fixtureModels(shiftedRtcRoof),
    geometryResult: shiftedRtcRoof.geometryResult,
    siteContextModels: new Map(),
    modelPlacement: emptyPlacementState(),
  });
  assert.equal(rebindStudy(loaded), null, 'changed participant RTC must reject rebind');

  // 5. Participant geometry / source bytes changed.
  useViewerStore.setState({
    ...fixtureModels({ ...roofSecond, sourceContentHash: 'roof-hash-v2' }),
    geometryResult: roofSecond.geometryResult,
    siteContextModels: new Map(),
    modelPlacement: emptyPlacementState(),
  });
  assert.equal(rebindStudy(loaded), null, 'changed participant geometry/source hash must reject rebind');
});

test('unsaved solar heatmap ignores siteContextModels add/remove, detects real IFC changes, and preserves Clash/Review staleness', async () => {
  const { roof, contextBuildings, contextTerrain } = await buildRoofAndContextModels();
  const extraIfc = { ...roof, id: 'tower', idOffset: 3_000_000, name: 'Tower.ifc', sourceContentHash: 'tower-hash-1' };
  const siteContextModels = new Map([
    [contextBuildings.id, contextInfo('buildings')],
    [contextTerrain.id, contextInfo('terrain')],
  ]);

  useAnalysisHost.setState({ site: SITE });
  useViewerStore.setState({ ...fixtureModels(roof), siteContextModels: new Map() });
  const clashStampBefore = analysisStampFrom(useViewerStore.getState(), true);

  // Produce a real unsaved solar study through `prepare` so its stamp comes from Solar's production path.
  const near = { size: 5, step: 250, heights: Array(25).fill(0) };
  const far = { size: 5, step: 5000, heights: Array(25).fill(0) };
  patch({
    snapshot: {
      ...SITE,
      acquired: new Date().toISOString(),
      hash: 'c'.repeat(64),
      settings: { origin: [0, 0, 0], radius: 100, terrainRadius: 500, horizonRadius: 10000, excluded: [], overrides: {} },
      terrain: { near, far, elevation: 0, attribution: 'test' },
      osm: '{"elements":[]}',
    },
  });

  const pending = prepare({ year: 2025, month: 6, minutes: 30, step: 1, site: SITE }, [], [roof.id], '', 'No receivers');
  await waitFor(() => Boolean(current().preview?.length && current().begin), 'solar preview ready');
  const keys = current().preview!.map(face => face.key);
  current().begin!(keys);
  await pending;
  assert.ok(current().study, 'unsaved study is present');
  assert.ok(current().stamp, 'unsaved study has a live stamp');

  let staleValue = true;
  function StaleProbe() {
    staleValue = useStaleStudy();
    return <output data-testid="stale">{String(staleValue)}</output>;
  }
  render(<StaleProbe />);
  assert.equal(staleValue, false, 'fresh unsaved study is not stale');

  // 1. Adding site-context layers does NOT mark the unsaved solar heatmap stale,
  // while Clash/Review's shared `isAnalysisStale` remains unchanged.
  act(() => {
    useViewerStore.setState({
      ...fixtureModels(roof, contextBuildings, contextTerrain),
      siteContextModels,
    });
  });
  assert.equal(staleValue, false, 'adding site-context layers must not falsely mark solar stale');
  assert.equal(
    isAnalysisStale(clashStampBefore, useViewerStore.getState()),
    true,
    'Clash/Review shared staleness contract remains intact',
  );

  // 2. Removing one site-context layer still keeps Solar fresh.
  act(() => {
    useViewerStore.setState({
      ...fixtureModels(roof, contextBuildings),
      siteContextModels: new Map([[contextBuildings.id, contextInfo('buildings')]]),
    });
  });
  assert.equal(staleValue, false, 'removing a site-context layer must not falsely mark solar stale');

  // 3. Adding an actual IFC model marks Solar stale.
  act(() => {
    useViewerStore.setState({
      ...fixtureModels(roof, contextBuildings, extraIfc),
      siteContextModels: new Map([[contextBuildings.id, contextInfo('buildings')]]),
    });
  });
  assert.equal(staleValue, true, 'adding a real IFC model must mark solar stale');

  // 4. Moving an actual IFC model marks Solar stale.
  act(() => {
    useViewerStore.setState({
      ...fixtureModels(roof, contextBuildings),
      siteContextModels: new Map([[contextBuildings.id, contextInfo('buildings')]]),
      modelPlacement: importPlacements(emptyPlacementState(), new Map([[roof.id, { translation: [5, 0, 0], locked: false }]])),
    });
  });
  assert.equal(staleValue, true, 'moving the IFC model must mark solar stale');

  // 5. Mutating IFC properties or geometry versions marks Solar stale.
  act(() => {
    useViewerStore.setState({
      modelPlacement: emptyPlacementState(),
      mutationVersion: useViewerStore.getState().mutationVersion + 1,
    });
  });
  assert.equal(staleValue, true, 'incrementing mutationVersion must mark solar stale');

  act(() => {
    useViewerStore.setState({
      mutationVersion: useViewerStore.getState().mutationVersion - 1,
      geometryContentVersion: useViewerStore.getState().geometryContentVersion + 1,
    });
  });
  assert.equal(staleValue, true, 'incrementing geometryContentVersion must mark solar stale');

  // 6. Removing the IFC model marks Solar stale.
  act(() => {
    useViewerStore.setState({
      geometryContentVersion: useViewerStore.getState().geometryContentVersion - 1,
      ...fixtureModels(contextBuildings),
      siteContextModels: new Map([[contextBuildings.id, contextInfo('buildings')]]),
    });
  });
  assert.equal(staleValue, true, 'removing the IFC model must mark solar stale');
});

test('real removeModel and context replacement keep active unsaved solar study and heatmap fresh while ordinary model removal and real IFC edits invalidate', async () => {
  const { roof, contextBuildings, contextTerrain } = await buildRoofAndContextModels();
  const contextReplacement = { ...contextTerrain, id: 'ctx-buildings-v2', idOffset: 3_000_000, name: 'Site context · Buildings (refreshed)' };
  const ordinaryPeer = { ...roof, id: 'peer-ifc', idOffset: 4_000_000, name: 'Peer.ifc', sourceContentHash: 'peer-hash-1' };

  useAnalysisHost.setState({ site: SITE });
  useViewerStore.setState({
    ...fixtureModels(roof, contextBuildings),
    siteContextModels: new Map([[contextBuildings.id, contextInfo('buildings')]]),
    editEnabled: true,
  });

  patch({ snapshot: emptySurroundings(SITE).snapshot });

  const pending = prepare({ year: 2025, month: 6, minutes: 30, step: 1, site: SITE }, [], [roof.id], '', 'No receivers');
  await waitFor(() => Boolean(current().preview?.length && current().begin), 'solar preview ready');
  current().begin!(current().preview!.map(face => face.key));
  await pending;
  const activeStudy = current().study!;
  assert.ok(activeStudy, 'active unsaved study exists');
  act(() => { showMap(true); });
  assert.equal(useAnalysisHost.getState().showing, true, 'heatmap is active');

  const savedName = 'solar-removeModel-repro';
  await saveLibraryStudy(activeStudy, savedName, false);

  let staleValue = true;
  function StaleProbe() {
    staleValue = useStaleStudy();
    return <output data-testid="stale-live">{String(staleValue)}</output>;
  }
  render(<StaleProbe />);
  assert.equal(staleValue, false, 'fresh study starts valid');

  const versionBefore = useViewerStore.getState().mutationVersion;

  // 1. Real store.removeModel(contextBuildings) must NOT bump mutationVersion or stale active unsaved study/heatmap.
  act(() => {
    useViewerStore.getState().removeModel(contextBuildings.id);
  });
  assert.equal(useViewerStore.getState().models.has(contextBuildings.id), false, 'context removed from models');
  assert.equal(useViewerStore.getState().siteContextModels.has(contextBuildings.id), false, 'context removed from siteContextModels');
  assert.equal(useViewerStore.getState().mutationVersion, versionBefore, 'removing read-only context layer must not bump mutationVersion');
  assert.equal(staleValue, false, 'active unsaved solar study remains fresh after real removeModel(context)');
  assert.equal(useAnalysisHost.getState().showing, true, 'active heatmap remains visible after real removeModel(context)');

  // 2. Replacing with a new site-context layer keeps active study + heatmap fresh and saved study reloads cleanly.
  act(() => {
    useViewerStore.getState().addModel(contextReplacement);
    useViewerStore.getState().registerSiteContextModel(contextReplacement.id, contextInfo('buildings'));
  });
  assert.equal(staleValue, false, 'adding replacement site-context layer keeps active study fresh');
  assert.equal(useAnalysisHost.getState().showing, true, 'active heatmap remains visible after context replacement');
  await act(async () => {
    await openLibraryStudy(savedName, false);
  });
  assert.equal(staleValue, false, 'reloading saved study after context replacement stays fresh');

  // 3. Removing an ordinary (non-context) model STILL runs full clearMutations (bumps mutationVersion and cleans georefMutations).
  await act(async () => {
    await ensureMutationAuthoringRuntime();
  });
  act(() => {
    useViewerStore.getState().addModel(ordinaryPeer);
    useViewerStore.getState().setGeorefFields(ordinaryPeer.id, 'projectedCRS', [{ field: 'name', value: 'EPSG:28992' }]);
  });
  assert.equal(useViewerStore.getState().georefMutations.has(ordinaryPeer.id), true, 'ordinary peer georef mutation recorded');
  const versionBeforeOrdinaryRemove = useViewerStore.getState().mutationVersion;
  act(() => {
    useViewerStore.getState().removeModel(ordinaryPeer.id);
  });
  assert.equal(useViewerStore.getState().georefMutations.has(ordinaryPeer.id), false, 'ordinary model mutations cleaned up');
  assert.equal(
    useViewerStore.getState().mutationVersion,
    versionBeforeOrdinaryRemove + 1,
    'ordinary model removal preserves mutationVersion increment',
  );
  assert.equal(staleValue, true, 'ordinary model mutation/removal invalidates active solar study');

  // 4. Re-open saved study on clean roof + contextReplacement, then apply a REAL participant IFC edit -> must invalidate!
  await act(async () => {
    await openLibraryStudy(savedName, false);
  });
  await settle();
  assert.equal(staleValue, false, 'reopened saved study is fresh before participant edit');
  act(() => {
    useViewerStore.getState().setGeorefFields(roof.id, 'mapConversion', [{ field: 'eastings', value: 121360 }]);
  });
  await settle();
  assert.equal(useViewerStore.getState().georefMutations.get(roof.id)?.mapConversion?.eastings, 121360, 'participant IFC edit recorded');
  assert.equal(staleValue, true, 'real participant IFC edit marks solar study stale');
});

test('useSolarEnvironment preserves published site and active heatmap across equal-value georef object churn', async () => {
  const { roof } = await buildRoofAndContextModels();
  const baseGeoref = (): SolarEnvironmentGeoref => ({
    sourceModelId: roof.id,
    mapConversion: {
      id: 19, sourceCRS: 18, targetCRS: 18,
      eastings: 2_683_141, northings: 1_247_945, orthogonalHeight: 408,
      xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1,
    },
    projectedCRS: { id: 18, name: 'EPSG:2056', mapUnitScale: 1 },
    coordinateInfo: roof.geometryResult.coordinateInfo,
    lengthUnitScale: 1,
  });

  useViewerStore.setState({ ...fixtureModels(roof), solarEnabled: false });
  useAnalysisHost.setState({ requested: true, showing: true, site: null });

  let setGeorefProp: ((next: SolarEnvironmentGeoref) => void) | null = null;
  function EnvHost() {
    const [georef, setGeoref] = useState<SolarEnvironmentGeoref>(baseGeoref);
    setGeorefProp = setGeoref;
    useSolarEnvironment(georef);
    return null;
  }

  render(<EnvHost />);
  await waitFor(() => Boolean(useAnalysisHost.getState().site?.projected), 'projected site resolved');

  const observedSites: Array<ResolvedSite | null> = [];
  const unsubscribe = useAnalysisHost.subscribe((state, prev) => {
    if (state.site !== prev.site) observedSites.push(state.site);
  });
  try {
    // Re-render with fresh object references carrying identical georeference values (as happens when a site-context model is added/removed).
    act(() => { setGeorefProp?.(baseGeoref()); });
    await settle();
    assert.deepEqual(observedSites, [], 'equal-value georef re-render must not transiently publish null or replace site');
    assert.equal(useAnalysisHost.getState().showing, true, 'active heatmap remains shown across equal-value georef churn');
  } finally {
    unsubscribe();
  }
});
