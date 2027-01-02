/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unit coverage for the USD export source gate. The mutation-vs-raw routing is
 * `resolveEnergyExportMutationSource` (covered in `energy-export-source.test.ts`) and
 * the mounted dialogs are in `native-export-confirmation.test.tsx`. This
 * suite locks which models the USD exporter is offered — in particular that
 * `.ifcx` (USD-flavored JSON, a separate exporter) is excluded so it can never
 * be fed to the STEP-byte `exportUsd` and produce a silent empty stage.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter, exportWarnings } from '@/lib/export/step-export-runtime';
import { configuredView, fileBytes, HELLO_WALL, parseStep, WALL_ID } from '@/test/agent-tools-fixture';
import JSZip from 'jszip';
import { EMPTY_SOURCE_BYTES, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import type { FederatedModel } from '@/store/types.js';
import { isStepSourceModel, resolveStepExportSource, type StepExportModel } from './step-export-source.js';

/** Trivial but valid IFC4 file — just enough for `IfcParser.parseColumnar`. */
const MINIMAL_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;`;

async function parsedDataStore(): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(
    new TextEncoder().encode(MINIMAL_IFC).buffer as ArrayBuffer,
    { disableWorkerScan: true },
  );
}

function model(name: string | null): FederatedModel {
  return {
    id: 'm',
    name: name ?? 'unnamed',
    ifcDataStore: null,
    geometryResult: null,
    visible: true,
    collapsed: false,
    schemaVersion: 'IFC4',
    loadedAt: 1,
    fileSize: 3,
    sourceFile: name ? new File([new Uint8Array([1])], name) : undefined,
    idOffset: 0,
    maxExpressId: 0,
  };
}

describe('isStepSourceModel', () => {
  it('accepts STEP-backed IFC sources (.ifc, .ifczip), case-insensitively', () => {
    assert.equal(isStepSourceModel(model('building.ifc')), true);
    assert.equal(isStepSourceModel(model('site.IFC')), true);
    assert.equal(isStepSourceModel(model('archive.ifczip')), true);
    assert.equal(isStepSourceModel(model('archive.IfcZip')), true);
  });

  it('excludes .ifcx (USD-flavored JSON — a separate exporter, not a STEP source)', () => {
    assert.equal(isStepSourceModel(model('model.ifcx')), false);
  });

  it('excludes models with no source file (cache-restored) and non-IFC sources', () => {
    assert.equal(isStepSourceModel(model(null)), false);
    assert.equal(isStepSourceModel(model('scan.glb')), false);
    assert.equal(isStepSourceModel(model('cloud.las')), false);
  });
});

/**
 * `IfcDataStore.source` is a MANDATORY accessor (#2183, #2345): even the
 * "no source" state is an object (`EMPTY_SOURCE_BYTES`), never
 * null/undefined, so a plain `model.ifcDataStore?.source` truthiness check
 * is always true and can never fall through to step 3 (raw `sourceFile`
 * bytes). Only `byteLength` distinguishes "has usable bytes" from "does
 * not" — this suite locks that step 3 still fires for a genuinely
 * source-less store (server-parsed, synthetic) instead of silently handing
 * `exportUsd` zero bytes, which produces an empty USD stage with no error.
 */
describe('resolveStepExportSource without edits', () => {
  const RAW_FILE_BYTES = new Uint8Array([1, 2, 3, 4, 5]);
  const noMutationView = () => null;

  function usdModel(ifcDataStore: IfcDataStore | null): StepExportModel {
    return {
      id: 'm',
      name: 'building',
      sourceFile: new File([RAW_FILE_BYTES], 'building.ifc'),
      ifcDataStore,
      schemaVersion: 'IFC4',
    };
  }

  it('unwraps a store-less IFCZIP into STEP bytes for Rhino and USD (review finding 4)', async () => {
    const zip = new JSZip();
    zip.file('building.ifc', MINIMAL_IFC);
    const archive = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const source = usdModel(null);
    source.sourceFile = new File([new Uint8Array(archive).buffer], 'building.ifczip');
    assert.equal(isStepSourceModel({ ...model('building.ifczip'), sourceFile: source.sourceFile }), true);
    const { bytes } = await resolveStepExportSource(source, noMutationView);
    assert.equal(new TextDecoder().decode(bytes), MINIMAL_IFC);
    const parsed = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
    assert.equal(parsed.schemaVersion, 'IFC4');
  });

  it('falls back to the raw sourceFile bytes when ifcDataStore is null', async () => {
    const { bytes } = await resolveStepExportSource(usdModel(null), noMutationView);
    assert.deepEqual(bytes, RAW_FILE_BYTES);
  });

  it('falls back to the raw sourceFile bytes when the store has an EMPTY source (server-parsed / synthetic)', async () => {
    const parsed = await parsedDataStore();
    const store: IfcDataStore = { ...parsed, source: EMPTY_SOURCE_BYTES };
    const { bytes } = await resolveStepExportSource(usdModel(store), noMutationView);
    // RED (pre-fix): materialize()'d EMPTY_SOURCE_BYTES yields a zero-length
    // array here instead — a silent empty USD stage, not an error.
    assert.deepEqual(bytes, RAW_FILE_BYTES);
  });

  it('still prefers the parsed store bytes when the store DOES have real source (bounding control)', async () => {
    const store = await parsedDataStore();
    const { bytes } = await resolveStepExportSource(usdModel(store), noMutationView);
    assert.deepEqual(bytes, store.source.materialize());
    assert.ok(bytes.byteLength > 0);
  });
});

describe('resolveStepExportSource session georeferencing (#10660)', () => {
  it('does not write session georef edits into IFC2X3: the file bytes export unchanged, with a warning', async () => {
    const store = await parsedDataStore();
    const ifc2x3: StepExportModel = { id: 'm', name: 'b', sourceFile: new File([], 'b.ifc'), ifcDataStore: store, schemaVersion: 'IFC2X3' };
    const { bytes, warnings } = await resolveStepExportSource(ifc2x3, () => null, { mapConversion: { eastings: 1 } });
    assert.deepEqual(bytes, store.source.materialize());
    assert.match(warnings[0], /were not written/);
    assert.equal(warnings.length, 1);
  });
  it('an edit the exporter refuses (a new CRS with no position) still exports the file bytes and says why', async () => {
    const store = await parsedDataStore();
    const ifc4: StepExportModel = { id: 'm', name: 'b', sourceFile: new File([], 'b.ifc'), ifcDataStore: store, schemaVersion: 'IFC4' };
    const { bytes, warnings } = await resolveStepExportSource(ifc4, () => null, { projectedCRS: { name: 'EPSG:2056' } });
    assert.deepEqual(bytes, store.source.materialize());
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /were not written.*no position/);
  });
});

describe('STEP diagnostics follow the regenerated bytes (#16117)', () => {
  const placement = { projectedCRS: { name: 'EPSG:2056', mapUnit: 'VENDOR UNIT' },
    mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 } };
  for (const mode of ['mutation', 'placement and mutation', 'refused placement'] as const) {
    it(mode, async () => {
      const bytes = await fileBytes(HELLO_WALL);
      const store = await parseStep(bytes);
      const source: StepExportModel = { id: 'm', name: 'wall', ifcDataStore: store, schemaVersion: 'IFC4',
        sourceFile: new File([new Uint8Array(bytes)], 'wall.ifc') };
      const view = configuredView(store, source.id);
      const untouched = await resolveStepExportSource(source, () => view);
      assert.deepEqual(untouched, { bytes, warnings: [], shownWarnings: [] });
      for (const [name, unit] of [['Width', 'furlong'], ['Height', 'cubit']] as const) {
        view.setProperty(WALL_ID, 'Pset_New', name, 2, PropertyValueType.Real, unit, false, 'IFCLENGTHMEASURE');
      }
      const georefMutations = mode === 'placement and mutation' ? placement : undefined;
      const expected = new StepExporter(store, view).export({ schema: store.schemaVersion, georefMutations });
      const refused = mode === 'refused placement';
      const result = await resolveStepExportSource(source, () => view,
        refused ? { projectedCRS: { name: 'EPSG:2056' } } : georefMutations);
      assert.ok(expected.stats.warnings.length >= 2);
      if (refused) assert.match(result.warnings[0], /were not written.*no position/);
      assert.deepEqual(result.warnings.slice(Number(refused)), expected.stats.warnings);
      assert.deepEqual(result.shownWarnings.slice(Number(refused)), exportWarnings(expected.stats));
      assert.match(new TextDecoder().decode(result.bytes), /IFCLENGTHMEASURE\(2/);
    });
  }
});
