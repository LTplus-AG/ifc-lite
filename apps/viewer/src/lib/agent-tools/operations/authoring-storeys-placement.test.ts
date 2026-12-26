/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Red tests for #15348 Part 2 through the real viewer agent tools
 * (`storeys.read` and `storeys.topConstraint` in `authoring-storeys.ts`).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { NEXT_STOREY_ABOVE, planStoreyLevelEdit, readStoreyInventory, readTopAttachment, summarizeStoreys } from '@ifc-lite/create';
import { createBimContext } from '@ifc-lite/sdk';
import { useViewerStore } from '@/store';
import { storeyAttachmentDisplay } from '@/lib/actions/storey-attachment-display';
import { reviewStoreyInsertion } from '@/components/viewer/model/storeys/insert-storey';
import { previewStoreyLevel, revertStoreyPreview } from '@/lib/storeys/storey-preview';
import { storeyRefusal } from '@/lib/storeys/storey-text';
import { LocalBackend } from '@/sdk/local-backend';
import { loadStoreyAdapter } from '@/sdk/adapters/store-adapter-storey';
import { createMainViewerToolHost } from '../main-viewer-host';
import { dispatchMainViewerTool, type AgentToolResult } from '../main-viewer-dispatch';
import { viewerOperation } from './registry';
import { resetFeaturesForTest } from '@/lib/features';

const MODEL_ID = 'storey-order-m1';

const STEP = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('storeys.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#3),#4);",
  '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#4=IFCUNITASSIGNMENT((#2));',
  '#5=IFCCARTESIANPOINT((0.,0.,0.));',
  '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  '#7=IFCLOCALPLACEMENT($,#6);',
  "#8=IFCSITE('0000000000000000000002',$,'Site',$,$,#7,$,$,.ELEMENT.,$,$,$,$,$);",
  '#10=IFCCARTESIANPOINT((0.,0.,400.));',
  '#11=IFCAXIS2PLACEMENT3D(#10,$,$);',
  '#12=IFCLOCALPLACEMENT(#7,#11);',
  "#13=IFCBUILDING('0000000000000000000003',$,'Bldg',$,$,#12,$,$,.ELEMENT.,$,$,$);",
  '#20=IFCCARTESIANPOINT((0.,0.,0.));',
  '#21=IFCAXIS2PLACEMENT3D(#20,$,$);',
  '#22=IFCLOCALPLACEMENT(#12,#21);',
  "#41=IFCBUILDINGSTOREY('0000000000000000000041',$,'Ground',$,$,#22,$,$,.ELEMENT.,10.);",
  '#30=IFCCARTESIANPOINT((0.,0.,3.5));',
  '#31=IFCAXIS2PLACEMENT3D(#30,$,$);',
  '#32=IFCLOCALPLACEMENT(#12,#31);',
  "#42=IFCBUILDINGSTOREY('0000000000000000000042',$,'Upper',$,$,#32,$,$,.ELEMENT.,2.);",
  "#14=IFCRELAGGREGATES('0000000000000000000004',$,$,$,#1,(#8));",
  "#15=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#8,(#13));",
  "#16=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#13,(#41,#42));",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

async function seedHost(stepText = STEP) {
  resetFeaturesForTest();
  await loadStoreyAdapter();
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(stepText).buffer as ArrayBuffer, { disableWorkerScan: true });
  const coord: CoordinateInfo = {
    originShift: { x: 0, y: 0, z: 0 },
    originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
    shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
    hasLargeCoordinates: false,
  };
  useViewerStore.setState({
    models: new Map([[MODEL_ID, {
      id: MODEL_ID,
      name: 'storeys.ifc',
      ifcDataStore: store,
      geometryResult: { meshes: [], totalTriangles: 0, totalVertices: 0, coordinateInfo: coord },
      visible: true,
      collapsed: false,
      schemaVersion: 'IFC4',
      loadedAt: 0,
      fileSize: stepText.length,
      idOffset: 0,
      maxExpressId: 1000,
    }]]),
    mutationViews: new Map(),
    storeEditors: new Map(),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    editEnabled: true,
  });
  const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
  const invoke = (id: string, input: unknown = {}, write = true) => dispatchMainViewerTool(
    host,
    write ? 'viewer_operation_execute' : 'viewer_operation_inspect',
    { ...(viewerOperation(id).needs === 'model' ? { model_id: MODEL_ID } : {}), operation_id: id, input },
    { canEdit: () => true },
  );
  return { invoke };
}

