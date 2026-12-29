/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression and equivalence tests for headless `bim.query().where()` property
 * and quantity filtering.
 *
 * Uses only public entry points present on main so the test-revert oracle
 * can load and run this file against unpatched main.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  EntityExtractor,
  IfcParser,
  OccurrenceQuantityReadError,
  buildIfcxDataStore,
  mergeInheritedPropertySets,
  mergeInheritedQuantitySets,
  parseIfcx,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { matchesPropertyFilter } from '@ifc-lite/query';
import { iterateEffectiveEntityIds } from '@ifc-lite/mutations';
import {
  createBimContext,
  type BimContext,
  type EntityData,
  type QueryDescriptor,
  type QueryFilter,
} from '../index.js';
import { HeadlessBackend, openModel } from '../headless.js';
import { expandTypes, isProductType } from './backend-query.js';

/** Independent slow reference reproducing main's eager full-set evaluation. */
function slowReferenceFilteredEntities(
  store: IfcDataStore,
  backend: HeadlessBackend,
  descriptor: QueryDescriptor,
): EntityData[] {
  const requested = descriptor.types && descriptor.types.length > 0
    ? expandTypes(descriptor.types, store.schemaVersion)
    : null;
  let rows: EntityData[] = [];
  for (const { expressId, type } of iterateEffectiveEntityIds(store, backend.getMutationView(), requested ?? undefined)) {
    if (!requested && !isProductType(type)) continue;
    const data = backend.query.entityData({ modelId: 'm', expressId });
    if (data) rows.push(data);
  }
  for (const filter of descriptor.filters ?? []) {
    rows = rows.filter((e) => {
      const tp = backend.query.typeProperties(e.ref);
      const props = mergeInheritedPropertySets(backend.query.properties(e.ref), tp?.properties ?? []);
      const qsets = mergeInheritedQuantitySets(backend.query.quantities(e.ref), tp?.quantities ?? []);
      return matchesPropertyFilter(props, filter, qsets);
    });
  }
  if (descriptor.offset != null && descriptor.offset > 0) rows = rows.slice(descriptor.offset);
  if (descriptor.limit != null) rows = rows.slice(0, descriptor.limit);
  return rows;
}

async function parseStep(step: string): Promise<{ store: IfcDataStore; backend: HeadlessBackend; bim: BimContext }> {
  const bytes = new TextEncoder().encode(step);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer);
  const backend = new HeadlessBackend(store, 'test.ifc', 'm');
  const bim = createBimContext({ backend });
  return { store, backend, bim };
}

function buildManySetsModel(wallCount: number, noiseSets: number): string {
  const lines = [
    'ISO-10303-21;',
    'HEADER;FILE_DESCRIPTION((\'\'),\'2;1\');FILE_NAME(\'f.ifc\',\'\',(\'\'),(\'\'),\'\',\'\',\'\');FILE_SCHEMA((\'IFC4\'));ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
    "#2=IFCBUILDINGSTOREY('0000000000000000000002',$,'L1',$,$,$,$,$,.ELEMENT.,0.);",
    "#3=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#1,(#2));",
  ];
  let nextId = 10;
  for (let w = 0; w < wallCount; w++) {
    const wid = nextId++;
    lines.push(`#${wid}=IFCWALL('W${String(w).padStart(21, '0')}',$,'Wall ${w}',$,$,$,$,$);`);
    for (let s = 0; s < noiseSets; s++) {
      const p = nextId++;
      const ps = nextId++;
      const r = nextId++;
      lines.push(`#${p}=IFCPROPERTYSINGLEVALUE('Noise',$,IFCLABEL('n${w}_${s}'),$);`);
      lines.push(`#${ps}=IFCPROPERTYSET('P${String(ps).padStart(21, '0')}',$,'Pset_Noise_${s}',$,(#${p}));`);
      lines.push(`#${r}=IFCRELDEFINESBYPROPERTIES('R${String(r).padStart(21, '0')}',$,$,$,(#${wid}),#${ps});`);
    }
    const q = nextId++;
    const qs = nextId++;
    const qr = nextId++;
    lines.push(`#${q}=IFCQUANTITYVOLUME('NetVolume',$,$,${w + 1}.0,$);`);
    lines.push(`#${qs}=IFCELEMENTQUANTITY('Q${String(qs).padStart(21, '0')}',$,'Qto_WallBaseQuantities',$,$,(#${q}));`);
    lines.push(`#${qr}=IFCRELDEFINESBYPROPERTIES('RQ${String(qr).padStart(20, '0')}',$,$,$,(#${wid}),#${qs});`);
    if (w < 2) {
      const p = nextId++;
      const ps = nextId++;
      const r = nextId++;
      lines.push(`#${p}=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);`);
      lines.push(`#${ps}=IFCPROPERTYSET('M${String(ps).padStart(21, '0')}',$,'Pset_WallCommon',$,(#${p}));`);
      lines.push(`#${r}=IFCRELDEFINESBYPROPERTIES('RM${String(r).padStart(20, '0')}',$,$,$,(#${wid}),#${ps});`);
    }
  }
  lines.push('ENDSEC;', 'END-ISO-10303-21;');
  return lines.join('\n');
}

