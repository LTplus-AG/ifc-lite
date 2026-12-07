/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A door type's `IfcDoorLiningProperties` reads as a property set (#12375) but
 * is read-only: an edit is refused and the export stays what it was, instead of
 * gaining an `IfcPropertySet` named like the lining.
 */

import { describe, expect, it } from 'vitest';
import {
  IfcParser,
  extractPredefinedPropertySetNames,
  extractPropertiesOnDemand,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('lining.ifc','2026-12-02T00:00:00',(''),(''),'test','test','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,#9);
#9=IFCUNITASSIGNMENT((#10));
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCDOOR('2Z2BGIG3j5fRzbeoRb82L1',$,'D1',$,$,$,$,$,2.1,0.9,$,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,0.1,0.05,$,$,$,$,$,$,$,$,$,$,$);
#22=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('D-01'),$);
#23=IFCPROPERTYSET('1Ce0tO3vL7gR2pN6mS4aU2',$,'Pset_DoorCommon',$,(#22));
#60=IFCDOORTYPE('02noD_fgv7DRHMvfv0SV01',$,'DT',$,$,(#21,#23),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#61=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#20),#60);
ENDSEC;
END-ISO-10303-21;`;

async function setup(source = IFC): Promise<{ store: IfcDataStore; view: MutablePropertyView; exportText: () => string }> {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const view = new MutablePropertyView(null, 'test-model');
  // The viewer's and the SDK's wiring: a current-view read, which lists a type's own sets.
  view.setOnDemandExtractor((id, current = view, occurrenceId = id) => extractPropertiesOnDemand(store, id, current, occurrenceId));
  view.setPredefinedSetNames((id, occurrenceId, current = view) => extractPredefinedPropertySetNames(store, id, current, occurrenceId));
  const exportText = () => new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, timeStamp: '2026-12-06T08:00:00' }).content);
  return { store, view, exportText };
}

describe('exporting beside a door type\'s predefined set (#12375)', () => {
  it('lists the lining as a predefined set next to the ordinary one', async () => {
    const { view } = await setup();
    const sets = view.getForEntity(60);
    expect(sets.map((s) => [s.name, s.predefined])).toEqual([['Door Lining', true], ['Pset_DoorCommon', undefined]]);
  });

  it('refuses an edit to the lining and exports exactly what an unedited model exports', async () => {
    const { view, exportText } = await setup();
    const unedited = exportText();
    expect(() => view.setProperty(60, 'Door Lining', 'LiningDepth', 0.2, PropertyValueType.Real)).toThrow(/predefined property set/);
    expect(() => view.deleteProperty(60, 'Door Lining', 'LiningDepth')).toThrow(/predefined property set/);
    expect(() => view.deletePropertySet(60, 'Door Lining')).toThrow(/predefined property set/);
    expect(exportText()).toBe(unedited);
    expect(unedited).toContain("IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1'");
    expect(unedited).not.toMatch(/IFCPROPERTYSET\([^)]*'Door Lining'/);
  });

  it('control: an edit to the ordinary set still exports and leaves the lining a lining', async () => {
    const { view, exportText } = await setup();
    const unedited = exportText();
    view.setProperty(60, 'Pset_DoorCommon', 'Reference', 'D-02', PropertyValueType.Identifier);
    const text = exportText();
    expect(text).not.toBe(unedited);
    expect(text).toContain('D-02');
    expect(text).toContain("IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1'");
    expect(text).not.toMatch(/IFCPROPERTYSET\([^)]*'Door Lining'/);
  });

  it('same name: editing an ordinary namesake keeps the lining and exports one ordinary set carrying the edit', async () => {
    const sameName = IFC
      .replace("#23=IFCPROPERTYSET('1Ce0tO3vL7gR2pN6mS4aU2',$,'Pset_DoorCommon',$,(#22));", "#23=IFCPROPERTYSET('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Lining',$,(#22));");
    expect(sameName).not.toBe(IFC);
    const { view, exportText } = await setup(sameName);
    expect(view.getForEntity(60).map((s) => [s.name, s.predefined])).toEqual([['Door Lining', true], ['Door Lining', undefined]]);
    const unedited = exportText();
    view.setProperty(60, 'Door Lining', 'Reference', 'D-02', PropertyValueType.Identifier);
    const text = exportText();
    expect(text).not.toBe(unedited);
    // The original lining record survives untouched, and was not regenerated as an ordinary set.
    expect(text).toContain("IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,0.1,0.05");
    const ordinary = text.match(/IFCPROPERTYSET\([^\n]*'Door Lining'[^\n]*/g) ?? [];
    expect(ordinary.length).toBe(1);
    // Only the ordinary set exports the edited property; the lining's own attributes are not turned into properties.
    expect(text.match(/'D-02'/g)?.length).toBe(1);
    expect(text).not.toMatch(/IFCPROPERTYSINGLEVALUE\('LiningDepth'/);
  });

  it('refuses edits and avoids duplicate ordinary export when a type or occurrence lining is attached only through IfcRelDefinesByProperties', async () => {
    const relOnlyIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('lining-rel.ifc','2026-12-06T00:00:00',(''),(''),'test','test','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,#9);
#9=IFCUNITASSIGNMENT((#10));
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCDOOR('2Z2BGIG3j5fRzbeoRb82L1',$,'D1',$,$,$,$,$,2.1,0.9,$,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,0.1,0.05,$,$,$,$,$,$,$,$,$,$,$);
#24=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU4',$,'Own Lining',$,0.07,$,$,$,$,$,$,$,$,$,$,$,$);
#60=IFCDOORTYPE('02noD_fgv7DRHMvfv0SV01',$,'DT',$,$,$,$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#61=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#20),#60);
#62=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bV3',$,$,$,(#60),#21);
#63=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bV4',$,$,$,(#20),#24);
ENDSEC;
END-ISO-10303-21;`;
    const { view, exportText } = await setup(relOnlyIfc);
    const unedited = exportText();

    // Type lining attached via IfcRelDefinesByProperties is visible in the view read and refused on edit.
    expect(view.getForEntity(60).map((s) => [s.name, s.predefined])).toEqual([['Door Lining', true]]);
    expect(() => view.setProperty(60, 'Door Lining', 'LiningDepth', 0.2, PropertyValueType.Real)).toThrow(/predefined property set/);
    expect(() => view.deleteProperty(60, 'Door Lining', 'LiningDepth')).toThrow(/predefined property set/);
    expect(() => view.deletePropertySet(60, 'Door Lining')).toThrow(/predefined property set/);

    // Occurrence lining attached via IfcRelDefinesByProperties is also refused so export cannot emit a duplicate set.
    expect(() => view.setProperty(20, 'Own Lining', 'LiningDepth', 0.2, PropertyValueType.Real)).toThrow(/predefined property set/);

    expect(exportText()).toBe(unedited);
    expect(unedited).not.toMatch(/IFCPROPERTYSET\([^)]*'Door Lining'/);
    expect(unedited).not.toMatch(/IFCPROPERTYSET\([^)]*'Own Lining'/);
  });
});
