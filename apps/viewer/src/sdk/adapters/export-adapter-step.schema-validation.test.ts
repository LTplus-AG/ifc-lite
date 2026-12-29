/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '../../store/index.js';
import { fixtureModel, fixtureModels } from '../../test/store-fixture.js';
import { createStepExportMethod } from './export-adapter-step.js';
import type { StoreApi } from './types.js';

const HELLO_WALL_URL = new URL('../../../public/samples/hello-wall.ifc', import.meta.url);
const MODEL_ID = 'wall-model';

const PLAIN_IFC4_STEP = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');",
  "FILE_NAME('plain4.ifc','2026-01-01T00:00:00',('A'),('O'),'App','System','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  '#1=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);',
  "#2=IFCPROJECT('0proj40000000000000000',#1,'PlainProj',$,$,$,$,$,$);",
  "#3=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'PlainWall',$,$,$,$,$,.STANDARD.);",
  'ENDSEC;',
  'END-ISO-10303-21;',
  '',
].join('\n');

const IFC2X3_TC1_STEP = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('m2x3.ifc','2026-01-01T00:00:00',('A'),('O'),'App','System','');",
  "FILE_SCHEMA(('IFC2X3_TC1'));",
  'ENDSEC;',
  'DATA;',
  '#1=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);',
  "#2=IFCPROJECT('0proj2x300000000000000',#1,'Proj',$,$,$,$,$,$);",
  "#3=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall2x3',$,$,$,$,$);",
  'ENDSEC;',
  'END-ISO-10303-21;',
  '',
].join('\n');

const DRAFT_4X4_STEP = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');",
  "FILE_NAME('draft.ifc','2026-01-01T00:00:00',('A'),('O'),'App','System','');",
  "FILE_SCHEMA(('IFC4X4_DEV_20250101'));",
  'ENDSEC;',
  'DATA;',
  '#1=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);',
  "#2=IFCPROJECT('0proj4x400000000000000',#1,'DraftProj',$,$,$,$,$,$);",
  "#3=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'DraftWall',$,$,$,$,$,.STANDARD.);",
  'ENDSEC;',
  'END-ISO-10303-21;',
  '',
].join('\n');

const INVALID_STRING_SCHEMAS = [
  'BOGUS_SCHEMA',
  '',
  '   ',
  '\t\n',
  'IFC4FOO',
  'IFC4_BOGUS',
  'IFC4_ADD2_TC1_GARBAGE',
  'IFCX',
  'IFC4X4_DEV_20250101',
  'ıfc4',
] as const;

const NON_STRING_SCHEMAS: readonly unknown[] = [
  null,
  42,
  true,
  false,
  {},
  ['IFC4'],
];

const NON_STRING_SCHEMA_ERROR =
  /export\.ifc: second argument must be \{ schema\?: a supported STEP family or revision/;

async function parseStepBytes(bytes: Uint8Array): Promise<IfcDataStore> {
  const copy = Uint8Array.from(bytes);
  return new IfcParser().parseColumnar(copy.buffer, { disableWorkerScan: true });
}

async function parseHelloWall(): Promise<IfcDataStore> {
  return parseStepBytes(readFileSync(HELLO_WALL_URL));
}

async function parseStepText(step: string): Promise<IfcDataStore> {
  return parseStepBytes(new TextEncoder().encode(step));
}

function decodeStep(out: string | Uint8Array): string {
  return typeof out === 'string' ? out : new TextDecoder().decode(out);
}

function schemaLine(out: string | Uint8Array): string {
  return decodeStep(out).split('\n').find((line) => line.startsWith('FILE_SCHEMA(')) ?? '';
}

function wallRefsFor(dataStore: IfcDataStore, modelId = MODEL_ID): Array<{ modelId: string; expressId: number }> {
  const wallIds = [
    ...(dataStore.entityIndex.byType.get('IFCWALL') ?? []),
    ...(dataStore.entityIndex.byType.get('IFCWALLSTANDARDCASE') ?? []),
  ];
  assert.ok(wallIds.length > 0, 'parsed model must contain at least one IfcWall');
  return wallIds.map((expressId) => ({ modelId, expressId }));
}

function seedModel(dataStore: IfcDataStore, mutationView?: MutablePropertyView): void {
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel(MODEL_ID), ifcDataStore: dataStore }),
    ...(mutationView ? { mutationViews: new Map([[MODEL_ID, mutationView]]) } : {}),
  });
}

