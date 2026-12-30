/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PropertyValueType } from '@ifc-lite/data';
import { IfcParser, extractProjectUnits, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView, replayPropertyMutation } from '@ifc-lite/mutations';
import { StepExporter, Ifc5Exporter, exportIfcxToStep } from '@ifc-lite/export';
import { parseModelChangeBatch } from '@ifc-lite/ai/artifacts';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { previewModelChanges } from '@/lib/actions/model-change-preview';
import { commitModelChanges, undoModelChanges } from '@/lib/actions/model-change-commit';
import { createMutateAdapter } from '@/sdk/adapters/mutate-adapter';
import { propertyDisplayValue } from './propertyDisplayValue';

const { Real, Integer, Label, Boolean: Bool } = PropertyValueType;
const WALL = 10;
const WALL_GUID = '1xScRe4drECQ4DMSqUjd6d';
const PSET = 'Pset_Custom';

const STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('panel-unit.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0xScRe4drECQ4DMSqUjd6d',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#5=IFCBUILDING('0xScRe4drECQ4DMSqUjd6e',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#6=IFCBUILDINGSTOREY('0xScRe4drECQ4DMSqUjd6f',$,'Level 0',$,$,$,$,$,.ELEMENT.,0.);
#7=IFCRELAGGREGATES('0xScRe4drECQ4DMSqUjd6g',$,$,$,#1,(#5));
#8=IFCRELAGGREGATES('0xScRe4drECQ4DMSqUjd6h',$,$,$,#5,(#6));
#9=IFCRELCONTAINEDINSPATIALSTRUCTURE('0xScRe4drECQ4DMSqUjd6i',$,$,$,(#10),#6);
#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCWALL('${WALL_GUID}',$,'Wall-1',$,$,$,$,$,.STANDARD.);
#20=IFCPROPERTYSET('2xScRe4drECQ4DMSqUjd6d',$,'Pset_Custom',$,(#21));
#21=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(42.),#31);
#22=IFCRELDEFINESBYPROPERTIES('3xScRe4drECQ4DMSqUjd6d',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;

const originalState = useViewerStore.getState();
afterEach(() => useViewerStore.setState(originalState));

function widthLine(stepText: string): string {
  const line = stepText.split('\n').find((l) => l.includes("IFCPROPERTYSINGLEVALUE('Width'"));
  assert.ok(line, `Width line missing in:\n${stepText}`);
  return line;
}

async function openModel() {
  const bytes = new TextEncoder().encode(STEP);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const units = extractProjectUnits(store.source, store.entityIndex);
  const view = new MutablePropertyView(store.properties, 'A');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  return { store, units, view };
}

describe('property panel and viewer callers after type/kind change and whole-number edits (#14996)', () => {
  it('shows 45 mm on whole-number edit, 5 kg on length->mass, 5 mm on same kind, plain value on Label/Boolean/explicit IFCINTEGER, and 42 mm on undo', async () => {
    const { units, view } = await openModel();
    const shown = () => {
      const prop = view.getForEntity(WALL).flatMap((s) => s.properties).find((p) => p.name === 'Width');
      assert.ok(prop);
      return propertyDisplayValue(prop, units, {});
    };

    assert.equal(shown().full, '42 mm');

    // Whole-number edit (Integer, no dataType) keeps mm.
    const wholeNum = view.setProperty(WALL, PSET, 'Width', 45, Integer);
    assert.equal(shown().full, '45 mm');
    replayPropertyMutation(view, wholeNum, 'undo', true);
    assert.equal(shown().full, '42 mm');

    // Same measure kind retains mm.
    const sameKind = view.setProperty(WALL, PSET, 'Width', 5, Real, undefined, false, 'IFCPOSITIVELENGTHMEASURE');
    assert.equal(shown().full, '5 mm');
    replayPropertyMutation(view, sameKind, 'undo', true);
    assert.equal(shown().full, '42 mm');

    // Length -> Mass drops mm and renders in project mass unit (kg), never "5 mm".
    const toMass = view.setProperty(WALL, PSET, 'Width', 5, Real, undefined, false, 'IFCMASSMEASURE');
    assert.equal(shown().full, '5 kg');
    replayPropertyMutation(view, toMass, 'undo', true);
    assert.equal(shown().full, '42 mm');

    // Turning a number into text, boolean, or explicit IFCINTEGER drops mm and stale IFCLENGTHMEASURE.
    const toLabel = view.setProperty(WALL, PSET, 'Width', 'wide', Label);
    assert.equal(shown().full, 'wide');
    replayPropertyMutation(view, toLabel, 'undo', true);

    const toBool = view.setProperty(WALL, PSET, 'Width', true, Bool);
    assert.equal(shown().unit, null);
    replayPropertyMutation(view, toBool, 'undo', true);

    const toExplicitInt = view.setProperty(WALL, PSET, 'Width', 5, Integer, undefined, false, 'IFCINTEGER');
    assert.equal(shown().full, '5');
    replayPropertyMutation(view, toExplicitInt, 'undo', true);
    assert.equal(shown().full, '42 mm');
  });

  it('assistant commitModelChanges and viewer SDK adapter keep 45 mm and IFCLENGTHMEASURE(45.),#31 across panel, STEP, IFCX, and undo', async () => {
    const { store, units, view } = await openModel();
    const models = new Map([['A', { ...fixtureModel('A'), ifcDataStore: store }]]);
    const views = new Map([['A', view]]);
    useViewerStore.setState({
      models,
      activeModelId: 'A',
      ifcDataStore: store,
      mutationViews: views,
      undoStacks: new Map(),
      redoStacks: new Map(),
      mutationBatchTags: new Map(),
      dirtyModels: new Set(),
      editEnabled: true,
      collabRole: null,
      collabRoomId: null,
      mutationVersion: 0,
    });

    const panelText = () => {
      const prop = view.getForEntity(WALL).flatMap((s) => s.properties).find((p) => p.name === 'Width');
      assert.ok(prop);
      return propertyDisplayValue(prop, units, {}).full;
    };

    // 1. Assistant change (commitModelChanges passes propertyType(45) === Integer, no dataType).
    const batch = parseModelChangeBatch(JSON.stringify({
      version: 1,
      kind: 'model.changes',
      title: 'Update width',
      changes: [{ op: 'property.set', target: { globalId: WALL_GUID }, pset: PSET, name: 'Width', expected: 42, value: 45 }],
    }));
    const preview = previewModelChanges(useViewerStore.getState(), batch);
    assert.equal(preview.rows[0].status, 'ready');
    const committed = commitModelChanges(useViewerStore, preview, new Set([0]), 'assistant-test');
    assert.equal(committed.ok, true);

    assert.equal(panelText(), '45 mm');
    const step = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content);
    assert.match(widthLine(step), /IFCLENGTHMEASURE\(45\.?\),#31\);/);

    const ifcx = new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false, includeGeometry: false, applyMutations: true, preserveStep: true });
    const doc = JSON.parse(ifcx.content) as { data: Array<{ attributes?: Record<string, unknown> }> };
    assert.deepEqual(
      doc.data.find((n) => n.attributes?.['bsi::ifc::v5a::Pset_Custom::Width'])?.attributes?.['bsi::ifc::v5a::Pset_Custom::Width'],
      { type: 'IfcLengthMeasure', value: 0.045, unit: 'm' },
    );
    const roundtripped = new TextDecoder().decode(exportIfcxToStep(ifcx.content).content);
    assert.match(widthLine(roundtripped), /IFCLENGTHMEASURE\(45\.?\),#31\);/);

    // Undo restores 42 mm and IFCLENGTHMEASURE(42.),#31.
    const undone = undoModelChanges(useViewerStore, committed.receipt);
    assert.equal(undone.ok, true);
    assert.equal(panelText(), '42 mm');

    // 2. Viewer SDK adapter (createMutateAdapter passes propertyValueTypeOf(45) === Integer, no dataType).
    const adapter = createMutateAdapter(useViewerStore);
    adapter.setProperty({ modelId: 'A', expressId: WALL }, PSET, 'Width', 45);
    assert.equal(panelText(), '45 mm');
    const sdkStep = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content);
    assert.match(widthLine(sdkStep), /IFCLENGTHMEASURE\(45\.?\),#31\);/);
  });
});
