/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A lining set read through a `MetadataReadView` is the view's current record,
 * not the source one, like an ordinary set read through the same view (#12375).
 */

import { describe, it, expect } from 'vitest';
import {
  IfcParser,
  extractPredefinedPropertySetNames,
  extractPropertiesOnDemand,
  extractTypeEntityOwnProperties,
  extractTypePropertiesOnDemand,
} from '../src/index.js';
import { EntityExtractor } from '../src/entity-extractor.js';
import { extractPsetsFromIds } from '../src/on-demand-extractors.js';
import { readPropertySets } from '../src/current-property-sets.js';
import type { MetadataReadView } from '../src/effective-metadata-record.js';

const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-12-02T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,900.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,100.,50.,$,$,$,$,$,$,$,$,$,$,$);
#27=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
#30=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT5',$,'D2',$,$,$,$,$,2100.,900.,$,$,$);
#31=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU7',$,'Own Lining',$,70.,$,$,$,$,$,$,$,$,$,$,$,$);
#32=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bV7',$,$,$,(#30),#31);
ENDSEC;
END-ISO-10303-21;
`;

async function parse() {
  return new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer.slice(0) as ArrayBuffer);
}

function viewEditing(
  id: number,
  edits: Record<number, unknown>,
  namedEdits?: Record<number, Array<{ name: string; value: string }>>,
): MetadataReadView {
  return {
    isDeleted: () => false, getNewEntities: () => [], getNewEntity: () => null,
    getPositionalMutationsForEntity: (entityId) => entityId === id ? new Map(Object.entries(edits).map(([k, v]) => [Number(k), v])) as never : null,
    getAttributeMutationsForEntity: (entityId) => namedEdits?.[entityId] ?? [],
    getMutationRevision: () => 1, getAttributeOverrideEntityIds: () => [], getTombstones: () => new Set(),
  };
}

describe('predefined property sets read through a metadata view (#12375)', () => {
  it('returns the view\'s edited Name and LiningDepth, not the source values', async () => {
    const store = await parse();
    const extractor = new EntityExtractor(store.source);
    // Positional slots of IfcDoorLiningProperties: 2 Name, 4 LiningDepth.
    const view = viewEditing(21, { 2: 'Renamed Lining', 4: 200 });
    const [set] = extractPsetsFromIds(store, extractor, [21], view);
    expect(set.name).toBe('Renamed Lining');
    expect(set.properties.find((p) => p.name === 'LiningDepth')?.value).toBe(200);
    expect(set.predefined).toBe(true);
  });

  it('control: without a view the source values are read', async () => {
    const store = await parse();
    const [set] = extractPsetsFromIds(store, new EntityExtractor(store.source), [21]);
    expect(set.name).toBe('Door Lining');
    expect(set.properties.find((p) => p.name === 'LiningDepth')?.value).toBe(100);
  });

  it('control: a view that edits nothing reads the source values', async () => {
    const store = await parse();
    const [set] = extractPsetsFromIds(store, new EntityExtractor(store.source), [21], viewEditing(99, {}));
    expect(set.properties.find((p) => p.name === 'LiningDepth')?.value).toBe(100);
  });

  it('scope: an occurrence\'s own lining set assigned through IfcRelDefinesByProperties is not read', async () => {
    const store = await parse();
    const own = extractPropertiesOnDemand(store, 30);
    // The relationship index keeps IfcPropertySet only, so the id never reaches extractPsetsFromIds.
    expect(own).toEqual([]);
  });

  it('scope: the view path does not read an occurrence\'s own lining set either, as the source path does not', async () => {
    const store = await parse();
    const view = viewEditing(99, {});
    expect(readPropertySets(store, 30, view)).toEqual([]);
    // The type's own lining set is still read through the same view.
    expect(readPropertySets(store, 20, view).map((set) => set.name)).toEqual(['Door Lining']);
    // The edit-guard name lookup still sees occurrence-attached lining records so edits cannot duplicate them.
    expect(extractPredefinedPropertySetNames(store, 30, view)).toEqual(['Own Lining']);
  });

  it('reads a door or window type\'s predefined lining/panel set attached only through IfcRelDefinesByProperties', async () => {
    const relOnly = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-12-06T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,900.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,$,$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,100.,50.,$,$,$,$,$,$,$,$,$,$,$);
#22=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'Empty Lining',$,$,$,$,$,$,$,$,$,$,$,$,$,$);
#23=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bV1',$,$,$,(#20),#21);
#24=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bV9',$,$,$,(#20),#22);
#27=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
#40=IFCWINDOW('0Bd9sN2uK6fQ1oM5lR3zT1',$,'W1',$,$,$,$,$,1200.,900.,$,$,$);
#41=IFCWINDOWTYPE('2Yv7qL0sH4bN9mK3jP1xR9',$,'WT',$,$,$,$,$,$,.WINDOW.,.SINGLE_PANEL.,$,$);
#42=IFCWINDOWLININGPROPERTIES('3Eg2vQ5xN9iT4rP8oU6cW1',$,'Window Lining',$,60.,30.,$,$,$,$,$,$,$,$,$,$);
#43=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bV3',$,$,$,(#41),#42);
#44=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV4',$,$,$,(#40),#41);
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(relOnly).buffer as ArrayBuffer);
    const view = viewEditing(99, {});

    // View reads and predefined-name lookup include IfcRelDefinesByProperties-attached records on types.
    expect(readPropertySets(store, 20, view).map((s) => [s.name, s.predefined])).toEqual([['Door Lining', true]]);
    expect(extractPredefinedPropertySetNames(store, 20, view)).toEqual(['Door Lining', 'Empty Lining']);
    expect(readPropertySets(store, 41, view).map((s) => [s.name, s.predefined])).toEqual([['Window Lining', true]]);
    expect(extractPredefinedPropertySetNames(store, 41, view)).toEqual(['Window Lining']);

    // Source (non-view) type extractors match the view path.
    expect(extractTypeEntityOwnProperties(store, 20).map((s) => [s.name, s.predefined])).toEqual([['Door Lining', true]]);
    expect(extractTypePropertiesOnDemand(store, 10)?.properties.map((s) => [s.name, s.predefined])).toEqual([['Door Lining', true]]);
    expect(extractTypeEntityOwnProperties(store, 41).map((s) => [s.name, s.predefined])).toEqual([['Window Lining', true]]);
    expect(extractTypePropertiesOnDemand(store, 40)?.properties.map((s) => [s.name, s.predefined])).toEqual([['Window Lining', true]]);
  });

  it('preserves quoted Name values (.T. and .Lining.) on both source and overlay view reads while keeping enum display normalization (#12375)', async () => {
    const quotedIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-12-09T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21,#22,#23),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'.T.',$,100.,$,$,$,$,$,$,$,$,$,$,$,$);
#22=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'.Lining.',$,80.,$,$,$,$,$,$,$,$,$,$,$,$);
#23=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU3',$,'Door Panel',$,40.,.SWINGING.,0.9,.RIGHT.,$);
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(quotedIfc).buffer.slice(0) as ArrayBuffer);
    const extractor = new EntityExtractor(store.source);

    // Source records read through a no-op view preserve '.T.' and '.Lining.', while enum property values stay normalized.
    const noopView = viewEditing(99, {});
    const fromNoopView = readPropertySets(store, 20, noopView);
    expect(fromNoopView.map((s) => s.name)).toEqual(['.T.', '.Lining.', 'Door Panel']);
    expect(fromNoopView[0].properties).toMatchObject([{ name: 'LiningDepth', value: 100 }]);
    expect(fromNoopView[1].properties).toMatchObject([{ name: 'LiningDepth', value: 80 }]);
    expect(fromNoopView[2].properties.find((p) => p.name === 'PanelOperation')?.value).toBe('SWINGING');

    // Overlay edits setting Name to '.T.' and '.Lining.' preserve raw Name without display normalization.
    const editView = viewEditing(99, {}, {
      21: [{ name: 'Name', value: '.Lining.' }],
      22: [{ name: 'Name', value: '.T.' }],
      23: [{ name: 'Name', value: '.T.' }],
    });
    const editedSets = extractPsetsFromIds(store, extractor, [21, 22, 23], editView);
    expect(editedSets.map((s) => s.name)).toEqual(['.Lining.', '.T.', '.T.']);
    expect(editedSets[2].properties.find((p) => p.name === 'PanelPosition')?.value).toBe('RIGHT');
    expect(readPropertySets(store, 20, editView).map((s) => s.name)).toEqual(['.Lining.', '.T.', '.T.']);
  });
});
