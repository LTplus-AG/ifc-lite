/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import type { IfcAttributeValue } from '@ifc-lite/data';
import { IfcParser } from './index.js';
import { getAttributeNamesForSchema } from './ifc-schema.js';
import { effectiveRelationshipEdges, resolveEffectiveRelationshipOverlay } from './effective-relationship-overlay.js';

const IFC = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,$);
#2=IFCBUILDING('0000000000000000000002',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCWALL('0000000000000000000003',$,'Old',$,$,$,$,$,$);
#4=IFCWALL('0000000000000000000004',$,'New',$,$,$,$,$,$);
#5=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#2,(#3));
ENDSEC;END-ISO-10303-21;`;

const IFC2X3_COVERS = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC2X3'));ENDSEC;
DATA;
#2=IFCSPACE('0000000000000000000002',$,'Space',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#3=IFCCOVERING('0000000000000000000003',$,'Covering',$,$,$,$,$,$,.FLOORING.);
#5=IFCRELCOVERSSPACES('0000000000000000000005',$,$,$,#2,(#3));
ENDSEC;END-ISO-10303-21;`;

const IFC_PROPERTY_SET = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#3=IFCWALL('0000000000000000000003',$,'Old',$,$,$,$,$,$);
#4=IFCWALL('0000000000000000000004',$,'New',$,$,$,$,$,$);
#20=IFCPROPERTYSET('0000000000000000000020',$,'First',$,());
#21=IFCPROPERTYSET('0000000000000000000021',$,'Second',$,());
#30=IFCRELDEFINESBYPROPERTIES('0000000000000000000030',$,$,$,(#3),(#20,#21));
ENDSEC;END-ISO-10303-21;`;

describe('effective relationship overlay (#5009)', () => {
  it('uses the model schema instead of a cross-schema attribute spelling', () => {
    expect(getAttributeNamesForSchema('IfcRelCoversSpaces', 'IFC2X3')[4]).toBe('RelatedSpace');
    expect(getAttributeNamesForSchema('IfcRelCoversSpaces', 'IFC4')[4]).toBe('RelatingSpace');
  });

  it('suppresses a parsed edge and resolves its named endpoint edit', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
    const named = new Map<number, ReadonlyMap<string, unknown>>([[5, new Map([['RelatedObjects', '#4']])]]);
    const overlay = resolveEffectiveRelationshipOverlay(store, {
      createdEntities: () => [],
      mutatedEntityIds: () => named.keys(),
      namedAttributes: id => named.get(id) ?? [],
      positionalAttributes: () => [] as Array<readonly [number, IfcAttributeValue]>,
      isDeleted: () => false,
    });
    expect(overlay.supersededSourceIds).toEqual(new Set([5]));
    expect(effectiveRelationshipEdges(overlay, () => false, 2, 'IfcRelAggregates')).toEqual([{
      relationshipId: 5,
      relationshipType: 'IfcRelAggregates',
      direction: 'forward',
      targetId: 4,
    }]);
  });

  it('uses the IFC2X3 schema slots when both endpoints start with Related', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC2X3_COVERS).buffer as ArrayBuffer);
    const overlay = resolveEffectiveRelationshipOverlay(store, {
      createdEntities: () => [],
      mutatedEntityIds: () => [5],
      namedAttributes: () => [['RelatedCoverings', ['#3']]],
      positionalAttributes: () => [] as Array<readonly [number, IfcAttributeValue]>,
      isDeleted: () => false,
    });
    expect(effectiveRelationshipEdges(overlay, () => false, 2, 'IfcRelCoversSpaces')).toEqual([{
      relationshipId: 5,
      relationshipType: 'IfcRelCoversSpaces',
      direction: 'forward',
      targetId: 3,
    }]);
  });

  it('retains every relating definition in an aggregate select', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC_PROPERTY_SET).buffer as ArrayBuffer);
    const overlay = resolveEffectiveRelationshipOverlay(store, {
      createdEntities: () => [],
      mutatedEntityIds: () => [30],
      namedAttributes: () => [['RelatedObjects', ['#4']]],
      positionalAttributes: () => [] as Array<readonly [number, IfcAttributeValue]>,
      isDeleted: () => false,
    });
    expect(effectiveRelationshipEdges(overlay, () => false, 4, 'IfcRelDefinesByProperties')).toEqual([
      { relationshipId: 30, relationshipType: 'IfcRelDefinesByProperties', direction: 'inverse', targetId: 20 },
      { relationshipId: 30, relationshipType: 'IfcRelDefinesByProperties', direction: 'inverse', targetId: 21 },
    ]);
    expect(effectiveRelationshipEdges(overlay, () => false, 21, 'IfcRelDefinesByProperties')).toEqual([
      { relationshipId: 30, relationshipType: 'IfcRelDefinesByProperties', direction: 'forward', targetId: 4 },
    ]);
  });

  it('matches export precedence when named and positional edits share a slot (#5009)', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
    const overlay = resolveEffectiveRelationshipOverlay(store, {
      createdEntities: () => [],
      mutatedEntityIds: () => [5],
      namedAttributes: () => [['RelatedObjects', ['#3']]],
      positionalAttributes: () => [[5, ['#4']]],
      isDeleted: () => false,
    });

    expect(effectiveRelationshipEdges(overlay, () => false, 2, 'IfcRelAggregates')).toEqual([{
      relationshipId: 5,
      relationshipType: 'IfcRelAggregates',
      direction: 'forward',
      targetId: 4,
    }]);
  });

  it('classifies a parsed relationship by its queued effective type (#5009 review)', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
    const overlay = resolveEffectiveRelationshipOverlay(store, {
      createdEntities: () => [],
      mutatedEntityIds: () => [5],
      namedAttributes: () => [],
      positionalAttributes: () => [],
      entityType: () => 'IfcRelNests',
      isDeleted: () => false,
    });

    expect(effectiveRelationshipEdges(overlay, () => false, 2, 'IfcRelAggregates')).toEqual([]);
    expect(effectiveRelationshipEdges(overlay, () => false, 2, 'IfcRelNests')).toEqual([{
      relationshipId: 5,
      relationshipType: 'IfcRelNests',
      direction: 'forward',
      targetId: 3,
    }]);
  });

  it('re-lays authored slots out by name when a relationship is retyped (#5009 review)', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
    // IfcRelAggregates(…, RelatingObject=#2, RelatedObjects=(#3)) retyped to
    // IfcRelDefinesByType(…, RelatedObjects, RelatingType): export carries
    // RelatedObjects over by name and leaves RelatingType unset, so a positional
    // read would invent a reversed edge #2 <- (#3) that the saved file never has.
    const unset = resolveEffectiveRelationshipOverlay(store, {
      createdEntities: () => [],
      mutatedEntityIds: () => [5],
      namedAttributes: () => [],
      positionalAttributes: () => [],
      entityType: () => 'IfcRelDefinesByType',
      isDeleted: () => false,
    });
    expect(unset.supersededSourceIds).toEqual(new Set([5]));
    expect(effectiveRelationshipEdges(unset, () => false, 2)).toEqual([]);
    expect(effectiveRelationshipEdges(unset, () => false, 3)).toEqual([]);

    const typed = resolveEffectiveRelationshipOverlay(store, {
      createdEntities: () => [],
      mutatedEntityIds: () => [5],
      namedAttributes: () => [['RelatingType', '#4']],
      positionalAttributes: () => [],
      entityType: () => 'IfcRelDefinesByType',
      isDeleted: () => false,
    });
    expect(effectiveRelationshipEdges(typed, () => false, 4, 'IfcRelDefinesByType')).toEqual([{
      relationshipId: 5,
      relationshipType: 'IfcRelDefinesByType',
      direction: 'forward',
      targetId: 3,
    }]);
    expect(effectiveRelationshipEdges(typed, () => false, 2)).toEqual([]);
  });

  it('includes a parsed non-relationship retyped into a relationship (#5009 review)', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
    const overlay = resolveEffectiveRelationshipOverlay(store, {
      createdEntities: () => [],
      mutatedEntityIds: () => [3],
      namedAttributes: () => [],
      positionalAttributes: () => [[4, '#2'], [5, ['#4']]],
      entityType: () => 'IfcRelAggregates',
      isDeleted: () => false,
    });

    expect(overlay.supersededSourceIds).toEqual(new Set());
    expect(effectiveRelationshipEdges(overlay, () => false, 2, 'IfcRelAggregates')).toEqual([{
      relationshipId: 3,
      relationshipType: 'IfcRelAggregates',
      direction: 'forward',
      targetId: 4,
    }]);
  });

  it('resolves bracketed STEP reference lists in named list edits and rejects malformed, positional, or single-slot lists (#16138)', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
    const run = (
      named: Array<readonly [string, unknown]>,
      positional: Array<readonly [number, IfcAttributeValue]> = [],
    ) => resolveEffectiveRelationshipOverlay(store, {
      createdEntities: () => [],
      mutatedEntityIds: () => [5],
      namedAttributes: () => named,
      positionalAttributes: () => positional,
      isDeleted: () => false,
    });

    for (const spelling of ['(#3,#4)', ' ( #3 , #4 ) ']) {
      const overlay = run([['RelatedObjects', spelling]]);
      expect(effectiveRelationshipEdges(overlay, () => false, 2, 'IfcRelAggregates')).toEqual([
        { relationshipId: 5, relationshipType: 'IfcRelAggregates', direction: 'forward', targetId: 3 },
        { relationshipId: 5, relationshipType: 'IfcRelAggregates', direction: 'forward', targetId: 4 },
      ]);
    }

    for (const invalid of ['(#3,foo)', '(#3,)', '#3,#4', '()']) {
      expect(effectiveRelationshipEdges(run([['RelatedObjects', invalid]]), () => false, 2, 'IfcRelAggregates')).toEqual([]);
    }

    // A bracketed list is not accepted in a single-reference slot.
    expect(effectiveRelationshipEdges(run([['RelatingObject', '(#2)']]), () => false, 2, 'IfcRelAggregates')).toEqual([]);

    // A positional string is exported quoted, never as a reference list — even if a named edit preceded it.
    expect(effectiveRelationshipEdges(run([], [[5, '(#3,#4)']]), () => false, 2, 'IfcRelAggregates')).toEqual([]);
    expect(effectiveRelationshipEdges(run([['RelatedObjects', '(#3,#4)']], [[5, '(#3,#4)']]), () => false, 2, 'IfcRelAggregates')).toEqual([]);
  });

  it('indexes overlay relationships once per overlay and preserves self-loop and duplicate endpoint edges (#16138)', () => {
    const relationships = Array.from({ length: 50 }, (_, index) => ({
      relationshipId: 1000 + index,
      relationshipType: index % 2 === 0 ? 'IfcRelAggregates' : 'IfcRelNests',
      relating: [100 + index],
      related: [200 + index],
    }));
    relationships.push({
      relationshipId: 2000,
      relationshipType: 'IfcRelAggregates',
      relating: [500, 500],
      related: [500, 501],
    });
    const overlay = { relationships, supersededSourceIds: new Set<number>() };
    const iterSpy = vi.spyOn(relationships, Symbol.iterator);

    for (let i = 0; i < 50; i++) {
      const edges = effectiveRelationshipEdges(overlay, () => false, 100 + i);
      expect(edges).toEqual([{
        relationshipId: 1000 + i,
        relationshipType: i % 2 === 0 ? 'IfcRelAggregates' : 'IfcRelNests',
        direction: 'forward',
        targetId: 200 + i,
      }]);
    }
    expect(effectiveRelationshipEdges(overlay, () => false, 9999)).toEqual([]);
    expect(effectiveRelationshipEdges(overlay, () => false, 500, 'IfcRelAggregates')).toEqual([
      { relationshipId: 2000, relationshipType: 'IfcRelAggregates', direction: 'forward', targetId: 500 },
      { relationshipId: 2000, relationshipType: 'IfcRelAggregates', direction: 'forward', targetId: 501 },
      { relationshipId: 2000, relationshipType: 'IfcRelAggregates', direction: 'inverse', targetId: 500 },
      { relationshipId: 2000, relationshipType: 'IfcRelAggregates', direction: 'inverse', targetId: 500 },
    ]);
    // Only the initial index build iterated the full relationship list.
    expect(iterSpy).toHaveBeenCalledTimes(1);
  });
});
