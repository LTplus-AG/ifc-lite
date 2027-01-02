/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '../src/ifc-parser.js';
import { EntityExtractor } from '../src/entity-extractor.js';
import { effectiveMetadataRecord, guardedMetadataRecord } from '../src/effective-metadata-record.js';
import { RelationshipReadBudget } from '../src/type-relationship-limits.js';
import { getSchemaRegistryForVersion } from '../src/generated/schema-registry-by-version.js';
import { EMPTY_SOURCE_BYTES } from '../src/source-bytes.js';

async function fixture(wallName = 'Source wall', extraWalls = 0) {
  const bytes = new TextEncoder().encode([
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('Test'),'2;1');",
    "FILE_NAME('test.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    `#1=IFCWALL('0000000000000000000001',$,'${wallName}',$,$,$,$,$,$);`,
    "#2=IFCWALL('0000000000000000000002',$,'Other wall',$,$,$,$,$,$);",
    "#3=IFCRELDEFINESBYTYPE('0000000000000000000003',$,$,$,((#1),#2),#4);",
    "#4=IFCWALLTYPE('0000000000000000000004',$,'Wall type',$,$,$,$,$,$,.NOTDEFINED.);",
    "#5=IFCRELDEFINESBYTYPE('0000000000000000000005',$,$,(#2),(#1,#1),#4);",
    "#6=IFCPROJECT('0000000000000000000006',$,'Project',$,$,$,$,$,$);",
    ...Array.from({ length: extraWalls }, (_, i) =>
      `#${100 + i}=IFCWALL('${String(100 + i).padStart(22, '0')}',$,'Extra wall',$,$,$,$,$,$);`),
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n'));
  const store = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties, 'fixture');
  view.configureExpressIdAllocator(() => 10);
  return { store, view };
}

afterEach(() => vi.restoreAllMocks());

