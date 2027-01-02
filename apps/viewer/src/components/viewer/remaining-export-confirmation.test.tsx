/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #16117: confirmation gates for Anonymized IFC, export-dialog IFCX, Cesium ion and CityJSON. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { act } from 'react';
import { PropertyValueType } from '@ifc-lite/data';
import { parseIfcx } from '@ifc-lite/ifcx';
import { IfcParser } from '@ifc-lite/parser';
import { ServerEntityIndex, type DataModel } from '@ifc-lite/server-client';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { englishCatalogue } from '@/i18n/en';
import { englishMessage } from '@/i18n/registry';
import { useActivityJournal } from '@/lib/activity/activity-journal';
import { cityJsonEngine, type CityJsonEngine } from '@/lib/export/native-cityjson';
import type { IonUploadInput } from '@/lib/geo/cesium-ion-upload';
import { useViewerStore } from '@/store';
import { fileBytes, HELLO_WALL, model as fixtureStepModel, OTHER, parseStep, seed, WALL_ID } from '@/test/agent-tools-fixture';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { advance, cleanup, click, press, render, type as typeInto, waitFor } from '@/test/render';
import { convertServerDataModel, type ServerParseResult } from '@/utils/serverDataModel';
import { AnonymizedExportDialog } from './anonymized-export/AnonymizedExportDialog';
import { CesiumIonExportDialog } from './CesiumIonExportDialog';
import { CityJsonExportDialog } from './CityJsonExportDialog';
import { ExportDialog } from './ExportDialog';

const BUILDING_URL = new URL('../../../public/samples/building-architecture.ifc', import.meta.url);
const initial = useViewerStore.getState();
const encoder = new TextEncoder();
const question = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const shell = () => document.querySelector('[data-export-dialog-shell]')?.textContent ?? '';
const jobs = () => useActivityJournal.getState().jobs;
const blobs: Blob[] = [];
const createObjectURL = URL.createObjectURL;

function clearAskCatalogue(): void {
  for (const key of ['exportWarning.ask.sizesTitle', 'exportWarning.ask.valuesTitle', 'exportWarning.ask.intro', 'exportWarning.ask.undo', 'exportWarning.ofModel'] as const) {
    delete englishCatalogue[key];
  }
}

function button(label: string, root: ParentNode = document): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  assert.ok(found, `button "${label}"`);
  return found;
}

beforeEach(() => {
  clearDownloads();
  blobs.length = 0;
  URL.createObjectURL = (blob: Blob) => { blobs.push(blob); return createObjectURL(blob); };
});

afterEach(() => {
  cleanup();
  clearDownloads();
  mock.restoreAll();
  URL.createObjectURL = createObjectURL;
  useActivityJournal.setState({ jobs: [] });
  act(() => useViewerStore.setState(initial, true));
});

