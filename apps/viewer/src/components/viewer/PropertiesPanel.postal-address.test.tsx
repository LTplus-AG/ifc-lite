/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14112: `IfcSite.SiteAddress` and `IfcBuilding.BuildingAddress` point to an
 * IfcPostalAddress. The panel showed the reference's record number as the
 * attribute's value; it must show the address the file holds.
 */

import '@/test/setup-dom.js';

import { afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { advance, cleanup, render, settle, type } from '@/test/render.js';
import { parseStep, seedModel } from '@/test/properties-panel-harness.js';
import { useViewerStore } from '@/store';
import { EntityBlockIndex } from '@/lib/unbounded/entity-block-index';
import { UnboundedDataStore } from '@/lib/unbounded/unbounded-data-store';
import { PropertiesPanel } from './PropertiesPanel.js';

const MODEL_ID = 'm1';
const ID_OFFSET = 1_000_000;
const SITE = 40;
const BUILDING = 42;
const ADDRESS = 950;

const guid = (mnemonic: string): string => (mnemonic + '0'.repeat(22)).slice(0, 22);

const FULL_ADDRESS = `IFCPOSTALADDRESS(.USERDEFINED.,'Main entrance','Visitors','Desk 3',('Example Street 12','\\X2\\00DC\\X0\\ber dem Hof'),'PO 7','Sampletown','North Region','01234','Exampleland')`;

function source({ schema = 'IFC4', address = FULL_ADDRESS, siteAddress = `#${ADDRESS}`, buildingAddress = '$' }: {
  schema?: string; address?: string; siteAddress?: string; buildingAddress?: string;
} = {}): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1= IFCPROJECT('${guid('PROJ')}',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#39= IFCLOCALPLACEMENT($,#21);
#${SITE}= IFCSITE('${guid('SITE')}',$,'Plot',$,$,#39,$,$,.ELEMENT.,$,$,12.5,'LT-9',${siteAddress});
#${BUILDING}= IFCBUILDING('${guid('BLDG')}',$,'House',$,$,#39,$,$,.ELEMENT.,$,$,${buildingAddress});
#43= IFCRELAGGREGATES('${guid('AGG1')}',$,$,$,#1,(#${SITE}));
#44= IFCRELAGGREGATES('${guid('AGG2')}',$,$,$,#${SITE},(#${BUILDING}));
#${ADDRESS}= ${address};
ENDSEC;
END-ISO-10303-21;
`;
}

async function mountPanel(text: string, selected = SITE): Promise<{ container: HTMLElement }> {
  const store = await parseStep(text);
  seedModel(MODEL_ID, ID_OFFSET, store, selected);
  await settle();
  const container = render(<PropertiesPanel />);
  await advance(0);
  return { container };
}

const addressSection = (container: HTMLElement) => container.querySelector('[data-postal-address]');

/** The address section's rows as `[label, value]`, read from what is on screen. */
function addressRows(container: HTMLElement): string[][] {
  return [...(addressSection(container)?.querySelectorAll('.inspector-kv') ?? [])]
    .map((row) => [row.children[0].textContent ?? '', row.children[1].textContent ?? '']);
}

const FULL_ROWS = [
  ['Purpose', 'USERDEFINED'],
  ['Description', 'Main entrance'],
  ['User-defined purpose', 'Visitors'],
  ['Internal location', 'Desk 3'],
  ['Address lines', 'Example Street 12\nÜber dem Hof'],
  ['Postal box', 'PO 7'],
  ['Town', 'Sampletown'],
  ['Region', 'North Region'],
  ['Postal code', '01234'],
  ['Country', 'Exampleland'],
];

let initialState: ReturnType<typeof useViewerStore.getState>;

describe('the address of a site or building in the properties panel (#14112)', () => {
  before(() => { initialState = useViewerStore.getState(); });
  afterEach(() => {
    cleanup();
    // The store fills `storeEditors` in place, so the initial state holds the last test's editor.
    useViewerStore.setState({ ...initialState, storeEditors: new Map() }, true);
  });

  for (const schema of ['IFC2X3', 'IFC4', 'IFC4X3']) {
    it(`shows every filled-in part of IfcSite.SiteAddress as the file holds it (${schema})`, async () => {
      const { container } = await mountPanel(source({ schema }));
      assert.deepEqual(addressRows(container), FULL_ROWS);
    });
  }

  it('does not list the reference as an attribute with a number for its value', async () => {
    const { container } = await mountPanel(source());
    assert.ok(container.textContent?.includes('LandTitleNumber'), 'the other attributes stay');
    assert.ok(!container.textContent?.includes(String(ADDRESS)));
    assert.ok(!container.textContent?.includes('SiteAddress'));
  });

  it('shows IfcBuilding.BuildingAddress the same way', async () => {
    const { container } = await mountPanel(source({ siteAddress: '$', buildingAddress: `#${ADDRESS}` }), BUILDING);
    assert.deepEqual(addressRows(container), FULL_ROWS);
    assert.ok(!container.textContent?.includes(String(ADDRESS)));
  });

  it('leaves out unset and blank parts and offers no editing, with edit mode on', async () => {
    const { container } = await mountPanel(source({
      address: "IFCPOSTALADDRESS($,'',$,$,('','Example Street 12',' '),$,'Sampletown','  ',$,$)",
    }));
    assert.ok(container.querySelector('button[aria-label="Add property"]'), 'the panel itself is in edit mode');
    assert.deepEqual(addressRows(container), [['Address lines', 'Example Street 12'], ['Town', 'Sampletown']]);
    assert.equal(addressSection(container)?.querySelector('input, textarea, [aria-label^="Edit"]'), null);
  });

  for (const [what, options] of Object.entries({
    'no address': { siteAddress: '$' },
    'an address with nothing filled in': { address: 'IFCPOSTALADDRESS($,$,$,$,$,$,$,$,$,$)' },
    'a reference to a record that is not in the file': { siteAddress: '#777' },
    'a reference to a record that is no postal address': { address: "IFCTELECOMADDRESS($,$,$,$,('1'),$,$,$,$)" },
  })) {
    it(`shows no address section for ${what}`, async () => {
      const { container } = await mountPanel(source(options));
      assert.equal(addressSection(container), null);
      assert.ok(container.textContent?.includes('LandTitleNumber'), 'the panel itself still renders');
      assert.ok(!container.textContent?.includes('SiteAddress'));
    });
  }

  it('is found by the panel search, by value and by IFC attribute name', async () => {
    const { container } = await mountPanel(source());
    const find = container.querySelector<HTMLInputElement>('input[type="search"], input');
    assert.ok(find);
    type(find, 'sampletown');
    await advance(0);
    assert.deepEqual(addressRows(container), [['Town', 'Sampletown']]);
    type(find, 'PostalCode');
    await advance(0);
    assert.deepEqual(addressRows(container), [['Postal code', '01234']]);
  });

  it('follows a change this session made to the address', async () => {
    const { container } = await mountPanel(source());
    useViewerStore.getState().setPositionalAttributesBatch(MODEL_ID, [{ entityId: ADDRESS, index: 6, value: 'Newtown' }]);
    await settle();
    assert.deepEqual(addressRows(container).find(([label]) => label === 'Town'), ['Town', 'Newtown']);
  });

  it('leaves out a part this session cleared', async () => {
    const { container } = await mountPanel(source());
    useViewerStore.getState().setAttribute(MODEL_ID, ADDRESS, 'Town', '$');
    useViewerStore.getState().setPositionalAttributesBatch(MODEL_ID, [{ entityId: ADDRESS, index: 7, value: '$' }]);
    await settle();
    assert.deepEqual(addressRows(container), FULL_ROWS.filter(([label]) => label !== 'Town' && label !== 'Region'));
  });

  it('shows only the filled-in part of an address created in this session', async () => {
    const { container } = await mountPanel(source({ siteAddress: '$' }));
    const view = useViewerStore.getState().getMutationView(MODEL_ID);
    assert.ok(view);
    const { expressId } = view.createEntity('IfcPostalAddress', ['$', '$', '$', '$', '$', '$', 'Berlin', '$', '$', '$']);
    useViewerStore.getState().setPositionalAttributesBatch(MODEL_ID, [{ entityId: SITE, index: 13, value: `#${expressId}` }]);
    await settle();
    assert.deepEqual(addressRows(container), [['Town', 'Berlin']]);
  });

  it('keeps a dollar sign that is text, from the file and from this session', async () => {
    const { container } = await mountPanel(source({ address: "IFCPOSTALADDRESS($,$,$,$,$,'$','Sampletown',$,$,$)" }));
    assert.deepEqual(addressRows(container), [['Postal box', '$'], ['Town', 'Sampletown']]);
    useViewerStore.getState().setPositionalAttributesBatch(MODEL_ID, [{ entityId: ADDRESS, index: 6, value: { literal: '$' } }]);
    await settle();
    assert.deepEqual(addressRows(container), [['Postal box', '$'], ['Town', '$']]);
  });

  it('shows no address and does not fail for a streamed model, which reads only a summary of the site', async () => {
    const file = new Blob([source()]);
    const blocks = new EntityBlockIndex();
    blocks.appendBatch(new Uint32Array([1]), new Uint32Array([ADDRESS]), new Uint32Array([0]), new Uint32Array([0]), new Uint32Array([file.size]));
    blocks.finalize();
    const store = new UnboundedDataStore(file, blocks, {
      lookupGuid: async () => [],
      lookupEntityRels: async () => ({ psetIds: [], typeIds: [] }),
    });
    await store.hydrateEntityAsync(SITE);
    assert.equal(store.isEntityHydrated(SITE), true);
    seedModel(MODEL_ID, ID_OFFSET, store, SITE);
    await settle();
    const container = render(<PropertiesPanel />);
    await advance(0);
    assert.ok(container.textContent?.includes('Plot'), 'the site itself is shown');
    assert.equal(addressSection(container), null);
    assert.ok(!container.textContent?.includes('SiteAddress'));
  });
});
