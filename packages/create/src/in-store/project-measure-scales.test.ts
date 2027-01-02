/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { IfcParser, declareProjectUnits, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { addClassificationInStore } from './classification.js';
import { copyBatchInStore, copySourcesInStore } from './copy-batch.js';
import { copyRefusal, createCopyContext, productStoreyOrigin } from './copy-product.js';
import { projectMeasureScales, readableMeasureScale } from './project-measure-scales.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { resolveAuthoringAnchor } from './resolve-relations.js';
import { resolveDuplicateSource } from './resolve-source.js';
import { addSpaceToStore } from './space.js';

const FEET = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('a','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#7));
#3=IFCCONVERSIONBASEDUNIT(#5,.LENGTHUNIT.,'FOOT',#6);
#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#6=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#4);
#7=IFCCONVERSIONBASEDUNIT(#9,.AREAUNIT.,'SQUARE FOOT',#10);
#8=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#9=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#10=IFCMEASUREWITHUNIT(IFCAREAMEASURE(0.09290304),#8);
ENDSEC;
END-ISO-10303-21;
`;
const foot = { symbol: 'ft', siScale: 0.3048 }, squareFoot = { symbol: 'ft²', siScale: 0.09290304 };

/** A model rebuilt from a shared room: its own records name no unit. */
function rebuilt(source: Uint8Array, known: Parameters<typeof declareProjectUnits>[1]) {
  const store = { source, entityIndex: { byId: new Map(), byType: new Map() } } as unknown as IfcDataStore;
  declareProjectUnits(store.entityIndex, known);
  return store;
}

it("writes to a shared model in its file's units, derives omitted volume from length, and uses SI for omitted angles, as its owner does (#14923, #14995)", async () => {
  const owner = await new IfcParser().parseColumnar(new TextEncoder().encode(FEET).buffer as ArrayBuffer);
  const expected = { areaUnitScale: 0.09290304, volumeUnitScale: 0.3048 ** 3, planeAngleUnitScale: 1 };
  expect(projectMeasureScales(owner)).toEqual(expected);
  // With and without a source of its own.
  for (const source of [new Uint8Array(1), new Uint8Array(0)]) {
    expect(projectMeasureScales(rebuilt(source, new Map([['LENGTHUNIT', foot], ['AREAUNIT', squareFoot]])))).toEqual(expected);
  }
});

it('derives square feet without replacing explicit cubic yards in a shared model (#14995)', () => {
  const cubicYard = { symbol: 'yd³', siScale: 0.764554857984 };
  const store = rebuilt(new Uint8Array(0), new Map([['LENGTHUNIT', foot], ['VOLUMEUNIT', cubicYard]]));
  expect(projectMeasureScales(store)).toEqual({
    areaUnitScale: 0.09290304,
    volumeUnitScale: cubicYard.siScale,
    planeAngleUnitScale: 1,
  });
});

it('refuses to write measures to a shared model whose units are not known at all (#14923)', () => {
  for (const source of [new Uint8Array(1), new Uint8Array(0)]) {
    expect(() => projectMeasureScales(rebuilt(source, new Map()))).toThrow(/units are not known/);
  }
});

it('refuses a kind that the file declares in a way that cannot be read, and does not take it for SI (#14923)', () => {
  for (const source of [new Uint8Array(1), new Uint8Array(0)]) {
    expect(() => projectMeasureScales(rebuilt(source, new Map([['LENGTHUNIT', foot], ['AREAUNIT', null]])))).toThrow(/IfcAreaMeasure/);
  }
});

// A storey with a placement and a context: only the units can stop a new element here.
const STOREY = FEET.replace('ENDSEC;\nEND-ISO', `#20=IFCCARTESIANPOINT((0.,0.,0.));
#21=IFCAXIS2PLACEMENT3D(#20,$,$);
#22=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);
#23=IFCLOCALPLACEMENT($,#21);
#24=IFCBUILDINGSTOREY('0000000000000000000002',$,'S',$,$,#23,$,$,.ELEMENT.,0.);
#25=IFCWALL('0000000000000000000025',$,'Wall',$,$,#23,$,$,$);
ENDSEC;
END-ISO`);

it('writes nothing of a new room to a shared model none of whose units can be read, and says why (#14923)', async () => {
  const addRoom = async (known?: Parameters<typeof declareProjectUnits>[1]) => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(STOREY).buffer as ArrayBuffer);
    if (known) declareProjectUnits(store.entityIndex, known);
    const view = new MutablePropertyView(null, 'shared');
    const add = () => new StoreEditor(store, view).runAtomic((draft) =>
      addSpaceToStore(draft, resolveSpatialAnchor(store, 24, draft.getMutationView()), { Position: [0, 0, 0], Width: 4, Depth: 3, Height: 3 }));
    return { view, add };
  };
  const unreadable = new Map(['LENGTHUNIT', 'AREAUNIT', 'VOLUMEUNIT'].map((type) => [type, null] as const));
  for (const known of [unreadable, new Map<string, null>()]) {
    const { view, add } = await addRoom(known);
    expect(add).toThrow(/units are not known/);
    expect(view.getNewEntities()).toEqual([]);
    expect(view.getMutations()).toEqual([]);
  }
  // The same model with its units, as shared and as the owner has it.
  for (const known of [undefined, new Map([['LENGTHUNIT', foot]])]) {
    const { view, add } = await addRoom(known);
    const { spaceId } = add();
    expect(view.getNewEntities().some((entity) => entity.expressId === spaceId)).toBe(true);
  }
});

it('writes no length to a shared model whose length unit is not known, and says why (#14943)', async () => {
  const shared = async (known: Parameters<typeof declareProjectUnits>[1]) => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(STOREY).buffer as ArrayBuffer);
    declareProjectUnits(store.entityIndex, known);
    return store;
  };
  const writers = [
    (store: IfcDataStore) => resolveSpatialAnchor(store, 24).lengthUnitScale,
    (store: IfcDataStore) => resolveAuthoringAnchor(store).lengthUnitScale,
    (store: IfcDataStore) => resolveDuplicateSource(store, 25).lengthUnitScale,
  ];
  const readable = await shared(new Map([['LENGTHUNIT', foot], ['AREAUNIT', null]]));
  for (const write of writers) expect(write(readable)).toBe(0.3048);
  // The area unit is known, while an omitted volume unit cannot be derived from an unreadable length unit (#14995).
  const unreadable = await shared(new Map([['LENGTHUNIT', null], ['AREAUNIT', squareFoot]])), none = await shared(new Map());
  expect(readableMeasureScale(unreadable, 'IfcAreaMeasure')).toBe(0.09290304);
  expect(readableMeasureScale(unreadable, 'IfcVolumeMeasure')).toBeNull();
  expect(() => projectMeasureScales(unreadable)).toThrow(/IfcVolumeMeasure/);
  for (const write of writers) {
    expect(() => write(unreadable)).toThrow(/length unit cannot be read/);
    expect(() => write(none)).toThrow(/units are not known/);
  }
  // What has no length in it is still written.
  const editor = new StoreEditor(unreadable, new MutablePropertyView(unreadable.properties, 'shared'));
  expect(addClassificationInStore(unreadable, editor, { System: 'Own', Identification: 'A1' })).toBeGreaterThan(0);
});

it('writes no length to any file whose length unit is declared but cannot be read (#14975)', async () => {
  const open = (text: string) => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  const unit = "#3=IFCCONVERSIONBASEDUNIT(#5,.LENGTHUNIT.,'FOOT',#6);";
  const add = (store: IfcDataStore, view = new MutablePropertyView(null, 'own')) => ({ view, run: () => new StoreEditor(store, view).runAtomic((draft) =>
    addSpaceToStore(draft, resolveSpatialAnchor(store, 24, draft.getMutationView()), { Position: [0, 0, 0], Width: 4, Depth: 3, Height: 3 })) });
  const ell = await open(STOREY.replace(unit, "#3=IFCCONTEXTDEPENDENTUNIT(#5,.LENGTHUNIT.,'ELL');")), { view, run } = add(ell);
  expect(run).toThrow(/length unit cannot be read/);
  expect(view.getNewEntities()).toEqual([]);
  expect(() => resolveDuplicateSource(ell, 25)).toThrow(/length unit cannot be read/);
  // A foot is known by its name, and a file that declares no length unit is in metres.
  const foot = await open(STOREY.replace(unit, "#3=IFCCONVERSIONBASEDUNIT(#5,.LENGTHUNIT.,'FOOT',$);"));
  const none = await open(STOREY.replace('((#3,#7))', '((#7))'));
  expect([foot, none].map((store) => resolveSpatialAnchor(store, 24).lengthUnitScale)).toEqual([0.3048, 1]);
});

it('copying in a file with an unreadable length unit names the length unit, while an unplaced element keeps the placement refusal (#14995)', async () => {
  const open = (text: string) => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  const unit = "#3=IFCCONVERSIONBASEDUNIT(#5,.LENGTHUNIT.,'FOOT',#6);";
  const ell = await open(STOREY.replace(unit, "#3=IFCCONTEXTDEPENDENTUNIT(#5,.LENGTHUNIT.,'ELL');"));
  const ellEditor = new StoreEditor(ell, new MutablePropertyView(ell.properties, 'ell'));
  const ellCtx = createCopyContext(ell, ellEditor);
  expect(() => productStoreyOrigin(ellCtx, 25)).toThrow(/length unit cannot be read/);
  expect(copySourcesInStore(ellCtx, [25])).toEqual({ refusal: expect.stringMatching(/length unit cannot be read/) });
  expect(() => copyBatchInStore(ell, ellEditor, [25], [{ offset: [1, 0, 0] }])).toThrow(/length unit cannot be read/);

  // Shared model whose units are unknown altogether also surfaces its unit refusal.
  const unknownShared = await open(STOREY);
  declareProjectUnits(unknownShared.entityIndex, new Map());
  const sharedCtx = createCopyContext(unknownShared, new StoreEditor(unknownShared, new MutablePropertyView(unknownShared.properties, 'shared')));
  expect(copySourcesInStore(sharedCtx, [25])).toEqual({ refusal: expect.stringMatching(/units are not known/) });

  // A column on a grid crossing in an unreadable-length-unit file also reports the unit refusal, not an unreadable grid crossing.
  const ellGrid = await open(STOREY
    .replace(unit, "#3=IFCCONTEXTDEPENDENTUNIT(#5,.LENGTHUNIT.,'ELL');")
    .replace('ENDSEC;\nEND-ISO', [
      "#31=IFCGRIDAXIS('A',$,.T.);",
      "#32=IFCGRIDAXIS('1',$,.T.);",
      '#30=IFCVIRTUALGRIDINTERSECTION((#31,#32),(0.,0.,0.));',
      '#33=IFCGRIDPLACEMENT(#30,$);',
      "#34=IFCCOLUMN('0000000000000000000034',$,'GridCol',$,$,#33,$,$,$);",
      'ENDSEC;\nEND-ISO',
    ].join('\n')));
  const ellGridCtx = createCopyContext(ellGrid, new StoreEditor(ellGrid, new MutablePropertyView(ellGrid.properties, 'ell-grid')));
  expect(() => copyRefusal(ellGridCtx, 34)).toThrow(/length unit cannot be read/);
  expect(copySourcesInStore(ellGridCtx, [34])).toEqual({ refusal: expect.stringMatching(/length unit cannot be read/) });

  // An element that truly lacks a readable placement keeps today's placement refusal.
  const unplaced = await open(STOREY.replace(
    "#25=IFCWALL('0000000000000000000025',$,'Wall',$,$,#23,$,$,$);",
    "#25=IFCWALL('0000000000000000000025',$,'Wall',$,$,$,$,$,$);",
  ));
  const unplacedCtx = createCopyContext(unplaced, new StoreEditor(unplaced, new MutablePropertyView(unplaced.properties, 'unplaced')));
  expect(productStoreyOrigin(unplacedCtx, 25)).toBeNull();
  expect(copySourcesInStore(unplacedCtx, [25])).toEqual({ refusal: 'The selected element has no placement to copy from' });
});