describe('effective metadata across edits (#15259)', () => {
  it('decodes an unchanged source row once through edit, undo and redo', async () => {
    const { store, view } = await fixture();
    const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    const name = (id: number) => effectiveMetadataRecord(store, id, view)?.attributes[2];

    expect(name(1)).toBe('Source wall');
    expect(name(2)).toBe('Other wall');
    view.setAttribute(2, 'Name', 'Renamed', 'Other wall');
    expect(name(1)).toBe('Source wall');
    expect(name(2)).toBe('Renamed');
    view.removeAttributeMutation(2, 'Name');
    expect(name(1)).toBe('Source wall');
    expect(name(2)).toBe('Other wall');
    view.setAttribute(2, 'Name', 'Renamed', 'Other wall');
    expect(name(1)).toBe('Source wall');
    expect(name(2)).toBe('Renamed');
    view.setAttribute(2, 'Name', 'Renamed again', 'Renamed');
    expect(name(1)).toBe('Source wall');
    expect(name(2)).toBe('Renamed again');

    expect(decode.mock.calls.filter(([ref]) => ref.expressId === 1)).toHaveLength(1);
  });

  it('respects positional changes, retypes, tombstones and a new or replaced view', async () => {
    const { store, view } = await fixture();
    const read = (id: number) => effectiveMetadataRecord(store, id, view);

    expect(read(1)?.attributes[2]).toBe('Source wall');
    view.setPositionalAttribute(1, 2, 'Positional');
    expect(read(1)?.attributes[2]).toBe('Positional');
    view.removePositionalMutation(1, 2);
    expect(read(1)?.attributes[2]).toBe('Source wall');
    view.setEntityType(1, 'IfcSlab');
    expect(read(1)?.type).toBe('IfcSlab');
    view.deleteEntity(1);
    expect(read(1)).toBeNull();
    view.restoreFromTombstone(1);
    expect(read(1)?.type).toBe('IfcSlab');

    const added = view.createEntity('IfcWall', [null, null, 'Added']);
    expect(read(added.expressId)?.attributes[2]).toBe('Added');
    view.setEntityAlias(added.expressId, 2);
    expect(read(added.expressId)?.attributes[2]).toBe('Added');
    expect(read(2)?.attributes[2]).toBe('Other wall');

    const replacement = new MutablePropertyView(store.properties, 'fixture');
    expect(effectiveMetadataRecord(store, 1, replacement)?.type).toBe('IfcWall');
    replacement.setAttribute(2, 'Name', 'Second view');
    expect(effectiveMetadataRecord(store, 2, replacement)?.attributes[2]).toBe('Second view');
    expect(read(2)?.attributes[2]).toBe('Other wall');
  });

  it('reads the current schema definition and preserves earlier names', async () => {
    const { store, view } = await fixture();
    const registry = getSchemaRegistryForVersion('IFC4');
    const wall = registry.entities.IfcWall;
    const previous = effectiveMetadataRecord(store, 1, view);
    expect(previous?.names[2]).toBe('Name');
    try {
      registry.entities.IfcWall = {
        ...wall,
        allAttributes: wall.allAttributes?.map(attribute =>
          attribute.name === 'Name' ? { ...attribute, name: 'ExtendedName' } : attribute),
      };
      view.setAttribute(2, 'Description', 'Unrelated edit');
      expect(effectiveMetadataRecord(store, 1, view)?.names[2]).toBe('ExtendedName');
      expect(previous?.names[2]).toBe('Name');
    } finally {
      registry.entities.IfcWall = wall;
    }
  });

  it('does not take records across source, index, schema or table replacements', async () => {
    const { store, view } = await fixture();
    const { store: replacement } = await fixture('Other source');
    const reads = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    const read = () => effectiveMetadataRecord(store, 1, view);
    expect(read()?.attributes[2]).toBe('Source wall');

    store.schemaVersion = 'IFC2X3';
    view.setAttribute(2, 'Name', 'With different schema');
    expect(read()?.names).not.toContain('PredefinedType');

    store.properties = replacement.properties;
    view.setAttribute(2, 'Name', 'With different property table');
    expect(read()?.attributes[2]).toBe('Source wall');

    store.deferredEntityIndex = replacement.entityIndex.byId;
    view.setAttribute(2, 'Name', 'With deferred index');
    expect(read()?.attributes[2]).toBe('Source wall');

    store.entityIndex = replacement.entityIndex;
    store.source = replacement.source;
    view.setAttribute(2, 'Name', 'With different source');
    expect(read()?.attributes[2]).toBe('Other source');
    expect(reads.mock.calls.filter(([ref]) => ref.expressId === 1)).toHaveLength(5);
  });

  it('does not take records across accessor, loading or source-kind changes', async () => {
    const { store, view } = await fixture();
    const read = () => effectiveMetadataRecord(store, 1, view);
    const nativeRead = store.getEntity;
    expect(read()?.attributes[2]).toBe('Source wall');
    store.getEntity = () => ({ expressId: 1, type: 'IFCWALL', attributes: [null, null, 'Custom row'] });
    view.setAttribute(2, 'Name', 'With custom accessor');
    expect(read()?.attributes[2]).toBe('Custom row');
    store.getEntity = nativeRead;
    store.relationshipsPending = true;
    view.setAttribute(2, 'Name', 'While loading');
    expect(read()?.attributes[2]).toBe('Source wall');
    const reads = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    delete store.relationshipsPending;
    view.setAttribute(2, 'Name', 'After loading');
    expect(read()?.attributes[2]).toBe('Source wall');
    store.sourceKind = 'tabular';
    view.setAttribute(2, 'Name', 'Tabular');
    expect(read()?.attributes[2]).toBe('Source wall');
    expect(reads.mock.calls.filter(([ref]) => ref.expressId === 1)).toHaveLength(2);
    store.source = EMPTY_SOURCE_BYTES;
    view.setAttribute(2, 'Name', 'Source-free');
    expect(read()?.attributes).toEqual([]);
  });

  it('reads a supplied source snapshot without retaining it in later revisions', async () => {
    const { store, view } = await fixture();
    const read = () => effectiveMetadataRecord(store, 1, view);
    expect(read()?.attributes[2]).toBe('Source wall');
    view.setAttribute(2, 'Name', 'Unrelated edit');
    expect(effectiveMetadataRecord(store, 1, view, {
      type: 'IFCWALL', attributes: [null, null, 'Snapshot'], names: [],
    })?.attributes[2]).toBe('Snapshot');
    expect(read()?.attributes[2]).toBe('Snapshot');
    view.setAttribute(2, 'Name', 'Another edit');
    expect(read()?.attributes[2]).toBe('Source wall');
  });

  it('invalidates remaining source rows if the accessor changes within a revision', async () => {
    const { store, view } = await fixture();
    expect(effectiveMetadataRecord(store, 1, view)?.attributes[2]).toBe('Source wall');
    expect(effectiveMetadataRecord(store, 2, view)?.attributes[2]).toBe('Other wall');
    view.setAttribute(6, 'Name', 'Edited project');
    expect(effectiveMetadataRecord(store, 1, view)?.attributes[2]).toBe('Source wall');

    store.getEntity = expressId => ({ expressId, type: 'IFCWALL', attributes: [null, null, 'Replacement'] });
    expect(effectiveMetadataRecord(store, 2, view)?.attributes[2]).toBe('Replacement');
  });

  it('still reuses unchanged rows after another edit in a view with 300 renamed rows', async () => {
    const { store, view } = await fixture('Source wall', 300);
    const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    for (let id = 100; id < 400; id++) view.setAttribute(id, 'Name', 'Renamed');
    for (let id = 100; id < 400; id++) expect(effectiveMetadataRecord(store, id, view)?.attributes[2]).toBe('Renamed');
    expect(effectiveMetadataRecord(store, 1, view)?.attributes[2]).toBe('Source wall');
    decode.mockClear();

    view.setAttribute(100, 'Name', 'Renamed again');
    for (let id = 100; id < 400; id++) {
      expect(effectiveMetadataRecord(store, id, view)?.attributes[2]).toBe(id === 100 ? 'Renamed again' : 'Renamed');
    }
    expect(effectiveMetadataRecord(store, 1, view)?.attributes[2]).toBe('Source wall');
    expect(decode).toHaveBeenCalledTimes(300);
  });

  it.each(['guarded', 'supplied', 'missing'])('keeps reuse after 300 %s reads', async kind => {
    const { store, view } = await fixture('Source wall', kind === 'missing' ? 0 : 300);
    const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    expect(effectiveMetadataRecord(store, 1, view)?.attributes[2]).toBe('Source wall');
    view.setAttribute(2, 'Name', 'Unrelated edit');
    for (let id = 100; id < 400; id++) {
      if (kind === 'guarded') {
        expect(guardedMetadataRecord(store, id, view, undefined, () => () => true)?.attributes[2]).toBe('Extra wall');
      } else if (kind === 'supplied') {
        expect(effectiveMetadataRecord(store, id, view, {
          type: 'IFCWALL', attributes: [null, null, 'Snapshot'], names: [],
        })?.attributes[2]).toBe('Snapshot');
      } else {
        expect(effectiveMetadataRecord(store, id, view)).toBeNull();
      }
    }
    expect(effectiveMetadataRecord(store, 1, view)?.attributes[2]).toBe('Source wall');
    expect(decode.mock.calls.filter(([ref]) => ref.expressId === 1)).toHaveLength(1);
  });

  it('refreshes names once for reused and fresh rows across the 256-miss limit (#15344, #15357)', async () => {
    const { store, view } = await fixture('Source wall', 256);
    const { entities } = getSchemaRegistryForVersion('IFC4');
    const wall = entities.IfcWall;
    const read = (id: number) => effectiveMetadataRecord(store, id, view);
    expect(read(1)?.names[2]).toBe('Name');
    expect(read(2)?.names[2]).toBe('Name');
    view.setAttribute(6, 'Name', 'Edited project');
    try {
      entities.IfcWall = {
        ...wall,
        allAttributes: wall.allAttributes?.map(a => a.name === 'Name' ? { ...a, name: 'UpdatedName' } : a),
      };
      const keys = vi.spyOn(Object, 'keys');
      const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
      for (let id = 100; id < 355; id++) expect(read(id)?.attributes[2]).toBe('Extra wall');
      expect(read(1)?.names[2]).toBe('UpdatedName');
      expect(read(355)?.attributes[2]).toBe('Extra wall');
      expect(read(2)?.names[2]).toBe('UpdatedName');
      expect(decode.mock.calls.filter(([ref]) => ref.expressId <= 2).map(([ref]) => ref.expressId)).toEqual([2]);
      expect(keys.mock.calls.filter(([target]) => Object.hasOwn(target, 'IfcWall'))).toHaveLength(1);
    } finally {
      entities.IfcWall = wall;
    }
  });

  it('releases the previous query when the new revision reads different rows', async () => {
    const { store, view } = await fixture('Source wall', 300);
    const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    expect(effectiveMetadataRecord(store, 1, view)?.attributes[2]).toBe('Source wall');
    view.setAttribute(2, 'Name', 'Unrelated edit');
    for (let id = 100; id < 400; id++) {
      expect(effectiveMetadataRecord(store, id, view)?.attributes[2]).toBe('Extra wall');
    }
    expect(effectiveMetadataRecord(store, 1, view)?.attributes[2]).toBe('Source wall');
    expect(decode.mock.calls.filter(([ref]) => ref.expressId === 1)).toHaveLength(2);
  });

  it('applies fresh budgets before returning nested or unexpected top-level arrays', async () => {
    const { store, view } = await fixture();
    expect(effectiveMetadataRecord(store, 3, view)?.attributes[4]).toEqual([[1], 2]);
    expect(effectiveMetadataRecord(store, 5, view)?.attributes.slice(3, 5)).toEqual([[2], [1, 1]]);
    view.setAttribute(2, 'Name', 'Unrelated edit');

    const readable = new RelationshipReadBudget(2);
    expect(guardedMetadataRecord(store, 3, view, undefined, readable.chargeReadableMembers)?.attributes[4]).toEqual([[], 2]);
    expect(() => guardedMetadataRecord(store, 3, view, undefined, readable.chargeReadableMembers))
      .toThrow('Native type relationship references exceed the read limit of 2 references');
    const strict = new RelationshipReadBudget(4);
    expect(() => guardedMetadataRecord(store, 3, view, undefined, strict.chargeMembers))
      .toThrow('Unexpected aggregate in a type relationship');
    expect(() => guardedMetadataRecord(store, 5, view, undefined, strict.chargeMembers))
      .toThrow('Unexpected aggregate in a type relationship');

    // A read that skips an aggregate never provides the full row for later reads.
    expect(effectiveMetadataRecord(store, 3, view)?.attributes[4]).toEqual([[1], 2]);
  });

  it('never serves a kept record for an edited/renamed property set, renamed member, or retyped predefinedType (#14891)', async () => {
    const bytes = new TextEncoder().encode([
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('Test'),'2;1');",
      "FILE_NAME('test.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCWALL('0000000000000000000001',$,'Source wall',$,$,$,$,$,.STANDARD.);",
      "#2=IFCWALL('0000000000000000000002',$,'Untouched wall',$,$,$,$,$,.STANDARD.);",
      "#10=IFCPROPERTYSINGLEVALUE('GrossPlannedArea',$,IFCREAL(12.),$);",
      "#11=IFCPROPERTYSET('0000000000000000000011',$,'Pset_SpaceCommon','#12',(#10));",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n'));
    const store = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(store.properties, 'fixture');
    const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');

    // Warm revision-0 sourceRows cache for all four records.
    expect(effectiveMetadataRecord(store, 1, view)?.attributes[8]).toBe('.STANDARD.');
    expect(effectiveMetadataRecord(store, 2, view)?.attributes[2]).toBe('Untouched wall');
    expect(effectiveMetadataRecord(store, 10, view)?.attributes[0]).toBe('GrossPlannedArea');
    expect(effectiveMetadataRecord(store, 11, view)?.attributes.slice(2, 4)).toEqual(['Pset_SpaceCommon', '#12']);

    // Rename and edit the cached property set and member, and retype the cached wall with a new predefinedType.
    view.setAttribute(11, 'Name', 'Pset_CustomSpace');
    view.setAttribute(11, 'Description', '');
    view.setAttribute(10, 'Name', 'BudgetArea');
    view.setEntityType(1, 'IfcWall', 'SHEAR');

    expect(effectiveMetadataRecord(store, 11, view)?.attributes.slice(2, 4)).toEqual(['Pset_CustomSpace', '']);
    expect(effectiveMetadataRecord(store, 10, view)?.attributes[0]).toBe('BudgetArea');
    expect(effectiveMetadataRecord(store, 1, view)?.attributes[8]).toBe('.SHEAR.');
    expect(effectiveMetadataRecord(store, 2, view)?.attributes[2]).toBe('Untouched wall');

    // Cross-class retype with predefinedType also bypasses any kept source row.
    view.setEntityType(1, 'IfcCovering', 'CLADDING');
    const retyped = effectiveMetadataRecord(store, 1, view);
    expect(retyped?.type).toBe('IfcCovering');
    expect(retyped?.attributes[8]).toBe('.CLADDING.');

    // Untouched sibling still reuses its kept source row without re-decoding.
    expect(effectiveMetadataRecord(store, 2, view)?.attributes[2]).toBe('Untouched wall');
    expect(decode.mock.calls.filter(([ref]) => ref.expressId === 2)).toHaveLength(1);
  });

  it('reads PredefinedType after a class change as the saved file has it (#15380)', async () => {
    const guid = '0000000000000000000001';
    const bytes = new TextEncoder().encode([
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      `#1=IFCSLAB('${guid}',$,'Slab',$,$,$,$,$,.NOTDEFINED.);`,
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n'));
    const store = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
    const read = (edit: (view: MutablePropertyView, id: number) => void) => [false, true].map((made) => {
      const view = new MutablePropertyView(store.properties, 'fixture');
      const id = made ? view.createEntity('IFCSLAB', [guid, null, 'Slab', null, null, null, null, null, '.NOTDEFINED.']).expressId : 1;
      edit(view, id);
      const record = effectiveMetadataRecord(store, id, view);
      return [record?.attributes[4], record?.attributes[8]];
    });
    const both = (label: string | null, type: string | null) => [[label, type], [label, type]];
    // Free text becomes the label of USERDEFINED.
    expect(read((view, id) => view.setEntityType(id, 'IfcRoof', 'Mansard'))).toEqual(both('Mansard', '.USERDEFINED.'));
    expect(read((view, id) => { view.setAttribute(id, 'ObjectType', 'Own'); view.setEntityType(id, 'IfcRoof', 'Mansard'); })).toEqual(both('Own', '.USERDEFINED.'));
    // A column has no ROOF: the edit is left out and the value of the file, which it has, stays.
    expect(read((view, id) => { view.setAttribute(id, 'PredefinedType', 'ROOF'); view.setEntityType(id, 'IfcColumn'); })).toEqual(both(null, '.NOTDEFINED.'));
    expect(read((view, id) => { view.setPositionalAttribute(id, 8, '.ROOF.'); view.setEntityType(id, 'IfcColumn'); })).toEqual(both(null, '.NOTDEFINED.'));
    // Later valid edits and clears still win.
    expect(read((view, id) => { view.setEntityType(id, 'IfcColumn'); view.setAttribute(id, 'PredefinedType', 'PILASTER'); })).toEqual(both(null, '.PILASTER.'));
    expect(read((view, id) => { view.setEntityType(id, 'IfcColumn'); view.setAttribute(id, 'PredefinedType', '$'); })).toEqual(both(null, null));
  });
});
