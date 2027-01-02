/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `bim.store.removeWithParts` — recursive assembly/part removal with shared-part
 * retention, preview mode, cycle/spatial/contradiction refusals, compound
 * mutation recording, clean export, and remote/unsupported backend contracts (#16138).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IfcParser, buildTabularDataStore } from '@ifc-lite/parser';
import {
  EntityTableBuilder, PropertyTableBuilder, QuantityTableBuilder, RelationshipGraphBuilder, StringTable,
} from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { StoreEditor, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { createBimContext } from '../context.js';
import { BimHost } from '../host.js';
import { RemoteBackend } from '../transport/remote-backend.js';
import type { BimBackend, EntityRef, Transport } from '../types.js';
import { HeadlessBackend } from './backend.js';
import { openModel } from './session.js';

const bytes = (step: string): Uint8Array => new TextEncoder().encode(step);
const guid = (id: number): string => `'${String(id).padStart(22, '0')}'`;
const waitTick = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Extract every defined `#id` and every referenced `#id` (outside strings) from a STEP file. */
function danglingRefs(step: string): number[] {
  const dataIdx = step.indexOf('DATA;');
  const endIdx = step.indexOf('ENDSEC;', dataIdx);
  const body = step.slice(dataIdx + 5, endIdx);
  const defined = new Set<number>();
  const referenced = new Set<number>();
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    defined.add(Number(trimmed.slice(1, eq).trim()));
    const rhs = trimmed.slice(eq + 1);
    // Strip single-quoted STEP string literals before scanning `#N` refs.
    const noStrings = rhs.replace(/'(?:''|[^'])*'/g, "''");
    for (const match of noStrings.matchAll(/#(\d+)/g)) {
      referenced.add(Number(match[1]));
    }
  }
  return [...referenced].filter((id) => !defined.has(id));
}

function curtainWallIfc(extra = ''): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('cw.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,(#5),#6);
#2=IFCSITE(${guid(2)},$,'S',$,$,#3,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCLOCALPLACEMENT($,#4);
#4=IFCAXIS2PLACEMENT3D(#7,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#6=IFCUNITASSIGNMENT((#8));
#7=IFCCARTESIANPOINT((0.,0.,0.));
#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#9=IFCBUILDING(${guid(9)},$,'B',$,$,#3,$,$,.ELEMENT.,$,$,$);
#10=IFCBUILDINGSTOREY(${guid(10)},$,'L1',$,$,#3,$,$,.ELEMENT.,0.);
#11=IFCSPACE(${guid(11)},$,'Room 1',$,$,#3,$,$,.ELEMENT.,$,$);
#12=IFCRELAGGREGATES(${guid(12)},$,$,$,#1,(#2));
#13=IFCRELAGGREGATES(${guid(13)},$,$,$,#2,(#9));
#14=IFCRELAGGREGATES(${guid(14)},$,$,$,#9,(#10));
#15=IFCRELAGGREGATES(${guid(15)},$,$,$,#10,(#11));
#20=IFCCURTAINWALL(${guid(20)},$,'CW-1',$,$,#21,$,$,.NOTDEFINED.);
#21=IFCLOCALPLACEMENT(#3,#22);
#22=IFCAXIS2PLACEMENT3D(#23,$,$);
#23=IFCCARTESIANPOINT((1.,0.,0.));
#25=IFCCURTAINWALL(${guid(25)},$,'CW-2',$,$,#26,$,$,.NOTDEFINED.);
#26=IFCLOCALPLACEMENT(#3,#4);
#27=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(27)},$,$,$,(#20,#25),#10);
#100=IFCMEMBER(${guid(100)},$,'Mullion 1',$,$,#101,#104,$,.MULLION.);
#101=IFCLOCALPLACEMENT(#21,#102);
#102=IFCAXIS2PLACEMENT3D(#103,$,$);
#103=IFCCARTESIANPOINT((0.,0.,0.));
#104=IFCPRODUCTDEFINITIONSHAPE($,$,(#105));
#105=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#106));
#106=IFCEXTRUDEDAREASOLID($,#4,$,3.);
#110=IFCPLATE(${guid(110)},$,'Panel 1',$,$,#111,#114,$,.CURTAIN_PANEL.);
#111=IFCLOCALPLACEMENT(#21,#112);
#112=IFCAXIS2PLACEMENT3D(#113,$,$);
#113=IFCCARTESIANPOINT((1.,0.,0.));
#114=IFCPRODUCTDEFINITIONSHAPE($,$,(#115));
#115=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#116));
#116=IFCEXTRUDEDAREASOLID($,#4,$,3.);
#120=IFCMATERIAL('Aluminium');
#121=IFCMATERIALLAYER(#120,0.05,$);
#122=IFCMATERIALLAYERSET((#121),$);
#123=IFCMATERIALLAYERSETUSAGE(#122,.AXIS2.,.POSITIVE.,0.);
#124=IFCRELASSOCIATESMATERIAL(${guid(124)},$,$,$,(#100,#110),#123);
#30=IFCRELAGGREGATES(${guid(30)},$,$,$,#20,(#100,#110));
${extra}ENDSEC;
END-ISO-10303-21;
`;
}

function nestedStairIfc(): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('stair.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,(#5),$);
#2=IFCLOCALPLACEMENT($,#3);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#10=IFCBUILDINGSTOREY(${guid(10)},$,'L1',$,$,#2,$,$,.ELEMENT.,0.);
#11=IFCRELAGGREGATES(${guid(11)},$,$,$,#1,(#10));
#20=IFCSTAIR(${guid(20)},$,'Stair 1',$,$,#21,$,$,.STRAIGHT_RUN_STAIR.);
#21=IFCLOCALPLACEMENT(#2,#3);
#22=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(22)},$,$,$,(#20),#10);
#30=IFCSTAIRFLIGHT(${guid(30)},$,'Flight 1',$,$,#31,#32,$,$,$,$,$,$);
#31=IFCLOCALPLACEMENT(#21,#3);
#32=IFCPRODUCTDEFINITIONSHAPE($,$,(#33));
#33=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#34));
#34=IFCEXTRUDEDAREASOLID($,#3,$,3.);
#40=IFCRAILING(${guid(40)},$,'Railing 1',$,$,#41,$,$,.HANDRAIL.);
#41=IFCLOCALPLACEMENT(#21,#3);
#50=IFCMEMBER(${guid(50)},$,'Post 1',$,$,#51,#52,$,.POST.);
#51=IFCLOCALPLACEMENT(#41,#3);
#52=IFCPRODUCTDEFINITIONSHAPE($,$,(#53));
#53=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#54));
#54=IFCEXTRUDEDAREASOLID($,#3,$,1.);
#60=IFCOPENINGELEMENT(${guid(60)},$,'Opening',$,$,#61,#62,$,$);
#61=IFCLOCALPLACEMENT(#31,#3);
#62=IFCPRODUCTDEFINITIONSHAPE($,$,(#63));
#63=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#64));
#64=IFCEXTRUDEDAREASOLID($,#3,$,1.);
#65=IFCRELVOIDSELEMENT(${guid(65)},$,$,$,#30,#60);
#70=IFCDOOR(${guid(70)},$,'Door 1',$,$,#71,#72,$,$,$,$,$,$);
#71=IFCLOCALPLACEMENT(#61,#3);
#72=IFCPRODUCTDEFINITIONSHAPE($,$,(#73));
#73=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#74));
#74=IFCEXTRUDEDAREASOLID($,#3,$,2.);
#75=IFCRELFILLSELEMENT(${guid(75)},$,$,$,#60,#70);
#80=IFCRELAGGREGATES(${guid(80)},$,$,$,#20,(#30,#40));
#81=IFCRELNESTS(${guid(81)},$,$,$,#40,(#50));
ENDSEC;
END-ISO-10303-21;
`;
}

async function openBackend(step: string) {
  const buf = bytes(step);
  const store = await new IfcParser().parseColumnar(
    buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    { disableWorkerScan: true },
  );
  const backend = new HeadlessBackend(store, 'm.ifc', 'model');
  const bim = createBimContext({ backend });
  const exportStep = () => new TextDecoder().decode(
    new StepExporter(store, backend.getMutationView() ?? undefined).export({
      schema: 'IFC4',
      applyMutations: true,
      timeStamp: '2027-01-02T00:00:00',
    }).content,
  );
  const hasId = (id: number) => new RegExp(`^#${id}=`, 'm').test(exportStep());
  return { store, backend, bim, exportStep, hasId };
}

describe('bim.store.removeWithParts (#16138)', () => {
  const warn = vi.fn<(message: string) => void>();

  beforeEach(() => {
    warn.mockClear();
    vi.spyOn(console, 'warn').mockImplementation((message: unknown) => {
      if (String(message).startsWith('[@ifc-lite/sdk] Deleted ')) warn(String(message));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('removes a curtain wall with its members, plates, and helper records, with no left-behind warning and no dangling export refs', async () => {
    const { bim, exportStep, hasId } = await openBackend(curtainWallIfc());
    const result = bim.store.removeWithParts({ modelId: 'model', expressId: 20 });

    expect(result).toEqual({
      removed: [
        { modelId: 'model', expressId: 20 },
        { modelId: 'model', expressId: 100 },
        { modelId: 'model', expressId: 110 },
      ],
      kept: [],
      preview: false,
    });
    await waitTick();
    expect(warn).not.toHaveBeenCalled();

    const step = exportStep();
    expect(danglingRefs(step)).toEqual([]);
    // Whole, parts, their unique placements/shapes, decomposition rel, and sole material usage all retire.
    for (const gone of [20, 21, 22, 23, 30, 100, 101, 102, 103, 104, 105, 106, 110, 111, 112, 113, 114, 115, 116, 123, 124]) {
      expect(hasId(gone), `#${gone} retired`).toBe(false);
    }
    // Surviving curtain wall, shared storey placement, and base material stay.
    for (const alive of [1, 3, 4, 10, 25, 120, 121, 122]) {
      expect(hasId(alive), `#${alive} kept`).toBe(true);
    }
  });

  it('removes a multi-level nested stair (IfcRelAggregates + IfcRelNests), retires hosted openings, keeps filling doors, and exports cleanly', async () => {
    const { bim, exportStep, hasId } = await openBackend(nestedStairIfc());
    const result = bim.store.removeWithParts({ modelId: 'model', expressId: 20 });

    expect(result.preview).toBe(false);
    expect(result.kept).toEqual([]);
    expect(result.removed.map((r) => r.expressId)).toEqual([20, 30, 40, 50]);

    const step = exportStep();
    expect(danglingRefs(step)).toEqual([]);
    // Hosted opening and its void/fill relationships retire, while the filling door stays.
    for (const gone of [20, 30, 40, 50, 60, 61, 62, 65, 75, 80, 81]) {
      expect(hasId(gone), `#${gone} retired`).toBe(false);
    }
    expect(hasId(70)).toBe(true);
    expect(hasId(71)).toBe(true);
    expect(hasId(72)).toBe(true);
  });

  it('keeps a shared part and everything below it that it alone holds, listing them in kept', async () => {
    const extra = [
      `#130=IFCELEMENTASSEMBLY(${guid(130)},$,'Shared Sub',$,$,#26,$,$,$,.NOTDEFINED.);`,
      `#131=IFCMEMBER(${guid(131)},$,'Sub Leaf',$,$,#26,$,$,.MULLION.);`,
      `#132=IFCRELAGGREGATES(${guid(132)},$,$,$,#20,(#130));`,
      `#133=IFCRELAGGREGATES(${guid(133)},$,$,$,#25,(#110,#130));`,
      `#134=IFCRELNESTS(${guid(134)},$,$,$,#130,(#131));`,
    ].join('\n') + '\n';

    const { bim, exportStep, hasId } = await openBackend(curtainWallIfc(extra));
    const result = bim.store.removeWithParts({ modelId: 'model', expressId: 20 });

    expect(result.preview).toBe(false);
    expect(result.removed.map((r) => r.expressId)).toEqual([20, 100]);
    expect(result.kept.map((k) => k.ref.expressId)).toEqual([110, 130, 131]);
    expect(result.kept[0].reason).toContain('#25');
    expect(result.kept[1].reason).toContain('#25');
    expect(result.kept[2].reason).toContain('#130');

    const step = exportStep();
    expect(danglingRefs(step)).toEqual([]);
    expect(hasId(20)).toBe(false);
    expect(hasId(100)).toBe(false);
    for (const stayed of [25, 110, 130, 131, 133, 134]) {
      expect(hasId(stayed), `#${stayed} stayed`).toBe(true);
    }
  });

  it('respects a part moved to another whole earlier in the session', async () => {
    const { bim, hasId } = await openBackend(curtainWallIfc());
    // Move #110 out of #20's IfcRelAggregates (#30) and attach it to #25 instead.
    bim.store.setPositionalAttribute({ modelId: 'model', expressId: 30 }, 5, ['#100']);
    bim.store.addEntity('model', {
      type: 'IfcRelAggregates',
      attributes: ['0000000000000000000301', null, null, null, '#25', ['#110']],
    });

    const result = bim.store.removeWithParts({ modelId: 'model', expressId: 20 });
    expect(result.removed.map((r) => r.expressId)).toEqual([20, 100]);
    expect(result.kept).toEqual([]);
    expect(hasId(110)).toBe(true);
    expect(hasId(100)).toBe(false);
  });

  it('removes a part created in the session and records one compound mutation (headless undo/redo stay false)', async () => {
    const { backend, bim, exportStep } = await openBackend(curtainWallIfc());
    const addedPart = bim.store.addEntity('model', {
      type: 'IfcPlate',
      attributes: ['0000000000000000000401', null, 'Session Plate', null, null, null, null, null, '.CURTAIN_PANEL.'],
    });
    bim.store.addEntity('model', {
      type: 'IfcRelNests',
      attributes: ['0000000000000000000402', null, null, null, '#100', [`#${addedPart.expressId}`]],
    });
    const beforeRemove = exportStep();

    const result = bim.store.removeWithParts({ modelId: 'model', expressId: 20 });
    expect(result.removed.map((r) => r.expressId)).toEqual([20, 100, addedPart.expressId, 110]);
    expect(danglingRefs(exportStep())).toEqual([]);
    expect(bim.entity(addedPart)).toBeNull();

    // Headless bim.mutate.undo/redo are not implemented for any call today; the recorded compound stays intact.
    expect(bim.mutate.undo('model')).toBe(false);
    expect(bim.mutate.redo('model')).toBe(false);
    const reverted = undoRecordedMutationOperations(backend.getMutationView()!, 1, () => {
      throw new Error('removeWithParts must record one compound undo step');
    });
    expect(reverted).toBeGreaterThan(0);
    expect(exportStep()).toBe(beforeRemove);
  });

  it('narrows a named RelatedObjects list without orphaning surviving siblings and leaves a quoted positional string untouched (Point 1)', async () => {
    const named = await openBackend(curtainWallIfc());
    named.bim.mutate.setAttribute({ modelId: 'model', expressId: 30 }, 'RelatedObjects', '(#100,#110)');
    const res = named.bim.store.removeWithParts({ modelId: 'model', expressId: 100 });
    expect(res.removed.map((r) => r.expressId)).toEqual([100]);
    expect(named.bim.decomposes({ modelId: 'model', expressId: 20 }).map((e) => e.ref.expressId)).toEqual([110]);
    const saved = named.exportStep();
    expect(danglingRefs(saved)).toEqual([]);
    expect(saved).toMatch(/^#30=IFCRELAGGREGATES\([^;]*,#20,\(#110\)\);$/m);
    const reopened = await openBackend(saved);
    expect(reopened.bim.decomposes({ modelId: 'model', expressId: 20 }).map((e) => e.ref.expressId)).toEqual([110]);

    // A positional string value is quoted STEP text, not a ref list: removing #100 must not touch #30.
    const quoted = await openBackend(curtainWallIfc());
    quoted.bim.store.setPositionalAttribute({ modelId: 'model', expressId: 30 }, 5, '(#100,#110)');
    quoted.bim.store.removeWithParts({ modelId: 'model', expressId: 100 });
    expect(quoted.backend.getMutationView()!.isDeleted(30)).toBe(false);
    expect(quoted.backend.getMutationView()!.getPositionalMutationsForEntity(30)?.get(5)).toBe('(#100,#110)');
  });

  it('refuses a contradictory graph where keeping a shared feature would leave it hostless, and truly keeps a feature with another living host (Point 2)', async () => {
    const contradictory = nestedStairIfc().replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      [
        `#90=IFCWALL(${guid(90)},$,'Other Whole',$,$,#2,$,$,$);`,
        `#91=IFCRELAGGREGATES(${guid(91)},$,$,$,#30,(#60));`,
        `#92=IFCRELAGGREGATES(${guid(92)},$,$,$,#90,(#60));`,
        'ENDSEC;',
        'END-ISO-10303-21;',
      ].join('\n'),
    );
    const bad = await openBackend(contradictory);
    const before = bad.exportStep();
    expect(() => bad.bim.store.removeWithParts({ modelId: 'model', expressId: 20 }, { preview: true }))
      .toThrow(/cannot keep shared part #60.*without a host/i);
    expect(() => bad.bim.store.removeWithParts({ modelId: 'model', expressId: 20 }))
      .toThrow(/cannot keep shared part #60.*without a host/i);
    expect(bad.backend.hasPendingChanges()).toBe(false);
    expect(bad.backend.getMutationView()).toBeNull();
    expect(bad.exportStep()).toBe(before);

    // When #90 ALSO hosts #60 via IfcRelVoidsElement, keeping #60 is valid and #60 really stays after export and reopen.
    const dualHosted = contradictory.replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      `#93=IFCRELVOIDSELEMENT(${guid(93)},$,$,$,#90,#60);\nENDSEC;\nEND-ISO-10303-21;`,
    );
    const ok = await openBackend(dualHosted);
    const preview = ok.bim.store.removeWithParts({ modelId: 'model', expressId: 20 }, { preview: true });
    expect(preview.kept.map((k) => k.ref.expressId)).toEqual([60]);
    const applied = ok.bim.store.removeWithParts({ modelId: 'model', expressId: 20 });
    expect(applied.kept.map((k) => k.ref.expressId)).toEqual([60]);
    expect(applied.removed.map((r) => r.expressId)).not.toContain(60);
    const exported = ok.exportStep();
    expect(danglingRefs(exported)).toEqual([]);
    const reopened = await openBackend(exported);
    expect(reopened.bim.entity({ modelId: 'model', expressId: 60 })).not.toBeNull();
    expect(reopened.bim.entity({ modelId: 'model', expressId: 20 })).toBeNull();
  });

  it('refuses IFCX/tabular stores in both preview and commit, keeps preview/commit membership identical for deferred source ids, and rolls back atomically on a missed planned deletion (Point 3)', async () => {
    const strings = new StringTable();
    const entities = new EntityTableBuilder(1, strings);
    entities.add(1, 'IFCWALL', '0000000000000000000001', 'Wall 1', '', '');
    const tabular = buildTabularDataStore(
      {
        strings,
        entities: entities.build(),
        properties: new PropertyTableBuilder(strings).build(),
        quantities: new QuantityTableBuilder(strings).build(),
        relationships: new RelationshipGraphBuilder().build(),
      },
      {
        schemaVersion: 'IFC5',
        source: new ArrayBuffer(0),
        fileSize: 0,
        parseTime: 0,
        lengthUnitScale: 1,
        lengthUnitSource: 'default',
      },
    );
    const tabBackend = new HeadlessBackend(tabular, 'model.ifcx', 'model');
    const tabBim = createBimContext({ backend: tabBackend });
    expect(() => tabBim.store.removeWithParts({ modelId: 'model', expressId: 1 }, { preview: true }))
      .toThrow(/not supported for IFCX, tabular, or hydrated room models/i);
    expect(() => tabBim.store.removeWithParts({ modelId: 'model', expressId: 1 }))
      .toThrow(/not supported for IFCX, tabular, or hydrated room models/i);
    expect(tabBackend.hasPendingChanges()).toBe(false);

    // Deferred-only source entity: present in deferredEntityIndex, absent from entityIndex.byId.
    const deferredIfc = curtainWallIfc(
      `#200=IFCPROPERTYSINGLEVALUE('Tag',$,IFCLABEL('X'),$);\n`,
    );
    const buf = bytes(deferredIfc);
    const store = await new IfcParser().parseColumnar(
      buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      { disableWorkerScan: true, deferPropertyAtomIndex: true },
    );
    const backend = new HeadlessBackend(store, 'd.ifc', 'model');
    const bim = createBimContext({ backend });
    const prev = bim.store.removeWithParts({ modelId: 'model', expressId: 200 }, { preview: true });
    expect(prev.removed).toEqual([{ modelId: 'model', expressId: 200 }]);
    const done = bim.store.removeWithParts({ modelId: 'model', expressId: 200 });
    expect(done.removed).toEqual([{ modelId: 'model', expressId: 200 }]);
    expect(backend.getMutationView()!.isDeleted(200)).toBe(true);

    // Atomic rollback if any planned deletion fails mid-transaction.
    const atomic = await openBackend(curtainWallIfc());
    const beforeRollback = atomic.exportStep();
    const origRemove = StoreEditor.prototype.removeEntity;
    const spy = vi.spyOn(StoreEditor.prototype, 'removeEntity').mockImplementation(function (this: StoreEditor, id: number) {
      if (id === 110) return false;
      return origRemove.call(this, id);
    });
    try {
      expect(() => atomic.bim.store.removeWithParts({ modelId: 'model', expressId: 20 }))
        .toThrow(/failed to remove planned entity #110/i);
    } finally {
      spy.mockRestore();
    }
    expect(atomic.backend.hasPendingChanges()).toBe(false);
    expect(atomic.exportStep()).toBe(beforeRollback);
    for (const alive of [20, 100, 110]) {
      expect(atomic.bim.entity({ modelId: 'model', expressId: alive })).not.toBeNull();
    }
  });

  it('refuses decomposition cycles without hanging or modifying the model', async () => {
    const cyclic = curtainWallIfc(
      `#140=IFCRELAGGREGATES(${guid(140)},$,$,$,#100,(#20));\n`,
    );
    const { backend, bim, exportStep } = await openBackend(cyclic);
    const before = exportStep();

    expect(() => bim.store.removeWithParts({ modelId: 'model', expressId: 20 })).toThrow(/cycle/i);
    expect(backend.hasPendingChanges()).toBe(false);
    expect(backend.getMutationView()).toBeNull();
    expect(exportStep()).toBe(before);
  });

  it.each([
    ['IfcProject', 1],
    ['IfcSite', 2],
    ['IfcBuilding', 9],
    ['IfcBuildingStorey', 10],
    ['IfcSpace', 11],
  ] as const)('refuses spatial element %s (#%i) without changing anything', async (label, id) => {
    const { backend, bim, exportStep } = await openBackend(curtainWallIfc());
    const before = exportStep();

    expect(() => bim.store.removeWithParts({ modelId: 'model', expressId: id })).toThrow(new RegExp(label));
    expect(() => bim.store.removeWithParts({ modelId: 'model', expressId: id }, { preview: true })).toThrow(new RegExp(label));
    expect(backend.hasPendingChanges()).toBe(false);
    expect(backend.getMutationView()).toBeNull();
    expect(exportStep()).toBe(before);
  });

  it('preview: true changes nothing (no view, no history, no pending changes, byte-identical export)', async () => {
    const { backend, bim, exportStep } = await openBackend(curtainWallIfc());
    const before = exportStep();

    const preview = bim.store.removeWithParts({ modelId: 'model', expressId: 20 }, { preview: true });
    expect(preview).toEqual({
      removed: [
        { modelId: 'model', expressId: 20 },
        { modelId: 'model', expressId: 100 },
        { modelId: 'model', expressId: 110 },
      ],
      kept: [],
      preview: true,
    });
    expect(backend.hasPendingChanges()).toBe(false);
    expect(backend.getMutationView()).toBeNull();
    expect(exportStep()).toBe(before);
  });

  it('returns empty removed for an unknown or already deleted ref and ignores non-object second args (map index)', async () => {
    const session = await openModel(bytes(curtainWallIfc()), { modelId: 'model' });
    try {
      const missing = session.bim.store.removeWithParts({ modelId: 'model', expressId: 999999 });
      expect(missing).toEqual({ removed: [], kept: [], preview: false });

      const refs: EntityRef[] = [
        { modelId: 'model', expressId: 20 },
        { modelId: 'model', expressId: 20 },
      ];
      const results = refs.map(session.bim.store.removeWithParts.bind(session.bim.store));
      expect(results[0].removed.map((r) => r.expressId)).toEqual([20, 100, 110]);
      expect(results[0].preview).toBe(false);
      expect(results[1]).toEqual({ removed: [], kept: [], preview: false });
    } finally {
      session.close();
    }
  });

  it('handles a large whole (2,000 parts) without rebuilding readers or indexes per part', async () => {
    const partCount = 2_000;
    const lines: string[] = [];
    const partRefs: string[] = [];
    for (let i = 0; i < partCount; i++) {
      const pid = 1000 + i * 6;
      partRefs.push(`#${pid}`);
      lines.push(
        `#${pid}=IFCMEMBER(${guid(pid)},$,'M${i}',$,$,#${pid + 1},#${pid + 3},$,.MULLION.);`,
        `#${pid + 1}=IFCLOCALPLACEMENT(#21,#${pid + 2});`,
        `#${pid + 2}=IFCAXIS2PLACEMENT3D(#7,$,$);`,
        `#${pid + 3}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${pid + 4}));`,
        `#${pid + 4}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#${pid + 5}));`,
        `#${pid + 5}=IFCEXTRUDEDAREASOLID($,#4,$,3.);`,
      );
    }
    const largeStep = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('large.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,(#5),$);
#3=IFCLOCALPLACEMENT($,#4);
#4=IFCAXIS2PLACEMENT3D(#7,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#7=IFCCARTESIANPOINT((0.,0.,0.));
#20=IFCCURTAINWALL(${guid(20)},$,'BigCW',$,$,#21,$,$,.NOTDEFINED.);
#21=IFCLOCALPLACEMENT(#3,#4);
#30=IFCRELAGGREGATES(${guid(30)},$,$,$,#20,(${partRefs.join(',')}));
${lines.join('\n')}
ENDSEC;
END-ISO-10303-21;
`;
    const { bim, exportStep } = await openBackend(largeStep);
    const start = performance.now();
    const result = bim.store.removeWithParts({ modelId: 'model', expressId: 20 });
    const elapsedMs = performance.now() - start;

    expect(result.removed).toHaveLength(partCount + 1);
    expect(result.kept).toEqual([]);
    expect(elapsedMs).toBeLessThan(1_000);
    expect(danglingRefs(exportStep())).toEqual([]);
  });

  it('throws the standard unsupported error when a backend omits optional removeWithParts, and works across BimHost / throws on sync RemoteBackend', async () => {
    const { backend } = await openBackend(curtainWallIfc());
    const legacyStore = { ...backend.store, removeWithParts: undefined };
    const legacyBim = createBimContext({ backend: { ...backend, store: legacyStore } as BimBackend });
    expect(() => legacyBim.store.removeWithParts({ modelId: 'model', expressId: 20 })).toThrow(
      'bim.store.removeWithParts: not available on this backend',
    );

    const transport: Transport = {
      send: vi.fn(async () => ({ id: '1', result: null })),
      subscribe: () => () => undefined,
      close: vi.fn(),
    };
    const remoteBim = createBimContext({ backend: new RemoteBackend(transport) });
    expect(() => remoteBim.store.removeWithParts({ modelId: 'model', expressId: 20 })).toThrow(
      /RemoteBackend: Cannot call store\.removeWithParts\(\) synchronously/,
    );

    const host = new BimHost(backend);
    const resp = host.dispatch({
      id: 'req-1',
      namespace: 'store',
      method: 'removeWithParts',
      args: [{ modelId: 'model', expressId: 20 }, { preview: true }],
    });
    expect(resp.error).toBeUndefined();
    expect(resp.result).toEqual({
      removed: [
        { modelId: 'model', expressId: 20 },
        { modelId: 'model', expressId: 100 },
        { modelId: 'model', expressId: 110 },
      ],
      kept: [],
      preview: true,
    });
  });
});
