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
  EntityExtractor,
  IfcParser,
  extractPredefinedPropertySetNames,
  extractPropertiesOnDemand,
  extractTypeEntityOwnProperties,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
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

    // Reparse and follow #60's HasPropertySets references directly to confirm ownership and payload.
    const reparsed = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer);
    const extractor = new EntityExtractor(reparsed.source);
    const typeRef = reparsed.entityIndex.byId.get(60);
    expect(typeRef).toBeDefined();
    const hasPropertySets = extractor.extractEntity(typeRef!)?.attributes?.[5];
    expect(Array.isArray(hasPropertySets)).toBe(true);
    const ownedIds = (hasPropertySets as unknown[]).filter((id): id is number => typeof id === 'number');
    expect(ownedIds).toHaveLength(2);
    expect(ownedIds.map((id) => reparsed.entityIndex.byId.get(id)?.type.toUpperCase()).sort()).toEqual([
      'IFCDOORLININGPROPERTIES',
      'IFCPROPERTYSET',
    ]);
    const liningId = ownedIds.find((id) => reparsed.entityIndex.byId.get(id)?.type.toUpperCase() === 'IFCDOORLININGPROPERTIES')!;
    const liningAttrs = extractor.extractEntity(reparsed.entityIndex.byId.get(liningId)!)?.attributes;
    expect(liningAttrs?.[0]).toBe('1Ce0tO3vL7gR2pN6mS4aU1');
    expect(liningAttrs?.[2]).toBe('Door Lining');
    expect(liningAttrs?.[4]).toBe(0.1);
    expect(liningAttrs?.[5]).toBe(0.05);
    const psetId = ownedIds.find((id) => reparsed.entityIndex.byId.get(id)?.type.toUpperCase() === 'IFCPROPERTYSET')!;
    const psetAttrs = extractor.extractEntity(reparsed.entityIndex.byId.get(psetId)!)?.attributes;
    expect(psetAttrs?.[2]).toBe('Door Lining');
    const propIds = Array.isArray(psetAttrs?.[4]) ? psetAttrs[4].filter((id): id is number => typeof id === 'number') : [];
    expect(propIds).toHaveLength(1);
    const propAttrs = extractor.extractEntity(reparsed.entityIndex.byId.get(propIds[0])!)?.attributes;
    expect(propAttrs?.[0]).toBe('Reference');
    expect(propAttrs?.[2]).toEqual(['IFCIDENTIFIER', 'D-02']);
    const ownedSets = extractTypeEntityOwnProperties(reparsed, 60);
    expect(ownedSets.find((s) => s.predefined)).toMatchObject({
      name: 'Door Lining',
      globalId: '1Ce0tO3vL7gR2pN6mS4aU1',
      predefined: true,
    });
    expect(ownedSets.find((s) => s.predefined)?.properties.map((p) => [p.name, p.value])).toEqual([
      ['LiningDepth', 0.1],
      ['LiningThickness', 0.05],
    ]);
    expect(ownedSets.find((s) => !s.predefined)).toMatchObject({
      name: 'Door Lining',
    });
    expect(ownedSets.find((s) => !s.predefined)?.properties.map((p) => [p.name, p.value])).toEqual([
      ['Reference', 'D-02'],
    ]);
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

  it('preserves predefined status in overlayPropertyBase when exporting an overlay-created door with a same-named ordinary edit', async () => {
    const sameNameIfc = IFC
      .replace("#23=IFCPROPERTYSET('1Ce0tO3vL7gR2pN6mS4aU2',$,'Pset_DoorCommon',$,(#22));", "#23=IFCPROPERTYSET('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Lining',$,(#22));");
    const { store, view, exportText } = await setup(sameNameIfc);
    new StoreEditor(store, view);
    const created = view.createEntity('IfcDoor', ['0copyDoorGlobalId00001', null, 'Copy', null, null, null, null, null, 2.1, 0.9, null, null, null]).expressId;
    view.createEntity('IfcRelDefinesByProperties', ['0copyRelGlobalId000001', null, null, null, [`#${created}`], '#21']);
    view.createEntity('IfcRelDefinesByProperties', ['0copyRelGlobalId000002', null, null, null, [`#${created}`], '#23']);
    view.setProperty(created, 'Door Lining', 'Reference', 'D-COPY', PropertyValueType.Identifier);

    const text = exportText();
    expect(text).toContain("IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,0.1,0.05");
    expect(text).toContain("'D-COPY'");
    expect(text).not.toMatch(/IFCPROPERTYSINGLEVALUE\('LiningDepth'/);
  });
});
