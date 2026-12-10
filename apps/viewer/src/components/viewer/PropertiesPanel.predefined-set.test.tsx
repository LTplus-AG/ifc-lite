/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12375: a door type's `IfcDoorLiningProperties` is listed like a property set
 * but is read-only. Real parsed store, real `PropertiesPanel`, for the door
 * (the type's set shows as inherited) and for the type itself (its own set).
 */

import '@/test/setup-dom.js';

import { afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { advance, cleanup, render, settle } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { panelRows, parseStep, seedModel } from '@/test/properties-panel-harness.js';
import { PropertiesPanel } from './PropertiesPanel.js';

const MODEL_ID = 'm1';
const ID_OFFSET = 1_000_000;
const DOOR = 72;
const DOOR_TYPE = 90;

const guid = (mnemonic: string): string => (mnemonic + '0'.repeat(22)).slice(0, 22);

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('${guid('PROJ')}',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#41= IFCBUILDINGSTOREY('${guid('STOR')}',$,'L01',$,$,#40,$,$,.ELEMENT.,0.);
#42= IFCBUILDING('${guid('BLDG')}',$,'B',$,$,#40,$,$,.ELEMENT.,$,$,$);
#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#42));
#44= IFCRELAGGREGATES('${guid('AGG2')}',$,$,$,#42,(#41));
#45= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('RELC')}',$,$,$,(#72),#41);
#72= IFCDOOR('${guid('DOOR')}',$,'D1',$,$,#40,$,'tagD',2.1,0.9,$,$,$);
#91= IFCDOORLININGPROPERTIES('${guid('LIN')}',$,'Door Lining',$,0.1,0.05,$,$,$,$,$,$,$,$,$,$,$);
#92= IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('D-01'),$);
#93= IFCPROPERTYSET('${guid('PSD')}',$,'Pset_DoorCommon',$,(#92));
#90= IFCDOORTYPE('${guid('DTYP')}',$,'DT',$,$,(#91,#93),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#94= IFCRELDEFINESBYTYPE('${guid('RDT')}',$,$,$,(#72),#90);
ENDSEC;
END-ISO-10303-21;
`;

let initialState: ReturnType<typeof useViewerStore.getState>;

async function mount(selected: number): Promise<HTMLElement> {
  seedModel(MODEL_ID, ID_OFFSET, await parseStep(MODEL), selected);
  const container = render(<PropertiesPanel />);
  await advance(0);
  await settle();
  return container;
}

/** Whether the row's value offers the inline editor. */
function editable(container: HTMLElement, key: string): boolean {
  const row = container.querySelector(`[data-prop-key="${key}"]`);
  assert.ok(row, `row ${key} must render`);
  return row.querySelector('button[title="Click to edit"]') !== null;
}

describe('a type\'s predefined property set in the panel (#12375)', () => {
  before(() => { initialState = useViewerStore.getState(); });
  afterEach(() => { cleanup(); useViewerStore.setState(initialState, true); });

  it('the door lists the type\'s lining set, read-only, beside its editable ordinary set', async () => {
    const container = await mount(DOOR);
    const rows = panelRows(container);
    assert.ok(rows.includes('90:Door Lining:LiningDepth'), `lining row listed in ${rows.join(', ')}`);
    assert.equal(editable(container, '90:Door Lining:LiningDepth'), false);
    assert.equal(editable(container, '90:Pset_DoorCommon:Reference'), true, 'control: the ordinary set is editable');
  });

  it('the type itself lists its lining set, read-only, beside its editable ordinary set', async () => {
    const container = await mount(DOOR_TYPE);
    const rows = panelRows(container);
    assert.ok(rows.includes('90:Door Lining:LiningDepth'), `lining row listed in ${rows.join(', ')}`);
    assert.equal(editable(container, '90:Door Lining:LiningDepth'), false);
    assert.equal(editable(container, '90:Pset_DoorCommon:Reference'), true, 'control: the ordinary set is editable');
  });

  it('a legacy (single-model) selection has no mutation view, and the type\'s own lining set still carries its lock', async () => {
    const store = await parseStep(MODEL);
    useViewerStore.setState({
      models: new Map() as never,
      activeModelId: null,
      ifcDataStore: store,
      selectedEntity: { modelId: 'legacy', expressId: DOOR_TYPE },
      selectedEntityId: DOOR_TYPE,
      selectedEntityIds: new Set<number>(),
      propertiesActiveTab: 'properties',
      editEnabled: true,
      collabRole: null,
      mutationViews: new Map(),
    });
    const container = render(<PropertiesPanel />);
    await advance(0);
    await settle();
    assert.equal(useViewerStore.getState().mutationViews.size, 0, 'premise: no mutation view');
    assert.equal(panelRows(container).some((row) => row.includes(':Door Lining:LiningDepth')), true, 'lining row listed');
    // Compare a count, never an element: a failing assert.equal on a DOM node exhausts the heap.
    assert.equal(container.querySelectorAll('svg.lucide-lock').length, 1, 'one lock, on the lining set only');
  });

  it('selecting an IFC2X3 IfcDoorStyle or IfcWindowStyle without a mutation view lists its lining set read-only', async () => {
    const ifc2x3 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1= IFCPROJECT('${guid('PROJ')}',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#91= IFCDOORLININGPROPERTIES('${guid('DLIN')}',$,'Door Lining',$,0.1,0.05,$,$,$,$,$,$,$,$,$,$);
#90= IFCDOORSTYLE('${guid('DSTY')}',$,'DS',$,$,(#91),$,$,.SINGLE_SWING_LEFT.,.WOOD.,.T.,.F.);
#96= IFCWINDOWLININGPROPERTIES('${guid('WLIN')}',$,'Window Lining',$,0.08,0.04,$,$,$,$,$,$,$,$,$,$);
#95= IFCWINDOWSTYLE('${guid('WSTY')}',$,'WS',$,$,(#96),$,$,.WOOD.,.SINGLE_PANEL.,.T.,.F.);
ENDSEC;
END-ISO-10303-21;
`;
    const store = await parseStep(ifc2x3);
    for (const [id, expectedRow] of [[90, ':Door Lining:LiningDepth'], [95, ':Window Lining:LiningDepth']] as const) {
      cleanup();
      useViewerStore.setState({
        models: new Map() as never,
        activeModelId: null,
        ifcDataStore: store,
        selectedEntity: { modelId: 'legacy', expressId: id },
        selectedEntityId: id,
        selectedEntityIds: new Set<number>(),
        propertiesActiveTab: 'properties',
        editEnabled: true,
        collabRole: null,
        mutationViews: new Map(),
      });
      const container = render(<PropertiesPanel />);
      await advance(0);
      await settle();
      assert.equal(useViewerStore.getState().mutationViews.size, 0, 'premise: no mutation view');
      assert.equal(
        panelRows(container).some((row) => row.includes(expectedRow)),
        true,
        `expected ${expectedRow} in ${panelRows(container).join(', ')}`,
      );
      assert.equal(container.querySelectorAll('svg.lucide-lock').length, 1, 'predefined lining set carries lock');
    }
  });

  it('deleting the only ordinary set on an IFC2X3 IfcDoorStyle or IfcWindowStyle does not resurrect it via fallback', async () => {
    const ifc2x3 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1= IFCPROJECT('${guid('PROJ')}',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#92= IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('D-01'),$);
#93= IFCPROPERTYSET('${guid('PSD')}',$,'Pset_DoorCommon',$,(#92));
#90= IFCDOORSTYLE('${guid('DSTY')}',$,'DS',$,$,(#93),$,$,.SINGLE_SWING_LEFT.,.WOOD.,.T.,.F.);
#97= IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('W-01'),$);
#98= IFCPROPERTYSET('${guid('PSW')}',$,'Pset_WindowCommon',$,(#97));
#95= IFCWINDOWSTYLE('${guid('WSTY')}',$,'WS',$,$,(#98),$,$,.WOOD.,.SINGLE_PANEL.,.T.,.F.);
ENDSEC;
END-ISO-10303-21;
`;
    for (const [id, psetName, rowKey] of [
      [90, 'Pset_DoorCommon', '90:Pset_DoorCommon:Reference'],
      [95, 'Pset_WindowCommon', '95:Pset_WindowCommon:Reference'],
    ] as const) {
      cleanup();
      seedModel(MODEL_ID, ID_OFFSET, await parseStep(ifc2x3), id);
      const container = render(<PropertiesPanel />);
      await advance(0);
      await settle();
      assert.equal(panelRows(container).includes(rowKey), true, `premise: ${rowKey} initially renders`);
      const view = useViewerStore.getState().mutationViews.get(MODEL_ID);
      assert.ok(view, 'premise: mutation view exists after mount');
      view.deletePropertySet(id, psetName);
      useViewerStore.setState({ mutationVersion: useViewerStore.getState().mutationVersion + 1 });
      await advance(0);
      await settle();
      assert.equal(panelRows(container).includes(rowKey), false, `deleted ${rowKey} must stay absent`);
    }
  });

  it('editing an ordinary set sharing a name and property with a predefined lining set marks only the ordinary card as edited', async () => {
    const sharedNameModel = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('${guid('PROJ')}',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#41= IFCBUILDINGSTOREY('${guid('STOR')}',$,'L01',$,$,#40,$,$,.ELEMENT.,0.);
#42= IFCBUILDING('${guid('BLDG')}',$,'B',$,$,#40,$,$,.ELEMENT.,$,$,$);
#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#42));
#44= IFCRELAGGREGATES('${guid('AGG2')}',$,$,$,#42,(#41));
#45= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('RELC')}',$,$,$,(#72),#41);
#72= IFCDOOR('${guid('DOOR')}',$,'D1',$,$,#40,$,'tagD',2.1,0.9,$,$,$);
#91= IFCDOORLININGPROPERTIES('${guid('LIN')}',$,'Door Lining',$,0.1,0.05,$,$,$,$,$,$,$,$,$,$,$);
#92= IFCPROPERTYSINGLEVALUE('LiningDepth',$,IFCPOSITIVELENGTHMEASURE(0.05),$);
#93= IFCPROPERTYSET('${guid('ORD')}',$,'Door Lining',$,(#92));
#90= IFCDOORTYPE('${guid('DTYP')}',$,'DT',$,$,(#91,#93),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#94= IFCRELDEFINESBYTYPE('${guid('RDT')}',$,$,$,(#72),#90);
ENDSEC;
END-ISO-10303-21;
`;
    for (const [label, selected] of [['type', DOOR_TYPE], ['door', DOOR]] as const) {
      cleanup();
      seedModel(MODEL_ID, ID_OFFSET, await parseStep(sharedNameModel), selected);
      const container = render(<PropertiesPanel />);
      await advance(0);
      await settle();

      const view = useViewerStore.getState().mutationViews.get(MODEL_ID);
      assert.ok(view, `${label}: mutation view exists after mount`);
      view.setProperty(DOOR_TYPE, 'Door Lining', 'LiningDepth', 0.25);
      useViewerStore.setState({ mutationVersion: useViewerStore.getState().mutationVersion + 1 });
      await advance(0);
      await settle();

      const rows = Array.from(container.querySelectorAll('[data-prop-key="90:Door Lining:LiningDepth"]'));
      assert.equal(rows.length, 2, `${label}: both predefined and ordinary Door Lining cards render`);

      const cards = rows.map((row) => {
        const card = row.closest('.group');
        assert.ok(card, `${label}: row must sit inside its PropertySetCard`);
        return { row, card };
      });
      const locked = cards.filter(({ card }) => card.querySelector('svg.lucide-lock') !== null);
      const ordinary = cards.filter(({ card }) => card.querySelector('svg.lucide-lock') === null);
      assert.equal(locked.length, 1, `${label}: exactly one card is locked`);
      assert.equal(ordinary.length, 1, `${label}: exactly one card is ordinary`);

      // Predefined (locked) card must stay unmutated: no edited badge, no pen icon, no accent bar.
      assert.equal(locked[0].card.querySelector('svg.lucide-pen-line'), null, `${label}: locked card has no edited icon`);
      assert.equal(locked[0].card.className.includes('border-l-overlay-accent'), false, `${label}: locked card has no edited accent`);
      assert.equal(locked[0].row.className.includes('bg-overlay-accent-soft'), false, `${label}: locked row has no edited background`);
      assert.equal(locked[0].row.textContent?.includes('edited') ?? false, false, `${label}: locked row has no edited badge`);
      assert.equal(locked[0].row.textContent?.includes('0.1') ?? false, true, `${label}: locked row keeps original value`);
      assert.equal(locked[0].row.querySelector('button[title="Click to edit"]'), null, `${label}: locked row is read-only`);

      // Ordinary card reflects the edit with badge, icon, accent, and updated value.
      assert.ok(ordinary[0].card.querySelector('svg.lucide-pen-line') !== null, `${label}: ordinary card shows edited icon`);
      assert.equal(ordinary[0].card.className.includes('border-l-overlay-accent'), true, `${label}: ordinary card shows edited accent`);
      assert.equal(ordinary[0].row.className.includes('bg-overlay-accent-soft'), true, `${label}: ordinary row shows edited background`);
      assert.equal(ordinary[0].row.textContent?.includes('edited') ?? false, true, `${label}: ordinary row shows edited badge`);
      assert.equal(ordinary[0].row.textContent?.includes('0.25') ?? false, true, `${label}: ordinary row displays edited value`);
      assert.ok(ordinary[0].row.querySelector('button[title="Click to edit"]') !== null, `${label}: ordinary row stays editable`);
    }
  });
});