function createObservedStepExport() {
  let getStateCalls = 0;
  let getWriterCalls = 0;
  let storeChanges = 0;

  const unsubscribe = useViewerStore.subscribe(() => {
    storeChanges += 1;
  });

  const store: StoreApi = {
    getState: () => {
      getStateCalls += 1;
      return useViewerStore.getState();
    },
    subscribe: (listener) => useViewerStore.subscribe(listener),
  };

  const ifc = createStepExportMethod(store, () => {
    getWriterCalls += 1;
    return StepExporter;
  });

  return {
    ifc,
    get getStateCalls() {
      return getStateCalls;
    },
    get getWriterCalls() {
      return getWriterCalls;
    },
    get storeChanges() {
      return storeChanges;
    },
    resetCounts() {
      getStateCalls = 0;
      getWriterCalls = 0;
      storeChanges = 0;
    },
    dispose() {
      unsubscribe();
    },
  };
}

afterEach(() => {
  useViewerStore.getState().resetViewerState();
});

describe('createStepExportMethod target schema validation', () => {
  it('refuses invalid and blank string schemas before reading store or writer with no side effects', async () => {
    const dataStore = await parseHelloWall();
    const refs = wallRefsFor(dataStore);
    const mutationView = new MutablePropertyView(dataStore.properties || null, MODEL_ID);
    mutationView.setProperty(refs[0].expressId, 'Pset_ViewerSchemaTest', 'Marker', 'PendingEditBeforeRefusal', PropertyValueType.String);
    seedModel(dataStore, mutationView);

    const observed = createObservedStepExport();
    try {
      for (const bad of INVALID_STRING_SCHEMAS) {
        assert.throws(
          () => observed.ifc(undefined, { schema: bad }),
          /unsupported target schema/,
          `full export should reject invalid/blank schema ${JSON.stringify(bad)}`,
        );
        assert.throws(
          () => observed.ifc(refs, { schema: bad, filename: 'out.ifc', includeMutations: false, visibleOnly: true }),
          /unsupported target schema/,
          `filtered export should reject invalid/blank schema ${JSON.stringify(bad)}`,
        );
      }

      assert.equal(observed.getStateCalls, 0, 'invalid/blank schema refusal must not read viewer store');
      assert.equal(observed.getWriterCalls, 0, 'invalid/blank schema refusal must not acquire StepExporter');
      assert.equal(observed.storeChanges, 0, 'invalid/blank schema refusal must not mutate viewer store');
      assert.equal(mutationView.getMutations().length, 1, 'pending mutation must remain untouched after refusals');
      assert.equal(useViewerStore.getState().activeModelId, MODEL_ID);

      // Confirm the model and pending mutation still export cleanly afterwards.
      const after = decodeStep(observed.ifc(refs, { schema: 'IFC4X3_ADD2' }));
      assert.equal(schemaLine(after), "FILE_SCHEMA(('IFC4X3_ADD2'));");
      assert.ok(after.includes('PendingEditBeforeRefusal'), 'pending mutation must survive prior schema refusals');
      assert.ok(observed.getStateCalls >= 1, 'valid export should read store');
      assert.equal(observed.getWriterCalls, 1, 'valid export should acquire StepExporter once');
      assert.equal(observed.storeChanges, 0, 'export itself must not mutate viewer store');
    } finally {
      observed.dispose();
    }
  });

  it('refuses non-string schema options before reading store or writer with no side effects', async () => {
    const dataStore = await parseHelloWall();
    const refs = wallRefsFor(dataStore);
    seedModel(dataStore);

    const observed = createObservedStepExport();
    try {
      for (const bad of NON_STRING_SCHEMAS) {
        assert.throws(
          () => observed.ifc(undefined, { schema: bad }),
          NON_STRING_SCHEMA_ERROR,
          `full export should reject non-string schema ${String(bad)}`,
        );
        assert.throws(
          () => observed.ifc(refs, { schema: bad, filename: 'out.ifc' }),
          NON_STRING_SCHEMA_ERROR,
          `filtered export should reject non-string schema ${String(bad)}`,
        );
      }

      assert.equal(observed.getStateCalls, 0, 'non-string schema refusal must not read viewer store');
      assert.equal(observed.getWriterCalls, 0, 'non-string schema refusal must not acquire StepExporter');
      assert.equal(observed.storeChanges, 0, 'non-string schema refusal must not mutate viewer store');
      assert.equal(useViewerStore.getState().activeModelId, MODEL_ID);
    } finally {
      observed.dispose();
    }
  });

  it('exports valid target families and revision aliases on real parsed IFC4, IFC2X3, and draft models', async () => {
    const helloWall = await parseHelloWall();
    const wallRefs = wallRefsFor(helloWall);
    const mutationView = new MutablePropertyView(helloWall.properties || null, MODEL_ID);
    mutationView.setProperty(wallRefs[0].expressId, 'Pset_ViewerSchemaTest', 'Marker', 'ViewerRevisionEdit', PropertyValueType.String);
    seedModel(helloWall, mutationView);

    const observed = createObservedStepExport();
    try {
      // Implicit re-export preserves the source model's FILE_SCHEMA.
      const implicit = decodeStep(observed.ifc(undefined, undefined));
      assert.equal(schemaLine(implicit), "FILE_SCHEMA(('IFC4'));");
      assert.match(implicit, /IFCWALL(?:STANDARDCASE)?\(/);

      const emptyOpts = decodeStep(observed.ifc(undefined, {}));
      assert.equal(schemaLine(emptyOpts), "FILE_SCHEMA(('IFC4'));");

      const explicitUndefined = decodeStep(observed.ifc(undefined, { schema: undefined }));
      assert.equal(schemaLine(explicitUndefined), "FILE_SCHEMA(('IFC4'));");

      // Same-family revision aliases are accepted on IFC4 and preserve the source FILE_SCHEMA token.
      for (const sameFamilyTarget of ['IFC4', 'IFC4_ADD2_TC1', '  ifc4_add2_tc1  ', 'IFC4X1', 'IFC4X2_ADD1']) {
        observed.resetCounts();
        const out = decodeStep(observed.ifc(undefined, { schema: sameFamilyTarget }));
        assert.equal(
          schemaLine(out),
          "FILE_SCHEMA(('IFC4'));",
          `same-family target ${JSON.stringify(sameFamilyTarget)} should succeed and preserve source FILE_SCHEMA`,
        );
        assert.match(out, /IFCWALL(?:STANDARDCASE)?\(/);
        assert.ok(observed.getStateCalls >= 1);
        assert.equal(observed.getWriterCalls, 1);
        assert.equal(observed.storeChanges, 0);
      }

      // Cross-family targets and revisions on hello-wall emit the normalized target FILE_SCHEMA token.
      const ifc4CrossFamilyTargets: ReadonlyArray<readonly [string, string]> = [
        ['IFC4X3', "FILE_SCHEMA(('IFC4X3_ADD2'));"],
        ['ifc4x3_add2', "FILE_SCHEMA(('IFC4X3_ADD2'));"],
        ['IFC5', "FILE_SCHEMA(('IFC5'));"],
      ];
      for (const [target, expectedHeader] of ifc4CrossFamilyTargets) {
        observed.resetCounts();
        const out = decodeStep(observed.ifc(undefined, { schema: target }));
        assert.equal(schemaLine(out), expectedHeader, `target ${JSON.stringify(target)} should emit ${expectedHeader}`);
        assert.match(out, /IFCWALL(?:STANDARDCASE)?\(/);
        assert.ok(observed.getStateCalls >= 1);
        assert.equal(observed.getWriterCalls, 1);
        assert.equal(observed.storeChanges, 0);
      }

      // Filtered subset export accepts valid revisions and respects includeMutations.
      const filteredNoMutations = decodeStep(
        observed.ifc(wallRefs, { schema: 'IFC4X3_ADD2', includeMutations: false }),
      );
      assert.equal(schemaLine(filteredNoMutations), "FILE_SCHEMA(('IFC4X3_ADD2'));");
      assert.match(filteredNoMutations, /IFCWALL(?:STANDARDCASE)?\(/);
      assert.ok(!filteredNoMutations.includes('ViewerRevisionEdit'));

      const filteredWithMutations = decodeStep(
        observed.ifc(wallRefs, { schema: 'IFC4X3_ADD2' }),
      );
      assert.equal(schemaLine(filteredWithMutations), "FILE_SCHEMA(('IFC4X3_ADD2'));");
      assert.ok(filteredWithMutations.includes('ViewerRevisionEdit'));

      // Real parsed IFC4 model without IFC4-only tessellated geometry downgrades to IFC2X3_TC1.
      const plainIfc4 = await parseStepText(PLAIN_IFC4_STEP);
      seedModel(plainIfc4);
      observed.resetCounts();
      const downgraded2x3 = decodeStep(observed.ifc(undefined, { schema: '  ifc2x3_tc1  ' }));
      assert.equal(schemaLine(downgraded2x3), "FILE_SCHEMA(('IFC2X3_TC1'));");
      assert.match(downgraded2x3, /IFCWALL\(/);
      assert.ok(observed.getStateCalls >= 1);
      assert.equal(observed.getWriterCalls, 1);
      assert.equal(observed.storeChanges, 0);

      // Real parsed IFC2X3_TC1 model preserves its revision implicitly and emits explicit IFC4/IFC4X3/IFC5 revisions.
      const ifc2x3Store = await parseStepText(IFC2X3_TC1_STEP);
      seedModel(ifc2x3Store);
      assert.equal(schemaLine(observed.ifc(undefined, undefined)), "FILE_SCHEMA(('IFC2X3_TC1'));");
      const ifc2x3UpgradeTargets: ReadonlyArray<readonly [string, string]> = [
        ['IFC4', "FILE_SCHEMA(('IFC4'));"],
        ['  ifc4_add2_tc1  ', "FILE_SCHEMA(('IFC4_ADD2_TC1'));"],
        ['IFC4X1', "FILE_SCHEMA(('IFC4X1'));"],
        ['IFC4X2_ADD1', "FILE_SCHEMA(('IFC4X2_ADD1'));"],
        ['IFC4X3', "FILE_SCHEMA(('IFC4X3_ADD2'));"],
        ['ifc4x3_add2', "FILE_SCHEMA(('IFC4X3_ADD2'));"],
        ['IFC5', "FILE_SCHEMA(('IFC5'));"],
      ];
      for (const [target, expectedHeader] of ifc2x3UpgradeTargets) {
        observed.resetCounts();
        const out = decodeStep(observed.ifc(undefined, { schema: target }));
        assert.equal(schemaLine(out), expectedHeader, `IFC2X3 upgrade to ${JSON.stringify(target)} should emit ${expectedHeader}`);
        assert.match(out, /IFCWALL\(/);
        assert.ok(observed.getStateCalls >= 1);
        assert.equal(observed.getWriterCalls, 1);
        assert.equal(observed.storeChanges, 0);
      }

      // Real parsed IFC 4.4 draft model preserves its draft header implicitly, rejects it explicitly, and accepts valid revisions.
      const draftStore = await parseStepText(DRAFT_4X4_STEP);
      seedModel(draftStore);
      assert.equal(schemaLine(observed.ifc(undefined, undefined)), "FILE_SCHEMA(('IFC4X4_DEV_20250101'));");
      assert.equal(schemaLine(observed.ifc(undefined, { schema: 'IFC4X3_ADD2' })), "FILE_SCHEMA(('IFC4X4_DEV_20250101'));");
      observed.resetCounts();
      assert.throws(() => observed.ifc(undefined, { schema: 'IFC4X4_DEV_20250101' }), /unsupported target schema/);
      assert.equal(observed.getStateCalls, 0);
      assert.equal(observed.getWriterCalls, 0);
      assert.equal(schemaLine(observed.ifc(undefined, { schema: 'IFC4_ADD2_TC1' })), "FILE_SCHEMA(('IFC4_ADD2_TC1'));");
    } finally {
      observed.dispose();
    }
  });
});
