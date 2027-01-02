/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #16117: confirmation gates for Anonymized IFC, export-dialog IFCX, Cesium ion and CityJSON. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act } from 'react';
import { PropertyValueType } from '@ifc-lite/data';
import { parseIfcx } from '@ifc-lite/ifcx';
import { extractGeoreferencingOnDemand, extractPropertiesOnDemand, IfcParser } from '@ifc-lite/parser';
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
import { initializeIonExportWasm } from './CesiumIonExportDialog.wasm.test-support';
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
  for (const key of ['exportWarning.ask.sizesTitle', 'exportWarning.ask.valuesTitle', 'exportWarning.ask.intro', 'exportWarning.ask.undo', 'exportWarning.ofModel', 'exportWarning.cityJson.localFallback'] as const) {
    delete englishCatalogue[key];
  }
}

function stepFixture(body: string, schema = 'IFC4'): Uint8Array {
  return encoder.encode(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;`);
}

function button(label: string, root: ParentNode = document): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  assert.ok(found, `button "${label}"`);
  return found;
}

function resetSubCase(): void {
  cleanup(); clearDownloads(); blobs.length = 0; mock.restoreAll(); useActivityJournal.setState({ jobs: [] });
}

beforeEach(() => {
  clearDownloads(); blobs.length = 0;
  URL.createObjectURL = (blob: Blob) => { blobs.push(blob); return createObjectURL(blob); };
});
afterEach(() => { resetSubCase(); URL.createObjectURL = createObjectURL; act(() => useViewerStore.setState(initial, true)); });

const TWO_ROOTS_IFC = stepFixture([
  "#1=IFCPROJECT('0Proj00000000000000001',$,'Secret Project',$,$,$,$,$,$);",
  '#10=IFCCARTESIANPOINT((10.,0.,0.));', '#11=IFCAXIS2PLACEMENT3D(#10,$,$);', '#12=IFCLOCALPLACEMENT($,#11);',
  '#20=IFCCARTESIANPOINT((20.,5.,0.));', '#21=IFCAXIS2PLACEMENT3D(#20,$,$);', '#22=IFCLOCALPLACEMENT($,#21);',
  "#50=IFCWALL('0WallA0000000000000001',$,'Secret Wall A',$,$,#12,$,$,.SOLIDWALL.);",
  "#51=IFCWALL('0WallB0000000000000002',$,'Secret Wall B',$,$,#22,$,$,.SOLIDWALL.);",
].join('\n'));

describe('Anonymized IFC confirmation (#16117)', () => {
  it('asks when two independent roots move to origin: Cancel/Escape write nothing, Export anyway scrubs and writes once', async () => {
    seed([fixtureStepModel('m', await parseStep(TWO_ROOTS_IFC), { schemaVersion: 'IFC4', idOffset: 0 })]);
    act(() => useViewerStore.setState({ selectedEntity: { modelId: 'm', expressId: 50 }, selectedEntityIds: new Set([50, 51]), anonymizedExportRequested: true }));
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
    assert.equal((await blobs[0].text()).includes('Secret Wall A'), false);
    assert.doesNotMatch(shell(), /relative to one another are lost/);

    // Turning root placement repositioning off removes the hazard: downloads without asking.
    click(document.querySelector('#anon-toggle-rootPlacementPosition')!);
    await advance(5);
    click(button('Export .ifc'));
    await waitFor(() => downloadedNames().length === 2, 'unzeroed download');
    assert.equal(question(), null);
  });

  it('ordinary single-root hello-wall.ifc exports without asking', async () => {
    seed([fixtureStepModel('m', await parseStep(await fileBytes(HELLO_WALL)), { schemaVersion: 'IFC4', idOffset: 0 })]);
    act(() => useViewerStore.setState({ selectedEntity: { modelId: 'm', expressId: WALL_ID }, selectedEntityIds: new Set([WALL_ID]), anonymizedExportRequested: true }));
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
    propertySets: new Map(), classifications: [], materials: [], documents: [],
    quantitySets: new Map([[40, { qset_id: 40, qset_name: 'Qto_WallBaseQuantities', quantities: [{ quantity_name: 'Height', quantity_value: 3000, quantity_type: 'length' }] }]]),
    relationships: [
      { rel_type: 'IFCRELAGGREGATES', relating_id: 1, related_id: 2 },
      { rel_type: 'IFCRELCONTAINEDINSPATIALSTRUCTURE', relating_id: 2, related_id: 10 },
      { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 40, related_id: 10 },
    ],
    spatialHierarchy: {
      nodes: [
        { entity_id: 1, parent_id: 0, level: 0, path: 'Server Project', type_name: 'IFCPROJECT', name: 'Server Project', children_ids: [2], element_ids: [] },
        { entity_id: 2, parent_id: 1, level: 1, path: 'Server Project/Level 1', type_name: 'IFCBUILDINGSTOREY', name: 'Level 1', elevation: 3.0, children_ids: [], element_ids: [10] },
      ],
      project_id: 1, element_to_storey: new Map([[10, 2]]), element_to_building: new Map(), element_to_site: new Map(), element_to_space: new Map(),
    },
  };
  return convertServerDataModel(dataModel, { cache_key: 'mm-server', metadata: { schema_version: 'IFC4', length_unit_scale: 0.001 },
    stats: { total_time_ms: 1, parse_time_ms: 1, geometry_time_ms: 0, total_vertices: 0, total_triangles: 0 } } satisfies ServerParseResult, { size: 1 }, []);
}

const openAndExportIfc = (changesOnly?: boolean) => { render(<><ExportDialog surface="ribbon" initialChangesOnly={changesOnly} /><ConfirmDialogHost /></>); click(button('Export IFC')); click(button('Export')); };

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
          s.setGeorefFields('A', 'mapConversion', [{ field: 'eastings', value: 2600000 }, { field: 'northings', value: 1200000 }, { field: 'orthogonalHeight', value: 400 }, { field: 'factorX', value: 1 }, { field: 'factorY', value: 2 }, { field: 'factorZ', value: 1 }]);
        }
      });
      openAndExportIfc(changesOnly);
      await waitFor(() => !!question() || downloadedNames().length > 0, 'IFCX prompt');
      assert.ok(question(), 'IFCX lost georeferencing must ask');
      assert.deepEqual(downloadedNames(), []);
      assert.match(question()!.textContent ?? '', /^Export with wrong sizes or positions\?In the exported file:/);
      click(button('Cancel', question()!));
      await waitFor(() => !question() && !jobs().length && !button('Export').disabled, 'cancel');
      assert.deepEqual(downloadedNames(), []);

      click(button('Export')); await waitFor(() => !!question(), 'retry');
      click(button('Export anyway', question()!));
      await waitFor(() => downloadedNames().length === 1, 'confirmed IFCX');
      assert.equal((await parseIfcx(await blobs[0].arrayBuffer())).georeferencing, undefined);
      if (changesOnly) assert.match(await blobs[0].text(), /Edited wall/);
    });
  }

  it('asks on server-backed non-unit length scale (values title) and stays silent on notCarried and ordinary hello-wall.ifc', async () => {
    clearAskCatalogue();
    seed([fixtureStepModel('srv', makeServerMmModel(), { schemaVersion: 'IFC5' })]);
    openAndExportIfc();
    await waitFor(() => !!question() || downloadedNames().length > 0, 'server unit prompt');
    assert.ok(question(), 'server length unit note must ask');
    assert.match(question()!.textContent ?? '', /^Export with wrong values\?In the exported file:.*single values/);
    click(button('Cancel', question()!));
    await waitFor(() => !question() && !jobs().length && !button('Export').disabled, 'cancel');
    assert.deepEqual(downloadedNames(), []);
    click(button('Export')); await waitFor(() => !!question(), 'retry');
    click(button('Export anyway', question()!));
    await waitFor(() => downloadedNames().length === 1, 'server IFCX download');
    assert.doesNotMatch(shell(), /single values/);

    resetSubCase();
    seed([fixtureStepModel('wall', await parseStep(await fileBytes(HELLO_WALL)), { schemaVersion: 'IFC5' })]);
    act(() => {
      const s = useViewerStore.getState();
      s.setGeorefFields('wall', 'projectedCRS', [{ field: 'name', value: 'EPSG:2056' }, { field: 'description', value: 'Swiss grid' }]);
      s.setGeorefFields('wall', 'mapConversion', [{ field: 'eastings', value: 2600000 }, { field: 'northings', value: 1200000 }, { field: 'orthogonalHeight', value: 400 }]);
    });
    openAndExportIfc();
    await waitFor(() => downloadedNames().length === 1 || !!question(), 'notCarried export');
    assert.equal(question(), null, 'notCarried must not ask');
    assert.match(shell(), /description, datums/);
  });
});

describe('Cesium ion mixed refusal and ordinary upload (#16117)', () => {
  before(initializeIonExportWasm);
  it('hard-refuses mixed non-unit + unit warnings without asking, and uploads an ordinary georeferenced model silently', async () => {
    seed([fixtureStepModel('wall', await parseStep(await fileBytes(HELLO_WALL)), { schemaVersion: 'IFC4' })]);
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
    assert.ok(extractPropertiesOnDemand(parsed, WALL_ID).some((ps) => ps.name === 'Pset_New'));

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
      referenceSystem, warnings, buildings: 1, cityObjects: 1, vertices: 3,
    }),
    cityJsonRefusalReason: () => null,
  };
}

async function openAndExportCityJson(sequence = false): Promise<void> {
  render(<><CityJsonExportDialog surface="ribbon" /><ConfirmDialogHost /></>);
  click(button('Export CityJSON'));
  if (sequence) {
    click(document.querySelector('#cityjson-format')!);
    await advance(5);
    click([...document.querySelectorAll('[role="option"]')].find((n) => n.textContent?.includes('CityJSONSeq'))!);
    await advance(5);
  }
  click(button('Export'));
}

describe('CityJSON and CityJSONSeq confirmation (#16117)', () => {
  for (const sequence of [false, true]) {
    it(`${sequence ? 'CityJSONSeq' : 'CityJSON'}: asks on map-unit and property-unit warnings, cancels cleanly, and preserves converter warnings`, async () => {
      mock.method(cityJsonEngine, 'load', async () => stubCityJson('https://www.opengis.net/def/crs/EPSG/0/2056', ['Converter note']));
      const bytes = await fileBytes(HELLO_WALL);
      seed([fixtureStepModel('m', await parseStep(bytes), { name: 'wall.ifc', sourceFile: new File([new Uint8Array(bytes)], 'wall.ifc'), schemaVersion: 'IFC4' })]);
      act(() => {
        const s = useViewerStore.getState();
        s.setGeorefFields('m', 'projectedCRS', [{ field: 'name', value: 'EPSG:2056' }, { field: 'mapUnit', value: 'VENDOR UNIT' }]);
        s.setGeorefFields('m', 'mapConversion', [{ field: 'eastings', value: 1 }, { field: 'northings', value: 2 }, { field: 'orthogonalHeight', value: 3 }]);
        s.getMutationView('m')!.setProperty(WALL_ID, 'Pset_New', 'Width', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
      });
      await openAndExportCityJson(sequence);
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
      seed([fixtureStepModel('m', await parseStep(bytes), { name: 'building.ifc', sourceFile: new File([new Uint8Array(bytes)], 'building.ifc'), schemaVersion: 'IFC4' })]);
      act(() => useViewerStore.setState({ georefMutations: new Map([['m', { mapConversion: { eastings: 5, factorX: from, factorY: from, factorZ: from } }]]) }));
      await openAndExportCityJson();
      await waitFor(() => !!question() || downloadedNames().length > 0, 'race outcome');
      assert.equal(swapped, true);
      assert.equal(!!question(), from !== 1);
      if (question()) { click(button('Cancel', question()!)); await waitFor(() => !question(), 'close'); }
    });
  }

  it('CityJSON asks on converter georef fallback with fallback-specific warning on a fresh session, and stays silent on local models', async () => {
    clearAskCatalogue();
    assert.equal(englishMessage('exportWarning.ask.sizesTitle'), undefined);
    assert.equal(englishMessage('exportWarning.cityJson.localFallback'), undefined);
    mock.method(cityJsonEngine, 'load', async () => stubCityJson(null, ['CRS unsupported']));
    const bBytes = await fileBytes(BUILDING_URL);
    seed([fixtureStepModel('b', await parseStep(bBytes), { name: 'building.ifc', sourceFile: new File([new Uint8Array(bBytes)], 'building.ifc'), schemaVersion: 'IFC4' })]);
    await openAndExportCityJson();
    await waitFor(() => !!question() || downloadedNames().length > 0, 'fallback prompt');
    assert.ok(question(), 'georeferenced model falling back to local coordinates must ask');
    assert.match(question()!.textContent ?? '', /^Export with wrong sizes or positions\?In the exported file:.*georeferencing could not be preserved in CityJSON/);
    assert.doesNotMatch(question()!.textContent ?? '', /This model has no georeferencing/);
    click(button('Cancel', question()!));
    await waitFor(() => !question() && !jobs().length, 'close');

    resetSubCase();
    mock.method(cityJsonEngine, 'load', async () => stubCityJson(null, ['Model is not georeferenced']));
    const hBytes = await fileBytes(HELLO_WALL);
    seed([fixtureStepModel('h', await parseStep(hBytes), { name: 'hello.ifc', sourceFile: new File([new Uint8Array(hBytes)], 'hello.ifc'), schemaVersion: 'IFC4' })]);
    await openAndExportCityJson();
    await waitFor(() => downloadedNames().length === 1 || !!question(), 'local export');
    assert.equal(question(), null);
    assert.match(shell(), /Model is not georeferenced/);
  });

  it('CityJSON uses STEP-aware georef detection on store-less files without false positives (#16117)', async () => {
    const georefCases: ReadonlyArray<readonly [string, Uint8Array, 'IFC4' | 'IFC2X3' | 'IFC4X3']> = [
      ['building.ifc', await fileBytes(BUILDING_URL), 'IFC4'],
      ['site-only.ifc', stepFixture("#1=IFCPROJECT('0Proj00000000000000001',$,'P',$,$,$,$,$,$);\n#2=IFCSITE('0Site00000000000000001',$,'S',$,$,$,$,$,.ELEMENT.,(47,22,0),(8,32,0),400.,$,$);"), 'IFC4'],
      ['epset-geo.ifc', stepFixture("#1=IFCPROJECT('0Proj00000000000000001',$,'P',$,$,$,$,$,$);\n#50=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCPLANEANGLEMEASURE(8.5),$);\n#51=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCPLANEANGLEMEASURE(47.3),$);\n#52=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(400.),$);\n#53=IFCPROPERTYSET('0Pset00000000000000053',$,'ePSet_RigidOperation',$,(#50,#51,#52));\n#55=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:4326'),$);\n#56=IFCPROPERTYSET('0Pset00000000000000056',$,'ePSet_GeographicCRS',$,(#55));", 'IFC2X3'), 'IFC2X3'],
      ['commented-crs.ifc', stepFixture("#1=IFCPROJECT('0Proj00000000000000001',$,'P',$,$,$,$,$,$);\n#35=/* CRS */IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);"), 'IFC4'],
      // Intentionally multi-project to exercise owning-project plane-angle unit resolution (#14634).
      ['multi-project-angle.ifc', stepFixture("#1=IFCPROJECT('0Proj10000000000000001',$,'P1',$,$,$,$,(#10),#11);\n#8=IFCCARTESIANPOINT((0.,0.,0.));\n#9=IFCAXIS2PLACEMENT3D(#8,$,$);\n#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);\n#11=IFCUNITASSIGNMENT((#12));\n#12=IFCCONVERSIONBASEDUNIT(#13,.PLANEANGLEUNIT.,'BAD',#14);\n#13=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n#14=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.),#22);\n#2=IFCPROJECT('0Proj20000000000000002',$,'P2',$,$,$,$,(#20),#21);\n#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);\n#21=IFCUNITASSIGNMENT((#22));\n#22=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n#30=IFCGEOGRAPHICCRS('',$,$,$,$,$);\n#31=IFCRIGIDOPERATION(#20,#30,IFCPLANEANGLEMEASURE(0.15),IFCPLANEANGLEMEASURE(0.82),400.);", 'IFC4X3'), 'IFC4X3'],
      ['repeated-id-crs.ifc', stepFixture("#1=IFCPROJECT('0Proj00000000000000001',$,'P',$,$,$,$,$,$);\n#30=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n#31=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n#30=IFCPROJECTEDCRS('',$,$,$,$,$,$);"), 'IFC4'],
    ];
    for (const [name, bytes, schemaVersion] of georefCases) {
      resetSubCase(); clearAskCatalogue();
      if (name === 'multi-project-angle.ifc' || name === 'repeated-id-crs.ifc') assert.equal(extractGeoreferencingOnDemand(await parseStep(bytes))?.hasGeoreference, true);
      mock.method(cityJsonEngine, 'load', async () => stubCityJson(null, ['CRS unsupported']));
      seed([fixtureStepModel('b', null, { name, sourceFile: new File([new Uint8Array(bytes)], name), schemaVersion })]);
      await openAndExportCityJson();
      await waitFor(() => !!question() || downloadedNames().length > 0, `${name} fallback prompt`);
      assert.ok(question(), `${name} must ask before falling back to local coordinates`);
      assert.match(question()!.textContent ?? '', /^Export with wrong sizes or positions\?In the exported file:.*georeferencing could not be preserved in CityJSON/);
      assert.doesNotMatch(question()!.textContent ?? '', /This model has no georeferencing/);
      click(button('Cancel', question()!));
      await waitFor(() => !question() && !jobs().length && !button('Export').disabled, `${name} cancel`);
      assert.deepEqual(downloadedNames(), []);
      if (name === 'building.ifc') {
        click(button('Export'));
        await waitFor(() => !!question(), 'retry store-less');
        click(button('Export anyway', question()!));
        await waitFor(() => downloadedNames().length === 1, 'confirmed store-less download');
        assert.deepEqual(downloadedNames(), ['building.city.json']);
      }
    }

    const localCases: ReadonlyArray<readonly [string, Uint8Array, 'IFC4' | 'IFC4X3']> = [
      ['hello.ifc', await fileBytes(HELLO_WALL), 'IFC4'],
      ['decoy.ifc', stepFixture("#1=IFCPROJECT('0Proj00000000000000001',$,'Local',$,$,$,$,$,$);\n/* #35=IFCMAPCONVERSION(#20,#30,2600000.,1200000.,400.,1.,0.,1.); */\n#60=IFCWALL('0Wall00000000000000060',$,'=IFCPROJECTEDCRS(',$,'ePSet_MapConversion',$,$,$,$);\n#61=IFCPROPERTYSET('0Pset00000000000000061',$,'Pset_WallCommon','ePSet_MapConversion',());"), 'IFC4'],
      ['context-angle.ifc', stepFixture("#1=IFCPROJECT('0Proj00000000000000001',$,'P',$,$,$,$,(#10),#11);\n#8=IFCCARTESIANPOINT((0.,0.,0.));\n#9=IFCAXIS2PLACEMENT3D(#8,$,$);\n#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);\n#11=IFCUNITASSIGNMENT((#12));\n#12=IFCCONTEXTDEPENDENTUNIT(#13,.PLANEANGLEUNIT.,'CUSTOM_ANGLE');\n#13=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n#30=IFCGEOGRAPHICCRS('',$,$,$,$,$);\n#31=IFCRIGIDOPERATION(#10,#30,IFCPLANEANGLEMEASURE(0.15),IFCPLANEANGLEMEASURE(0.82),400.);", 'IFC4X3'), 'IFC4X3'],
    ];
    for (const [name, bytes, schemaVersion] of localCases) {
      resetSubCase();
      if (name === 'context-angle.ifc') assert.equal(Boolean(extractGeoreferencingOnDemand(await parseStep(bytes))?.hasGeoreference), false);
      mock.method(cityJsonEngine, 'load', async () => stubCityJson(null, ['Model is not georeferenced']));
      seed([fixtureStepModel('h', null, { name, sourceFile: new File([new Uint8Array(bytes)], name), schemaVersion })]);
      await openAndExportCityJson();
      await waitFor(() => downloadedNames().length === 1 || !!question(), `${name} local export`);
      assert.equal(question(), null, `${name} must not trigger a false confirmation`);
      assert.deepEqual(downloadedNames(), [name.replace(/\.ifc$/, '.city.json')]);
      assert.match(shell(), /Model is not georeferenced/);
    }
  });
});