function answer<T>(result: AgentToolResult): T {
  assert.equal(result.isError, false, result.text);
  return JSON.parse((result.structured as { result: { native_json: string } }).result.native_json) as T;
}

describe('agent storey tools placement order (#15348 Part 2 red proofs)', () => {
  it('storeys.read reports placed order and height (Upper above Ground, 3.5 m)', async () => {
    const { invoke } = await seedHost();
    const listed = answer<Array<{ expressId: number; Name: string; height: number | null }>>(
      await invoke('storeys.read', {}, false),
    );
    assert.deepEqual(
      listed.map((r) => [r.Name, r.height]),
      [['Upper', null], ['Ground', 3.5]],
    );
  });

  it('storeys.topConstraint(storey: Upper) accepts Upper physically above Ground', async () => {
    const { invoke } = await seedHost();
    const added = useViewerStore.getState().addWall(MODEL_ID, 41, { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 2.5 });
    assert.ok('expressId' in added, 'error' in added ? added.error : '');
    const res = await invoke('storeys.topConstraint', {
      express_id: added.expressId,
      constraint_json: JSON.stringify({ kind: 'storey', storeyId: 42 }),
    });
    assert.equal(res.isError, false, `expected Upper (#42) to be accepted: ${res.text}`);
  });

  it('storeys.topConstraint(storeyAbove) attaches Ground wall to Upper and resizes it to 3.5 m', async () => {
    const { invoke } = await seedHost();
    const added = useViewerStore.getState().addWall(MODEL_ID, 41, { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 2.5 });
    assert.ok('expressId' in added, 'error' in added ? added.error : '');
    answer(await invoke('storeys.topConstraint', {
      express_id: added.expressId,
      constraint_json: JSON.stringify({ kind: 'storeyAbove' }),
    }));
    const s = useViewerStore.getState();
    const inv = readStoreyInventory(s.models.get(MODEL_ID)!.ifcDataStore!, s.mutationViews.get(MODEL_ID)!);
    assert.equal(readTopAttachment(inv, added.expressId)?.targetStoreyId, 42);
    assert.ok(Math.abs((s.readWallEndpoints(MODEL_ID, added.expressId)?.height ?? 0) - 3.5) < 1e-6);

    // Inspector display resolves NextStoreyAbove / relative target to Upper while keeping its label Elevation (+2.00 m).
    const display = storeyAttachmentDisplay(s, MODEL_ID, added.expressId, NEXT_STOREY_ABOVE);
    assert.equal(display?.from, 'Upper');
    assert.ok(display?.text.includes('Upper'), `expected Upper in display text: ${display?.text}`);
  });

  it('reviewStoreyInsertion picks physical lower storey and renumbers storeys above by placement', async () => {
    const renamedStep = STEP.replace("'Ground'", "'Level 1'").replace("'Upper'", "'Level 2'");
    await seedHost(renamedStep);
    // Insert below Level 2 (#42) -> must pick physical lower storey Level 1 (#41) and renumber Level 2 -> Level 3.
    const plan = reviewStoreyInsertion(MODEL_ID, 42, (i) => `Level ${i}`, 'below');
    assert.ok(plan, 'expected insertion review below Level 2');
    assert.equal(plan.params.referenceStoreyId, 41);
    assert.equal(plan.params.Name, 'Level 2');
    assert.deepEqual(plan.renames, [{ id: 42, Name: 'Level 3' }]);
  });

  it('buried preview cancel on 3-storey swapped Elevation restores Middle before Roof cleanly', async () => {
    const swappedStep = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
      "FILE_NAME('storeys.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#3),#4);",
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
      '#4=IFCUNITASSIGNMENT((#2));',
      '#5=IFCCARTESIANPOINT((0.,0.,0.));',
      '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
      '#7=IFCLOCALPLACEMENT($,#6);',
      "#8=IFCSITE('0000000000000000000002',$,'Site',$,$,#7,$,$,.ELEMENT.,$,$,$,$,$);",
      '#10=IFCCARTESIANPOINT((0.,0.,0.));',
      '#11=IFCAXIS2PLACEMENT3D(#10,$,$);',
      '#12=IFCLOCALPLACEMENT(#7,#11);',
      "#13=IFCBUILDING('0000000000000000000003',$,'Bldg',$,$,#12,$,$,.ELEMENT.,$,$,$);",
      '#20=IFCCARTESIANPOINT((0.,0.,0.));',
      '#21=IFCAXIS2PLACEMENT3D(#20,$,$);',
      '#22=IFCLOCALPLACEMENT(#12,#21);',
      "#41=IFCBUILDINGSTOREY('0000000000000000000041',$,'Ground',$,$,#22,$,$,.ELEMENT.,0.);",
      '#30=IFCCARTESIANPOINT((0.,0.,3.));',
      '#31=IFCAXIS2PLACEMENT3D(#30,$,$);',
      '#32=IFCLOCALPLACEMENT(#12,#31);',
      "#42=IFCBUILDINGSTOREY('0000000000000000000042',$,'Middle',$,$,#32,$,$,.ELEMENT.,6.);",
      '#35=IFCCARTESIANPOINT((0.,0.,6.));',
      '#36=IFCAXIS2PLACEMENT3D(#35,$,$);',
      '#37=IFCLOCALPLACEMENT(#12,#36);',
      "#43=IFCBUILDINGSTOREY('0000000000000000000043',$,'Roof',$,$,#37,$,$,.ELEMENT.,3.);",
      "#14=IFCRELAGGREGATES('0000000000000000000004',$,$,$,#1,(#8));",
      "#15=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#8,(#13));",
      "#16=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#13,(#41,#42,#43));",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    await seedHost(swappedStep);
    const preview = previewStoreyLevel(useViewerStore, MODEL_ID, { kind: 'floorHeight', storeyId: 41, Height: 8 });
    assert.equal(preview.applied, true);
    // Bury the preview with an unrelated wall add, then cancel.
    const w = useViewerStore.getState().addWall(MODEL_ID, 41, { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 2.5 });
    assert.ok('expressId' in w, 'error' in w ? w.error : '');
    assert.equal(revertStoreyPreview(useViewerStore), null, 'buried preview cancel must restore Middle before Roof');
    const s = useViewerStore.getState();
    const rows = summarizeStoreys(readStoreyInventory(s.models.get(MODEL_ID)!.ifcDataStore!, s.mutationViews.get(MODEL_ID)!));
    assert.deepEqual(rows.map((r) => [r.Name, r.height]), [['Roof', null], ['Middle', 3], ['Ground', 3]]);
  });

  it('buried preview cancel on placeholder-Z building restores cleanly without refusal', async () => {
    const placeholderStep = STEP
      .replace('#30=IFCCARTESIANPOINT((0.,0.,3.5));', '#30=IFCCARTESIANPOINT((0.,0.,0.));')
      .replace("'Ground',$,$,#22,$,$,.ELEMENT.,10.", "'L0',$,$,#22,$,$,.ELEMENT.,0.")
      .replace("'Upper',$,$,#32,$,$,.ELEMENT.,2.", "'L1',$,$,#32,$,$,.ELEMENT.,3.");
    await seedHost(placeholderStep);
    const preview = previewStoreyLevel(useViewerStore, MODEL_ID, { kind: 'floorHeight', storeyId: 41, Height: 3.5 });
    assert.equal(preview.applied, true);
    const w = useViewerStore.getState().addWall(MODEL_ID, 41, { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 2.5 });
    assert.ok('expressId' in w, 'error' in w ? w.error : '');
    assert.equal(revertStoreyPreview(useViewerStore), null, 'placeholder-Z buried preview cancel must succeed');
    const s = useViewerStore.getState();
    const rows = summarizeStoreys(readStoreyInventory(s.models.get(MODEL_ID)!.ifcDataStore!, s.mutationViews.get(MODEL_ID)!));
    assert.deepEqual(rows.map((r) => [r.Name, r.elevation, r.height]), [['L1', 3, null], ['L0', 0, 3]]);
  });

  it('partial collapsed-pair split refusal preserves its message in storeyRefusal rather than empty spacing template', async () => {
    const partialStep = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
      "FILE_NAME('partial.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#3),#4);",
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
      '#4=IFCUNITASSIGNMENT((#2));',
      '#5=IFCCARTESIANPOINT((0.,0.,0.));',
      '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
      '#7=IFCLOCALPLACEMENT($,#6);',
      "#8=IFCSITE('0000000000000000000002',$,'Site',$,$,#7,$,$,.ELEMENT.,$,$,$,$,$);",
      "#13=IFCBUILDING('0000000000000000000003',$,'Bldg',$,$,#7,$,$,.ELEMENT.,$,$,$);",
      '#20=IFCCARTESIANPOINT((0.,0.,0.));',
      '#21=IFCAXIS2PLACEMENT3D(#20,$,$);',
      '#22=IFCLOCALPLACEMENT(#7,#21);',
      "#41=IFCBUILDINGSTOREY('0000000000000000000041',$,'L0',$,$,#22,$,$,.ELEMENT.,0.);",
      '#30=IFCCARTESIANPOINT((0.,0.,3.));',
      '#31=IFCAXIS2PLACEMENT3D(#30,$,$);',
      '#32=IFCLOCALPLACEMENT(#7,#31);',
      "#42=IFCBUILDINGSTOREY('0000000000000000000042',$,'L1_Str',$,$,#32,$,$,.ELEMENT.,3.);",
      '#33=IFCLOCALPLACEMENT(#7,#31);',
      "#43=IFCBUILDINGSTOREY('0000000000000000000043',$,'L1_Fin',$,$,#33,$,$,.ELEMENT.,3.05);",
      '#35=IFCCARTESIANPOINT((0.,0.,6.));',
      '#36=IFCAXIS2PLACEMENT3D(#35,$,$);',
      '#37=IFCLOCALPLACEMENT(#7,#36);',
      "#44=IFCBUILDINGSTOREY('0000000000000000000044',$,'L2',$,$,#37,$,$,.ELEMENT.,6.);",
      "#14=IFCRELAGGREGATES('0000000000000000000004',$,$,$,#1,(#8));",
      "#15=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#8,(#13));",
      "#16=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#13,(#41,#42,#43,#44));",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    await seedHost(partialStep);
    const s = useViewerStore.getState();
    const store = s.models.get(MODEL_ID)!.ifcDataStore!;
    const view = s.mutationViews.get(MODEL_ID) ?? new MutablePropertyView(store.properties, MODEL_ID);
    const inv = readStoreyInventory(store, view);
    const plan = planStoreyLevelEdit(inv, { kind: 'floorHeight', storeyId: 42, Height: 0.10 });
    assert.equal(plan.refusals.length, 1);
    const formatted = storeyRefusal(plan.refusals[0]);
    assert.notEqual(formatted.message?.labelKey, 'storeyManager.refusal.spacing');
    assert.match(formatted.reason, /share one placement height/i);
  });
});