const TWO_ROOTS_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('two-roots.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'Secret Project',$,$,$,$,$,$);
#10=IFCCARTESIANPOINT((10.,0.,0.));
#11=IFCAXIS2PLACEMENT3D(#10,$,$);
#12=IFCLOCALPLACEMENT($,#11);
#20=IFCCARTESIANPOINT((20.,5.,0.));
#21=IFCAXIS2PLACEMENT3D(#20,$,$);
#22=IFCLOCALPLACEMENT($,#21);
#50=IFCWALL('0WallA0000000000000001',$,'Secret Wall A',$,$,#12,$,$,.SOLIDWALL.);
#51=IFCWALL('0WallB0000000000000002',$,'Secret Wall B',$,$,#22,$,$,.SOLIDWALL.);
ENDSEC;
END-ISO-10303-21;`;

describe('Anonymized IFC confirmation (#16117)', () => {
  it('asks when two independent roots move to origin: Cancel/Escape write nothing, Export anyway scrubs and writes once', async () => {
    const store = await parseStep(encoder.encode(TWO_ROOTS_IFC));
    seed([fixtureStepModel('m', store, { schemaVersion: 'IFC4', idOffset: 0 })]);
    act(() => useViewerStore.setState({
      selectedEntity: { modelId: 'm', expressId: 50 },
      selectedEntityIds: new Set([50, 51]),
      anonymizedExportRequested: true,
    }));
    render(<><AnonymizedExportDialog surface="context_menu" /><ConfirmDialogHost /></>);
    await waitFor(() => !!document.querySelector('[data-export-dialog-shell]'), 'dialog open');

    for (const dismiss of ['cancel', 'escape'] as const) {
      click(button('Export .ifc'));
      await waitFor(() => !!question() || downloadedNames().length > 0, 'expected question');
      assert.ok(question(), 'two independent roots must ask before download');
      assert.deepEqual(downloadedNames(), []);
      assert.match(question()!.textContent ?? '', /Export with wrong sizes or positions\?.*positions relative to one another are lost/);
      if (dismiss === 'cancel') click(button('Cancel', question()!));
      else press(question()!, 'Escape');
      await waitFor(() => !question() && !jobs().length, `${dismiss} did not discard`);
      assert.deepEqual(downloadedNames(), []);
    }

    click(button('Export .ifc'));
    await waitFor(() => !!question(), 'retry question');
    click(button('Export anyway', question()!));
    await waitFor(() => downloadedNames().length === 1 && jobs()[0]?.outcome === 'completed' && !button('Export .ifc').disabled, 'confirmed download');
    assert.deepEqual(downloadedNames(), ['anonymized.ifc']);
    const text = await blobs[0].text();
    assert.equal(text.includes('Secret Wall A'), false);
    assert.doesNotMatch(shell(), /relative to one another are lost/);

    // Turning root placement repositioning off removes the hazard: downloads without asking.
    click(document.querySelector('#anon-toggle-rootPlacementPosition')!);
    await advance(5);
    click(button('Export .ifc'));
    await waitFor(() => downloadedNames().length === 2, 'unzeroed download');
    assert.equal(question(), null);
  });

  it('ordinary single-root hello-wall.ifc exports without asking', async () => {
    const store = await parseStep(await fileBytes(HELLO_WALL));
    seed([fixtureStepModel('m', store, { schemaVersion: 'IFC4', idOffset: 0 })]);
    act(() => useViewerStore.setState({
      selectedEntity: { modelId: 'm', expressId: WALL_ID },
      selectedEntityIds: new Set([WALL_ID]),
      anonymizedExportRequested: true,
    }));
    render(<><AnonymizedExportDialog surface="context_menu" /><ConfirmDialogHost /></>);
    await waitFor(() => !!document.querySelector('[data-export-dialog-shell]'), 'dialog open');
    click(button('Export .ifc'));
    await waitFor(() => downloadedNames().length === 1 || !!question(), 'single-root export');
    assert.equal(question(), null);
    assert.deepEqual(downloadedNames(), ['anonymized.ifc']);
  });
});

function makeServerMmModel(): ReturnType<typeof convertServerDataModel> {
  const dataModel: DataModel = {
    entities: ServerEntityIndex.fromRows([
      { entity_id: 1, type_name: 'IFCPROJECT', global_id: '0000000000000000000001', name: 'Server Project', has_geometry: false },
      { entity_id: 2, type_name: 'IFCBUILDINGSTOREY', global_id: '0000000000000000000002', name: 'Level 1', has_geometry: false },
      { entity_id: 10, type_name: 'IFCWALL', global_id: '0000000000000000000010', name: 'Wall MM', has_geometry: true },
    ]),
    propertySets: new Map(),
    quantitySets: new Map([[40, { qset_id: 40, qset_name: 'Qto_WallBaseQuantities', quantities: [{ quantity_name: 'Height', quantity_value: 3000, quantity_type: 'length' }] }]]),
    relationships: [
      { rel_type: 'IFCRELAGGREGATES', relating_id: 1, related_id: 2 },
      { rel_type: 'IFCRELCONTAINEDINSPATIALSTRUCTURE', relating_id: 2, related_id: 10 },
      { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 40, related_id: 10 },
    ],
    classifications: [], materials: [], documents: [],
    spatialHierarchy: {
      nodes: [
        { entity_id: 1, parent_id: 0, level: 0, path: 'Server Project', type_name: 'IFCPROJECT', name: 'Server Project', children_ids: [2], element_ids: [] },
        { entity_id: 2, parent_id: 1, level: 1, path: 'Server Project/Level 1', type_name: 'IFCBUILDINGSTOREY', name: 'Level 1', elevation: 3.0, children_ids: [], element_ids: [10] },
      ],
      project_id: 1, element_to_storey: new Map([[10, 2]]), element_to_building: new Map(), element_to_site: new Map(), element_to_space: new Map(),
    },
  };
  const result: ServerParseResult = {
    cache_key: 'mm-server', metadata: { schema_version: 'IFC4', length_unit_scale: 0.001 },
    stats: { total_time_ms: 1, parse_time_ms: 1, geometry_time_ms: 0, total_vertices: 0, total_triangles: 0 },
  };
  return convertServerDataModel(dataModel, result, { size: 1 }, []);
}

describe('Export-dialog IFCX confirmation (#16117)', () => {
  for (const changesOnly of [false, true]) {
    it(`asks on ${changesOnly ? 'refused georef with wall edit (changes-only)' : 'unequal factors (full)'} with translated prompt on a fresh session; Cancel writes nothing`, async () => {
      clearAskCatalogue();
      assert.equal(englishMessage('exportWarning.ask.sizesTitle'), undefined);
      seed([fixtureStepModel('A', await parseStep(encoder.encode(OTHER)), { schemaVersion: 'IFC5' })]);
      act(() => {
        const s = useViewerStore.getState();
        if (changesOnly) {
          s.setProperty('A', 50, 'Pset_WallCommon', 'TypeName', 'Edited wall');
          s.setGeorefFields('A', 'projectedCRS', [{ field: 'name', value: 'LV95' }]);
          s.setGeorefFields('A', 'mapConversion', [{ field: 'eastings', value: 1 }, { field: 'northings', value: 2 }, { field: 'orthogonalHeight', value: 3 }]);
        } else {
          s.setGeorefFields('A', 'projectedCRS', [{ field: 'name', value: 'EPSG:2056' }]);
          s.setGeorefFields('A', 'mapConversion', [
            { field: 'eastings', value: 2600000 }, { field: 'northings', value: 1200000 }, { field: 'orthogonalHeight', value: 400 },
            { field: 'factorX', value: 1 }, { field: 'factorY', value: 2 }, { field: 'factorZ', value: 1 },
          ]);
        }
      });
      render(<><ExportDialog surface="ribbon" initialChangesOnly={changesOnly} /><ConfirmDialogHost /></>);
      click(button('Export IFC'));
      click(button('Export'));
      await waitFor(() => !!question() || downloadedNames().length > 0, 'IFCX prompt');
      assert.ok(question(), 'IFCX lost georeferencing must ask');
      assert.deepEqual(downloadedNames(), []);
      assert.match(question()!.textContent ?? '', /^Export with wrong sizes or positions\?In the exported file:/);
      click(button('Cancel', question()!));
      await waitFor(() => !question() && !jobs().length && !button('Export').disabled, 'cancel');
      assert.deepEqual(downloadedNames(), []);

      click(button('Export'));
      await waitFor(() => !!question(), 'retry');
      click(button('Export anyway', question()!));
      await waitFor(() => downloadedNames().length === 1, 'confirmed IFCX');
      const parsed = await parseIfcx(await blobs[0].arrayBuffer());
      assert.equal(parsed.georeferencing, undefined);
      if (changesOnly) assert.match(await blobs[0].text(), /Edited wall/);
    });
  }

  it('asks on server-backed non-unit length scale (values title) and stays silent on notCarried and ordinary hello-wall.ifc', async () => {
    clearAskCatalogue();
    const serverStore = makeServerMmModel();
    seed([fixtureStepModel('srv', serverStore, { schemaVersion: 'IFC5' })]);
    render(<><ExportDialog surface="ribbon" /><ConfirmDialogHost /></>);
    click(button('Export IFC'));
    click(button('Export'));
    await waitFor(() => !!question() || downloadedNames().length > 0, 'server unit prompt');
    assert.ok(question(), 'server length unit note must ask');
    assert.match(question()!.textContent ?? '', /^Export with wrong values\?In the exported file:.*single values/);
    click(button('Cancel', question()!));
    await waitFor(() => !question() && !jobs().length && !button('Export').disabled, 'cancel');
    assert.deepEqual(downloadedNames(), []);
    click(button('Export'));
    await waitFor(() => !!question(), 'retry');
    click(button('Export anyway', question()!));
    await waitFor(() => downloadedNames().length === 1, 'server IFCX download');
    assert.doesNotMatch(shell(), /single values/);

    // Non-triggering controls: notCarried (descriptive CRS metadata) and ordinary hello-wall.ifc.
    cleanup(); clearDownloads(); blobs.length = 0; useActivityJournal.setState({ jobs: [] });
    seed([fixtureStepModel('wall', await parseStep(await fileBytes(HELLO_WALL)), { schemaVersion: 'IFC5' })]);
    act(() => {
      const s = useViewerStore.getState();
      s.setGeorefFields('wall', 'projectedCRS', [{ field: 'name', value: 'EPSG:2056' }, { field: 'description', value: 'Swiss grid' }]);
      s.setGeorefFields('wall', 'mapConversion', [{ field: 'eastings', value: 2600000 }, { field: 'northings', value: 1200000 }, { field: 'orthogonalHeight', value: 400 }]);
    });
    render(<><ExportDialog surface="ribbon" /><ConfirmDialogHost /></>);
    click(button('Export IFC'));
    click(button('Export'));
    await waitFor(() => downloadedNames().length === 1 || !!question(), 'notCarried export');
    assert.equal(question(), null, 'notCarried must not ask');
    assert.match(shell(), /description, datums/);
  });
});

describe('Cesium ion mixed refusal and ordinary upload (#16117)', () => {
  it('hard-refuses mixed non-unit + unit warnings without asking, and uploads an ordinary georeferenced model silently', async () => {
    const bytes = await fileBytes(HELLO_WALL);
    const store = await parseStep(bytes);
    seed([fixtureStepModel('wall', store, { schemaVersion: 'IFC4' })]);
    act(() => {
      const s = useViewerStore.getState();
      s.setGeorefFields('wall', 'projectedCRS', [{ field: 'name', value: 'EPSG:2056' }, { field: 'mapUnit', value: 'METRE' }]);
      s.setGeorefFields('wall', 'mapConversion', [{ field: 'eastings', value: 2600000 }, { field: 'northings', value: 1200000 }, { field: 'orthogonalHeight', value: 400 }]);
      s.setProperty('wall', WALL_ID, 'Pset_New', 'Checked', 'yes', PropertyValueType.Label);
    });
    const sent: IonUploadInput[] = [];
    render(<><CesiumIonExportDialog surface="ribbon" upload={async (input) => { sent.push(input); return { assetId: 12 }; }} /><ConfirmDialogHost /></>);
    click(button('Upload to Cesium ion'));
    typeInto(document.querySelector<HTMLInputElement>('#ion-token')!, 'test-token');
    click(button('Upload'));
    await waitFor(() => (sent.length === 1 && /Submitted for tiling/.test(shell())) || !!question(), 'ordinary ion upload');
    assert.equal(question(), null);
    const parsed = await new IfcParser().parseColumnar(sent[0].bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
    assert.ok(parsed.properties.getForEntity(WALL_ID).some((ps) => ps.name === 'Pset_New'));

    // Mixed non-unit (georefMapUnit) + unit (unwrittenUnit) must still hard-refuse with zero uploads.
    act(() => {
      const s = useViewerStore.getState();
      s.setGeorefField('wall', 'projectedCRS', 'mapUnit', 'VENDOR UNIT');
      s.getMutationView('wall')!.setProperty(WALL_ID, 'Pset_New', 'Width', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    });
    click(button('Upload'));
    await waitFor(() => /nothing was uploaded/i.test(shell()) || !!question(), 'mixed refusal');
    assert.equal(question(), null);
    assert.equal(sent.length, 1);
  });
});

function stubCityJson(referenceSystem: string | null = 'https://www.opengis.net/def/crs/EPSG/0/2056', warnings: string[] = []): CityJsonEngine {
  return {
    exportCityJson: async (_bytes, options) => ({
      text: options?.sequence
        ? `${JSON.stringify({ type: 'CityJSON', version: '2.0', metadata: referenceSystem ? { referenceSystem } : {} })}\n${JSON.stringify({ type: 'CityJSONFeature', id: 'b1', CityObjects: {} })}`
        : JSON.stringify({ type: 'CityJSON', version: '2.0', metadata: referenceSystem ? { referenceSystem } : {}, CityObjects: { b1: { type: 'Building' } } }),
      referenceSystem,
      warnings,
      buildings: 1,
      cityObjects: 1,
      vertices: 3,
    }),
    cityJsonRefusalReason: () => null,
  };
}

describe('CityJSON and CityJSONSeq confirmation (#16117)', () => {
  for (const sequence of [false, true]) {
    it(`${sequence ? 'CityJSONSeq' : 'CityJSON'}: asks on map-unit and property-unit warnings, cancels cleanly, and preserves converter warnings`, async () => {
      mock.method(cityJsonEngine, 'load', async () => stubCityJson('https://www.opengis.net/def/crs/EPSG/0/2056', ['Converter note']));
      const bytes = await fileBytes(HELLO_WALL);
      const store = await parseStep(bytes);
      seed([fixtureStepModel('m', store, { name: 'wall.ifc', sourceFile: new File([new Uint8Array(bytes)], 'wall.ifc'), schemaVersion: 'IFC4' })]);
      act(() => {
        const s = useViewerStore.getState();
        s.setGeorefFields('m', 'projectedCRS', [{ field: 'name', value: 'EPSG:2056' }, { field: 'mapUnit', value: 'VENDOR UNIT' }]);
        s.setGeorefFields('m', 'mapConversion', [{ field: 'eastings', value: 1 }, { field: 'northings', value: 2 }, { field: 'orthogonalHeight', value: 3 }]);
        s.getMutationView('m')!.setProperty(WALL_ID, 'Pset_New', 'Width', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
      });
      render(<><CityJsonExportDialog surface="ribbon" /><ConfirmDialogHost /></>);
      click(button('Export CityJSON'));
      if (sequence) {
        click(document.querySelector('#cityjson-format')!);
        await advance(5);
        click([...document.querySelectorAll('[role="option"]')].find((n) => n.textContent?.includes('CityJSONSeq'))!);
        await advance(5);
      }
      click(button('Export'));
      await waitFor(() => !!question() || downloadedNames().length > 0, 'CityJSON prompt');
      assert.ok(question(), 'CityJSON must ask before downloading');
      assert.deepEqual(downloadedNames(), []);
      const lines = [...question()!.querySelectorAll('li')].map((li) => li.textContent ?? '');
      assert.ok(lines.some((l) => /VENDOR UNIT/.test(l)) && lines.some((l) => /furlong/.test(l)), lines.join(' | '));
      press(question()!, 'Escape');
      await waitFor(() => !question() && !jobs().length && !button('Export').disabled, 'Escape');
      assert.deepEqual(downloadedNames(), []);

      click(button('Export'));
      await waitFor(() => !!question(), 'retry');
      click(button('Export anyway', question()!));
      await waitFor(() => downloadedNames().length === 1, 'CityJSON download');
      assert.equal(downloadedNames()[0], sequence ? 'wall.city.jsonl' : 'wall.city.json');
      assert.doesNotMatch(shell(), /VENDOR UNIT|furlong/);
      assert.match(shell(), /Converter note/);
    });
  }

  for (const [from, to] of [[2, 1], [1, 2]] as const) {
    it(`CityJSON captures georef factors before engine load (race ${from} -> ${to})`, async () => {
      let swapped = false;
      mock.method(cityJsonEngine, 'load', async () => {
        swapped = true;
        useViewerStore.setState({ georefMutations: new Map([['m', { mapConversion: { eastings: 5, factorX: to, factorY: to, factorZ: to } }]]) });
        return stubCityJson();
      });
      const bytes = await fileBytes(BUILDING_URL);
      const store = await parseStep(bytes);
      seed([fixtureStepModel('m', store, { name: 'building.ifc', sourceFile: new File([new Uint8Array(bytes)], 'building.ifc'), schemaVersion: 'IFC4' })]);
      act(() => useViewerStore.setState({ georefMutations: new Map([['m', { mapConversion: { eastings: 5, factorX: from, factorY: from, factorZ: from } }]]) }));
      render(<><CityJsonExportDialog surface="ribbon" /><ConfirmDialogHost /></>);
      click(button('Export CityJSON'));
      click(button('Export'));
      await waitFor(() => !!question() || downloadedNames().length > 0, 'race outcome');
      assert.equal(swapped, true);
      assert.equal(!!question(), from !== 1);
      if (question()) { click(button('Cancel', question()!)); await waitFor(() => !question(), 'close'); }
    });
  }

  it('CityJSON asks on converter georef fallback with translated prompt on a fresh session, and stays silent on local models', async () => {
    clearAskCatalogue();
    assert.equal(englishMessage('exportWarning.ask.sizesTitle'), undefined);
    mock.method(cityJsonEngine, 'load', async () => stubCityJson(null, ['CRS unsupported']));
    const bBytes = await fileBytes(BUILDING_URL);
    seed([fixtureStepModel('b', await parseStep(bBytes), { name: 'building.ifc', sourceFile: new File([new Uint8Array(bBytes)], 'building.ifc'), schemaVersion: 'IFC4' })]);
    render(<><CityJsonExportDialog surface="ribbon" /><ConfirmDialogHost /></>);
    click(button('Export CityJSON'));
    click(button('Export'));
    await waitFor(() => !!question() || downloadedNames().length > 0, 'fallback prompt');
    assert.ok(question(), 'georeferenced model falling back to local coordinates must ask');
    assert.match(question()!.textContent ?? '', /^Export with wrong sizes or positions\?In the exported file:/);
    click(button('Cancel', question()!));
    await waitFor(() => !question() && !jobs().length, 'close');

    // Ordinary local-only model -> no question, downloads with converter notice.
    cleanup(); clearDownloads(); blobs.length = 0; mock.restoreAll(); useActivityJournal.setState({ jobs: [] });
    mock.method(cityJsonEngine, 'load', async () => stubCityJson(null, ['Model is not georeferenced']));
    const hBytes = await fileBytes(HELLO_WALL);
    seed([fixtureStepModel('h', await parseStep(hBytes), { name: 'hello.ifc', sourceFile: new File([new Uint8Array(hBytes)], 'hello.ifc'), schemaVersion: 'IFC4' })]);
    render(<><CityJsonExportDialog surface="ribbon" /><ConfirmDialogHost /></>);
    click(button('Export CityJSON'));
    click(button('Export'));
    await waitFor(() => downloadedNames().length === 1 || !!question(), 'local export');
    assert.equal(question(), null);
    assert.match(shell(), /Model is not georeferenced/);
  });

  it('CityJSON asks on store-less georeferenced STEP rejected by converter and stays silent on store-less local STEP', async () => {
    clearAskCatalogue();
    mock.method(cityJsonEngine, 'load', async () => stubCityJson(null, ['CRS unsupported']));
    const bBytes = await fileBytes(BUILDING_URL);
    seed([fixtureStepModel('b', null, { name: 'building.ifc', sourceFile: new File([new Uint8Array(bBytes)], 'building.ifc'), schemaVersion: 'IFC4' })]);
    render(<><CityJsonExportDialog surface="ribbon" /><ConfirmDialogHost /></>);
    click(button('Export CityJSON'));
    click(button('Export'));
    await waitFor(() => !!question() || downloadedNames().length > 0, 'store-less georef fallback prompt');
    assert.ok(question(), 'store-less georeferenced STEP falling back to local coordinates must ask');
    assert.match(question()!.textContent ?? '', /^Export with wrong sizes or positions\?In the exported file:/);
    click(button('Cancel', question()!));
    await waitFor(() => !question() && !jobs().length && !button('Export').disabled, 'cancel store-less');
    assert.deepEqual(downloadedNames(), []);
    click(button('Export'));
    await waitFor(() => !!question(), 'retry store-less');
    click(button('Export anyway', question()!));
    await waitFor(() => downloadedNames().length === 1, 'confirmed store-less download');
    assert.deepEqual(downloadedNames(), ['building.city.json']);

    // Store-less genuinely local STEP -> no question, downloads with converter notice.
    cleanup(); clearDownloads(); blobs.length = 0; mock.restoreAll(); useActivityJournal.setState({ jobs: [] });
    mock.method(cityJsonEngine, 'load', async () => stubCityJson(null, ['Model is not georeferenced']));
    const hBytes = await fileBytes(HELLO_WALL);
    seed([fixtureStepModel('h', null, { name: 'hello.ifc', sourceFile: new File([new Uint8Array(hBytes)], 'hello.ifc'), schemaVersion: 'IFC4' })]);
    render(<><CityJsonExportDialog surface="ribbon" /><ConfirmDialogHost /></>);
    click(button('Export CityJSON'));
    click(button('Export'));
    await waitFor(() => downloadedNames().length === 1 || !!question(), 'store-less local export');
    assert.equal(question(), null);
    assert.deepEqual(downloadedNames(), ['hello.city.json']);
    assert.match(shell(), /Model is not georeferenced/);
  });
});
