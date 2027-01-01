/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14568: a created element whose Name / Description / ObjectType / Tag looks
 * like a STEP token (`#12`, `$`, `*`, `.A.`) stores those values as
 * `{ literal }`. The Properties header, Attributes card and Raw STEP tab must
 * display the authored text rather than falling back to the IFC class or
 * rendering `[object Object]`.
 */

import '@/test/setup-dom.js';

import { afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stepString } from '@ifc-lite/data';
import { addWallToStore, resolveSpatialAnchor } from '@ifc-lite/create';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { extractAllEntityAttributes, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { cleanup, render } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { TooltipProvider } from '@/components/ui/tooltip';
import { effectiveTreeEntityName } from './hierarchy/effectiveTreeEntityName.js';
import { PropertiesPanel } from './PropertiesPanel.js';
import { RawStepCard } from './properties/RawStepCard.js';

const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('wall.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000a',$,'Project',$,$,$,$,(#10),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40=IFCLOCALPLACEMENT($,#43);
#43=IFCAXIS2PLACEMENT3D(#12,$,$);
#41=IFCBUILDINGSTOREY('0Storey000000000000041',$,'Level 0',$,$,#40,$,$,.ELEMENT.,0.);
#45=IFCRELAGGREGATES('0RelProject00000000045',$,$,$,#1,(#41));
#46=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);
#47=IFCPRODUCTDEFINITIONSHAPE($,$,());
#48=IFCWALL('0LoadedWall00000000048',#46,'#12','$','*',#40,#47,'.A.',.STANDARD.);
ENDSEC;
END-ISO-10303-21;
`;

async function parse(): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(IFC);
  return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

let initialState: ReturnType<typeof useViewerStore.getState>;

before(() => {
  initialState = useViewerStore.getState();
});

afterEach(() => {
  cleanup();
  useViewerStore.setState(initialState, true);
});

describe('PropertiesPanel & RawStepCard with { literal } created attributes (#14568)', () => {
  it('uses positional edits for created wall labels and attribute rows (#14568)', async () => {
    const store = await parse();
    const view = new MutablePropertyView(store.properties, 'm');
    const { expressId } = new StoreEditor(store, view).addEntity('IfcWall', [
      '0WallExplicit000000001', '#46', 'Initial', null, null, '#40', '#47', 'Old tag', '.STANDARD.',
    ]);
    view.setPositionalAttribute(expressId, 2, stepString('#12'));
    view.setPositionalAttribute(expressId, 3, stepString('$'));
    view.setPositionalAttribute(expressId, 7, '$');
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
      ifcDataStore: store, mutationViews: new Map([['m', view]]), mutationVersion: 1,
      activeModelId: 'm', selectedEntity: { modelId: 'm', expressId }, selectedEntityId: expressId,
      editEnabled: true, collabRole: null,
    });
    const panel = render(<TooltipProvider><PropertiesPanel /></TooltipProvider>);
    const rows = [...panel.querySelectorAll('.inspector-kv')]
      .filter((row) => !row.hasAttribute('data-prop-key') && row.querySelector('[class*="group/edit"]'));
    const rowFor = (name: string) => rows.find((row) => row.querySelector(':scope > span')?.textContent?.trim() === name);
    assert.ok(rowFor('Name')?.textContent?.includes('#12'));
    assert.ok(rowFor('Description')?.textContent?.includes('$'));
    assert.equal(rowFor('Tag'), undefined);
    cleanup();

    const label = () => effectiveTreeEntityName(store, view, expressId, 'unnamed');
    assert.equal(label(), '#12');
    view.setPositionalAttribute(expressId, 2, stepString('$'));
    assert.equal(label(), '$');
    view.setPositionalAttribute(expressId, 2, '$');
    assert.equal(label(), 'unnamed');
  });

  it('shows the authored Name in the header, keeps Attributes, and quotes tokens in Raw STEP', async () => {
    const store = await parse();
    const view = new MutablePropertyView(store.properties, 'm');
    const editor = new StoreEditor(store, view);

    // Explicit { literal } payload so revert-oracle catches regressions even if create is reverted.
    const explicit = editor.addEntity('IfcWall', [
      '0WallExplicit000000001',
      '#46',
      stepString('#12'),
      stepString('$'),
      stepString('*'),
      '#40',
      '#47',
      stepString('.A.'),
      '.STANDARD.',
    ]);

    // Real builder path end-to-end.
    const built = addWallToStore(editor, resolveSpatialAnchor(store, 41, view), {
      Start: [0, 0, 0], End: [3, 0, 0], Height: 2.8, Thickness: 0.2,
      Name: '#12', Description: '$', ObjectType: '*', Tag: '.A.',
    });

    const loadedAttrNames = extractAllEntityAttributes(store, 48).map((a) => a.name);

    for (const expressId of [explicit.expressId, built.wallId]) {
      useViewerStore.setState({
        ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
        ifcDataStore: store,
        mutationViews: new Map([['m', view]]),
        mutationVersion: 1,
        activeModelId: 'm',
        selectedEntity: { modelId: 'm', expressId },
        selectedEntityId: expressId,
        editEnabled: true,
        collabRole: null,
      });

      const panel = render(
        <TooltipProvider>
          <PropertiesPanel />
        </TooltipProvider>,
      );
      const heading = panel.querySelector('h2');
      assert.equal(heading?.textContent?.trim(), '#12', 'header must show the authored Name, not IfcWall');
      assert.ok(panel.textContent?.includes('.A.'), 'Tag attribute must appear in Properties');
      assert.ok(!panel.textContent?.includes('[object Object]'), 'Properties must never show [object Object]');

      // Attributes section lists the exact same display attribute names as a loaded wall
      // and never exposes GlobalId / OwnerHistory / ObjectPlacement / Representation for editing.
      const editableAttrNames = [...panel.querySelectorAll('.inspector-kv')]
        .filter((row) => !row.hasAttribute('data-prop-key') && row.querySelector('[class*="group/edit"]'))
        .map((row) => row.querySelector(':scope > span')?.textContent?.trim() ?? '');
      assert.deepEqual(editableAttrNames, loadedAttrNames);
      for (const forbidden of ['GlobalId', 'OwnerHistory', 'ObjectPlacement', 'Representation']) {
        assert.equal(editableAttrNames.includes(forbidden), false, `${forbidden} must not be editable in Attributes`);
      }
      cleanup();

      const raw = render(
        <TooltipProvider>
          <RawStepCard modelId="m" entityId={expressId} entityType="IfcWall" dataStore={store} enableEditing />
        </TooltipProvider>,
      );
      assert.ok(raw.textContent?.includes("'#12'"), 'Raw STEP must show quoted Name');
      assert.ok(raw.textContent?.includes("'.A.'"), 'Raw STEP must show quoted Tag');
      assert.ok(raw.textContent?.includes("'$'"), 'Raw STEP must show quoted Description');
      assert.ok(raw.textContent?.includes("'*'"), 'Raw STEP must show quoted ObjectType');
      assert.ok(!raw.textContent?.includes('[object Object]'), 'Raw STEP must never show [object Object]');
      cleanup();
    }
  });
});