describe('bim.query().where() — work-count regressions (fail on main)', () => {
  it('skips decoding unrelated property sets, skips quantity sets when not needed, and only builds EntityData for matches', async () => {
    const { store, bim } = await parseStep(buildManySetsModel(40, 4));
    const extractSpy = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    const gidSpy = vi.spyOn(store.entities, 'getGlobalId');
    try {
      const matched = bim.query().where('Pset_WallCommon', 'IsExternal', '=', true).toArray();
      expect(matched).toHaveLength(2);
      // On main: ~404 extractEntity calls and 42 getGlobalId calls.
      expect(extractSpy.mock.calls.length).toBeLessThanOrEqual(20);
      expect(gidSpy.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      extractSpy.mockRestore();
      gidSpy.mockRestore();
    }
  });
});

describe('bim.query().where() — equivalence against slow reference on all edge shapes', () => {
  it('covers predefined door/window sets, type inheritance, duplicate set names, regex/Unicode/case/empty/unset/malformed names, and quantities', async () => {
    const step = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('all.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);
#2=IFCBUILDINGSTOREY('0000000000000000000002',$,'L1',$,$,$,$,$,.ELEMENT.,0.);
#3=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#1,(#2));
#10=IFCWALL('0000000000000000000010',$,'WallTyped',$,$,$,$,$);
#11=IFCDOOR('0000000000000000000011',$,'DoorPredef',$,$,$,$,$,2.1,0.9);
#12=IFCWINDOW('0000000000000000000012',$,'WindowPredef',$,$,$,$,$,1.2,1.0);
#13=IFCWALL('0000000000000000000013',$,'WallUnicodeAndDup',$,$,$,$,$);
#14=IFCWALL('0000000000000000000014',$,'WallUnset',$,$,$,$,$);
#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#21=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#22=IFCPROPERTYSET('0000000000000000000022',$,'Pset_WallCommon',$,(#20,#21));
#23=IFCQUANTITYVOLUME('NetVolume',$,$,8.5,$);
#24=IFCELEMENTQUANTITY('0000000000000000000024',$,'Qto_WallBaseQuantities',$,$,(#23));
#25=IFCWALLTYPE('0000000000000000000025',$,'WT-1',$,$,(#22,#24),$,$,$,.STANDARD.);
#26=IFCRELDEFINESBYTYPE('0000000000000000000026',$,$,$,(#10),#25);
#27=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.F.),$);
#28=IFCPROPERTYSET('0000000000000000000028',$,'Pset_WallCommon',$,(#27));
#29=IFCRELDEFINESBYPROPERTIES('0000000000000000000029',$,$,$,(#10),#28);
#30=IFCDOORLININGPROPERTIES('0000000000000000000030',$,'LiningSet',$,0.05,0.04,$,$,$,$,$,$,$,$,$,$);
#31=IFCDOORPANELPROPERTIES('0000000000000000000031',$,'PanelSet',$,0.04,.SWINGING.,0.85,.LEFT.,$);
#32=IFCDOORTYPE('0000000000000000000032',$,'DT-1',$,$,(#30,#31),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#33=IFCRELDEFINESBYTYPE('0000000000000000000033',$,$,$,(#11),#32);
#34=IFCWINDOWLININGPROPERTIES('0000000000000000000034',$,'WinLining',$,0.06,0.05,$,$,$,$,$,$,$,$,$,$);
#35=IFCWINDOWTYPE('0000000000000000000035',$,'WiT-1',$,$,(#34),$,$,$,.WINDOW.,.SINGLE_PANEL.,$,$);
#36=IFCRELDEFINESBYTYPE('0000000000000000000036',$,$,$,(#12),#35);
#40=IFCPROPERTYSINGLEVALUE('U',$,IFCLABEL('nfc'),$);
#41=IFCPROPERTYSET('0000000000000000000041',$,'Caf\\X2\\00E9\\X0\\',$,(#40));
#42=IFCPROPERTYSINGLEVALUE('U',$,IFCLABEL('nfd'),$);
#43=IFCPROPERTYSET('0000000000000000000043',$,'Cafe\\X2\\0301\\X0\\',$,(#42));
#44=IFCPROPERTYSINGLEVALUE('D',$,IFCLABEL('one'),$);
#45=IFCPROPERTYSET('0000000000000000000045',$,'Pset_Dup',$,(#44));
#46=IFCPROPERTYSINGLEVALUE('D',$,IFCLABEL('two'),$);
#47=IFCPROPERTYSET('0000000000000000000047',$,'Pset_Dup',$,(#46));
#48=IFCPROPERTYSINGLEVALUE('R',$,IFCLABEL('lit'),$);
#49=IFCPROPERTYSET('0000000000000000000049',/* c */$,'/Pset_.*Common/',$,(#48));
#50=IFCPROPERTYSINGLEVALUE('E',$,IFCLABEL('empty'),$);
#51=IFCPROPERTYSET('0000000000000000000051',$,'',$,(#50));
#52=IFCPROPERTYSINGLEVALUE('E',$,IFCLABEL('unset'),$);
#53=IFCPROPERTYSET('0000000000000000000053',$,$,$,(#52));
#54=IFCPROPERTYSINGLEVALUE('Q',$,IFCLABEL('ok'),$);
#55=IFCPROPERTYSET('0000000000000000000055',$,'Wall''s Set',$,(#54));
#56=IFCPROPERTYSINGLEVALUE('M',$,IFCLABEL('nonstring'),$);
#57=IFCPROPERTYSET('0000000000000000000057',$,12345,$,(#56));
#60=IFCRELDEFINESBYPROPERTIES('0000000000000000000060',$,$,$,(#13),#41);
#61=IFCRELDEFINESBYPROPERTIES('0000000000000000000061',$,$,$,(#13),#43);
#62=IFCRELDEFINESBYPROPERTIES('0000000000000000000062',$,$,$,(#13),#45);
#63=IFCRELDEFINESBYPROPERTIES('0000000000000000000063',$,$,$,(#13),#47);
#64=IFCRELDEFINESBYPROPERTIES('0000000000000000000064',$,$,$,(#13),#49);
#65=IFCRELDEFINESBYPROPERTIES('0000000000000000000065',$,$,$,(#13),#51);
#66=IFCRELDEFINESBYPROPERTIES('0000000000000000000066',$,$,$,(#14),#53);
#67=IFCRELDEFINESBYPROPERTIES('0000000000000000000067',$,$,$,(#13),#55);
#68=IFCRELDEFINESBYPROPERTIES('0000000000000000000068',$,$,$,(#14),#57);
ENDSEC;END-ISO-10303-21;`;
    const { store, backend, bim } = await parseStep(step);

    const filters: QueryFilter[] = [
      // Inherited FireRating + overridden IsExternal (occurrence .F. wins over type .T.)
      { psetName: 'Pset_WallCommon', propName: 'FireRating', operator: '=', value: 'REI60' },
      { psetName: 'Pset_WallCommon', propName: 'IsExternal', operator: '=', value: false },
      { psetName: 'Pset_WallCommon', propName: 'IsExternal', operator: '=', value: true },
      { psetName: 'Pset_WallCommon', propName: 'FireRating', operator: 'matches', value: '^REI\\d+$' },
      // Inherited type quantity set
      { psetName: 'Qto_WallBaseQuantities', propName: 'NetVolume', operator: '>', value: 5 },
      // Predefined door & window property sets
      { psetName: 'LiningSet', propName: 'LiningDepth', operator: '=', value: 0.05 },
      { psetName: 'PanelSet', propName: 'PanelDepth', operator: '=', value: 0.04 },
      { psetName: 'WinLining', propName: 'LiningDepth', operator: '=', value: 0.06 },
      // Unicode NFC vs NFD & doubled quotes & comments
      { psetName: 'Caf\u00e9', propName: 'U', operator: '=', value: 'nfc' },
      { psetName: 'Cafe\u0301', propName: 'U', operator: '=', value: 'nfd' },
      { psetName: 'Caf\u00e9', propName: 'U', operator: '=', value: 'nfd' },
      { psetName: "Wall's Set", propName: 'Q', operator: '=', value: 'ok' },
      // Case sensitivity & literal regex-looking set name
      { psetName: 'pset_wallcommon', propName: 'FireRating', operator: '=', value: 'REI60' },
      { psetName: '/Pset_.*Common/', propName: 'R', operator: '=', value: 'lit' },
      // Duplicate same-named sets on one element
      { psetName: 'Pset_Dup', propName: 'D', operator: '=', value: 'one' },
      { psetName: 'Pset_Dup', propName: 'D', operator: '=', value: 'two' },
      // Empty, unset, and non-string set names
      { psetName: '', propName: 'E', operator: '=', value: 'empty' },
      { psetName: '', propName: 'E', operator: '=', value: 'unset' },
      { psetName: '', propName: 'M', operator: '=', value: 'nonstring' },
      { psetName: '', propName: 'E', operator: 'exists' },
    ];

    for (const f of filters) {
      const actual = bim.query().where(f.psetName, f.propName, f.operator, f.value).toArray();
      const expected = slowReferenceFilteredEntities(store, backend, { filters: [f] });
      expect(actual, `${f.psetName}.${f.propName} ${f.operator} ${String(f.value)}`).toEqual(expected);
    }

    // Invalid regex error still raised when an entity matches the property name, not when absent.
    expect(() => bim.query().where('Pset_WallCommon', 'FireRating', 'matches', '[unclosed').toArray()).toThrow();
    expect(() => bim.query().where('Pset_WallCommon', 'FireRating', 'matches', '(a+)+').toArray()).toThrow();
    expect(bim.query().where('Pset_Absent', 'FireRating', 'matches', '[unclosed').toArray()).toEqual([]);

    // Pagination + chained where() calls.
    expect(bim.query().where('Pset_WallCommon', 'FireRating', '=', 'REI60').where('Qto_WallBaseQuantities', 'NetVolume', '>', 5).toArray().map((e) => e.ref.expressId)).toEqual([10]);
    expect(bim.query().where('Pset_WallCommon', 'FireRating', '=', 'REI60').limit(0).toArray()).toEqual([]);
    expect(bim.query().where('Pset_WallCommon', 'FireRating', '=', 'REI60').offset(1).limit(5).toArray()).toEqual([]);
    expect(() => bim.query().where('Pset_WallCommon', 'FireRating', '=', 'REI60').limit(-1).toArray()).toThrow(/Invalid limit/);
  });

  it('reflects unsaved edits (added, changed, renamed, deleted, detached sets; created, deleted, retyped entities) and preserves unreadable quantity errors', async () => {
    const step = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('ed.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);
#2=IFCBUILDINGSTOREY('0000000000000000000002',$,'L1',$,$,$,$,$,.ELEMENT.,0.);
#3=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#1,(#2));
#10=IFCWALL('0000000000000000000010',$,'Wall 1',$,$,$,$,$);
#11=IFCWALL('0000000000000000000011',$,'Wall 2',$,$,$,$,$);
#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('R30'),$);
#21=IFCPROPERTYSET('0000000000000000000021',$,'Pset_WallCommon',$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0000000000000000000022',$,$,$,(#10),#21);
#30=IFCQUANTITYLENGTH('Length',$,$,5.0,$);
#31=IFCELEMENTQUANTITY('0000000000000000000031',$,'Qto_WallBaseQuantities',$,$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('0000000000000000000032',$,$,$,(#10),#31);
ENDSEC;END-ISO-10303-21;`;
    const { store, backend, bim } = await parseStep(step);
    const ref10 = { modelId: 'm', expressId: 10 };
    const ref11 = { modelId: 'm', expressId: 11 };

    // Read-only baseline first
    expect(bim.query().where('Pset_WallCommon', 'FireRating', '=', 'R30').toArray().map((e) => e.ref.expressId)).toEqual([10]);

    // 1. Add a new set & change an existing property
    bim.mutate.setProperty(ref11, 'Custom_Added', 'Tag', 'yes');
    bim.mutate.setProperty(ref10, 'Pset_WallCommon', 'FireRating', 'R90');
    expect(bim.query().where('Custom_Added', 'Tag', '=', 'yes').toArray().map((e) => e.ref.expressId)).toEqual([11]);
    expect(bim.query().where('Pset_WallCommon', 'FireRating', '=', 'R30').toArray()).toEqual([]);
    expect(bim.query().where('Pset_WallCommon', 'FireRating', '=', 'R90').toArray().map((e) => e.ref.expressId)).toEqual([10]);

    // 2. Rename a property set via positional edit on #21's Name slot
    bim.store.setPositionalAttribute({ modelId: 'm', expressId: 21 }, 2, "'Pset_Renamed'");
    expect(bim.query().where('Pset_Renamed', 'FireRating', '=', 'R90').toArray().map((e) => e.ref.expressId))
      .toEqual(slowReferenceFilteredEntities(store, backend, { filters: [{ psetName: 'Pset_Renamed', propName: 'FireRating', operator: '=', value: 'R90' }] }).map((e) => e.ref.expressId));

    // 3. Delete property and detach set (delete IfcRelDefinesByProperties #22)
    bim.mutate.deleteProperty(ref11, 'Custom_Added', 'Tag');
    expect(bim.query().where('Custom_Added', 'Tag', '=', 'yes').toArray()).toEqual([]);
    const view = backend.getOrCreateMutationView();
    view.deleteEntity(22);
    expect(bim.query().where('Pset_Renamed', 'FireRating', 'exists').toArray()).toEqual([]);

    // 4. Create element with property, retype, delete
    const created = bim.store.addEntity('m', { type: 'IfcWall', attributes: ['C000000000000000000001', null, 'CreatedWall', null, null, null, null, null] });
    bim.mutate.setProperty(created, 'Pset_WallCommon', 'IsExternal', true);
    expect(bim.query().byType('IfcWall').where('Pset_WallCommon', 'IsExternal', '=', true).toArray().map((e) => e.ref.expressId)).toEqual([created.expressId]);
    view.setEntityType(created.expressId, 'IfcSlab', null, 'IfcWall');
    expect(bim.query().byType('IfcWall').where('Pset_WallCommon', 'IsExternal', '=', true).toArray()).toEqual([]);
    expect(bim.query().byType('IfcSlab').where('Pset_WallCommon', 'IsExternal', '=', true).toArray().map((e) => e.ref.expressId)).toEqual([created.expressId]);
    view.deleteEntity(created.expressId);
    expect(bim.query().byType('IfcSlab').where('Pset_WallCommon', 'IsExternal', '=', true).toArray()).toEqual([]);

    // 5. Unreadable quantity set in live session must still raise OccurrenceQuantityReadError
    bim.store.setPositionalAttribute({ modelId: 'm', expressId: 31 }, 5, null);
    expect(() => bim.query().where('Qto_WallBaseQuantities', 'Length', '>', 0).toArray())
      .toThrow(OccurrenceQuantityReadError);
    expect(() => bim.query().where('Pset_WallCommon', 'FireRating', '=', 'R30').toArray())
      .toThrow(OccurrenceQuantityReadError);

    // 6. Clearing overlay returns to clean unedited store with no staleness
    view.clear();
    expect(bim.query().where('Pset_WallCommon', 'FireRating', '=', 'R30').toArray().map((e) => e.ref.expressId)).toEqual([10]);
    expect(bim.query().where('Qto_WallBaseQuantities', 'Length', '=', 5).toArray().map((e) => e.ref.expressId)).toEqual([10]);
  });

  it('reads through the property and quantity readers a host put on the store', async () => {
    const wall = [
      "#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$);",
      "#11=IFCPROPERTYSINGLEVALUE('X',$,IFCLABEL('yes'),$);",
      "#12=IFCPROPERTYSET('0000000000000000000012',$,'P',$,(#11));",
      "#13=IFCRELDEFINESBYPROPERTIES('0000000000000000000013',$,$,$,(#10),#12);",
    ];
    const step = ['ISO-10303-21;', "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('h.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;", 'DATA;',
      "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);", ...wall, 'ENDSEC;', 'END-ISO-10303-21;'].join('\n');
    const open = async (text = step) => {
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
      const bim = createBimContext({ backend: new HeadlessBackend(store, 'h.ifc', 'm') });
      return { store, matches: () => bim.query().where('P', 'X', '=', 'yes').limit(5).count() };
    };
    const hidden = await open();
    expect(hidden.matches()).toBe(1);
    hidden.store.getProperties = () => [];
    expect(hidden.matches()).toBe(0);

    // A reader made for another store reads what that store's sets decide, here: the file has none.
    const transplanted = await open();
    transplanted.store.getProperties = (await open(step.replace(/^#13.*\n/m, ''))).store.getProperties;
    expect(transplanted.matches()).toBe(0);

    const failing = await open();
    failing.store.getQuantities = () => { throw new Error('host reader failed'); };
    expect(failing.matches).toThrow('host reader failed');
  });

  it('works on IFC2X3, IFCX, and multiple models added and removed', async () => {
    const ifc2x3 = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('2x3.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC2X3'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);
#10=IFCWALLSTANDARDCASE('0000000000000000000010',$,'W2x3',$,$,$,$,$);
#20=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#21=IFCPROPERTYSET('0000000000000000000021',$,'Pset_WallCommon',$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0000000000000000000022',$,$,$,(#10),#21);
ENDSEC;END-ISO-10303-21;`;
    const mA = await openModel(new TextEncoder().encode(ifc2x3), { modelId: 'a', disableWorkerScan: true });
    const mB = await openModel(new TextEncoder().encode(buildManySetsModel(3, 1)), { modelId: 'b', disableWorkerScan: true });
    try {
      expect(mA.bim.query().byType('IfcWall').where('Pset_WallCommon', 'IsExternal', '=', true).toArray().map((e) => e.ref)).toEqual([{ modelId: 'a', expressId: 10 }]);
      expect(mB.bim.query().byType('IfcWall').where('Pset_WallCommon', 'IsExternal', '=', true).toArray()).toHaveLength(2);
    } finally {
      mA.close();
      mB.close();
    }

    // IFCX tabular store
    const ifcxJson = JSON.stringify({
      header: { id: 'x.ifcx', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 't', timestamp: '2026-01-01T00:00:00Z' },
      imports: [],
      schemas: {},
      data: [
        { path: 'w1', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'bsi::ifc::prop::FireRating': 'EI60' } },
      ],
    });
    const buf = new TextEncoder().encode(ifcxJson).buffer as ArrayBuffer;
    const ifcxStore = buildIfcxDataStore(await parseIfcx(buf), buf);
    const ifcxBackend = new HeadlessBackend(ifcxStore, 'x.ifcx', 'ifcx');
    const ifcxBim = createBimContext({ backend: ifcxBackend });
    expect(ifcxBim.query().where('IFC Properties', 'FireRating', '=', 'EI60').toArray()).toHaveLength(1);
  });

  it('passes over a set whose name has a malformed escape (#15259)', async () => {
    const lines = ['ISO-10303-21;', "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('b.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;", 'DATA;',
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);", "#2=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);", "#3=IFCQUANTITYLENGTH('Q',$,$,4.,$);"];
    [`\\S\\${String.fromCodePoint(0x10ffff)}`, 'S'].forEach((name, i) => {
      const id = (n: number) => 10 * (i + 1) + n, guid = (n: number) => String(id(n)).padStart(22, '0');
      lines.push(`#${id(0)}=IFCWALL('${guid(0)}',$,'W',$,$,$,$,$,$);`, `#${id(1)}=IFCPROPERTYSET('${guid(1)}',$,'${name}',$,(#2));`,
        `#${id(2)}=IFCELEMENTQUANTITY('${guid(2)}',$,'${name}',$,$,(#3));`, `#${id(3)}=IFCRELDEFINESBYPROPERTIES('${guid(3)}',$,$,$,(#${id(0)}),#${id(1)});`,
        `#${id(4)}=IFCRELDEFINESBYPROPERTIES('${guid(4)}',$,$,$,(#${id(0)}),#${id(2)});`);
    });
    lines.push('ENDSEC;', 'END-ISO-10303-21;');
    const { bim } = await parseStep(lines.join('\n'));
    for (const [name, op, value] of [['A', '=', 'x'], ['Q', '>', 1]] as const) {
      expect(bim.query().byType('IfcWall').where('S', name, op, value).toArray().map((e) => e.ref.expressId)).toEqual([20]);
    }
  });
});
