/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression and equivalence tests for `EntityQuery.whereProperty()` set-name
 * filtering on STEP on-demand stores.
 *
 * Imports only public entry points present on main so the test-revert oracle
 * can load this file against unpatched main.
 */

import { describe, expect, it, vi } from 'vitest';
import { EntityExtractor, IfcParser, buildIfcxDataStore, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { EntityQuery } from '../src/entity-query.js';
import { matchesPsetFilter, matchesQsetFilter } from '../src/property-filter.js';

/** Independent slow reference: walks all candidates and reads full sets via getProperties/getQuantities. */
function slowReferenceWhereProperty(
  store: IfcDataStore,
  filters: ReadonlyArray<{ pset: string; prop: string; op: Parameters<EntityQuery['whereProperty']>[2]; value: Parameters<EntityQuery['whereProperty']>[3] }>,
): number[] {
  let ids: number[] = [];
  for (let i = 0; i < store.entities.count; i++) ids.push(store.entities.expressId[i]);
  for (const f of filters) {
    ids = ids.filter((id) => {
      const psets = store.getProperties(id);
      if (matchesPsetFilter(psets, f.pset, f.prop, f.op, f.value)) return true;
      const qsets = store.getQuantities(id);
      return matchesQsetFilter(qsets, f.pset, f.prop, f.op, f.value);
    });
  }
  return ids;
}

function buildManySetsStep(wallCount: number, otherPsetsPerWall: number): string {
  const lines = [
    'ISO-10303-21;',
    'HEADER;FILE_DESCRIPTION((\'\'),\'2;1\');FILE_NAME(\'m.ifc\',\'\',(\'\'),(\'\'),\'\',\'\',\'\');FILE_SCHEMA((\'IFC4\'));ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
    "#2=IFCBUILDINGSTOREY('0000000000000000000002',$,'L1',$,$,$,$,$,.ELEMENT.,0.);",
    "#3=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#1,(#2));",
  ];
  let nextId = 10;
  for (let w = 0; w < wallCount; w++) {
    const wid = nextId++;
    const gid = `W${String(w).padStart(21, '0')}`;
    lines.push(`#${wid}=IFCWALL('${gid}',$,'Wall ${w}',$,$,$,$,$);`);
    for (let s = 0; s < otherPsetsPerWall; s++) {
      const propId = nextId++;
      const psetId = nextId++;
      const relId = nextId++;
      lines.push(`#${propId}=IFCPROPERTYSINGLEVALUE('NoiseProp',$,IFCLABEL('val_${w}_${s}'),$);`);
      lines.push(`#${psetId}=IFCPROPERTYSET('P${String(psetId).padStart(21, '0')}',$,'Pset_Noise_${s}',$,(#${propId}));`);
      lines.push(`#${relId}=IFCRELDEFINESBYPROPERTIES('R${String(relId).padStart(21, '0')}',$,$,$,(#${wid}),#${psetId});`);
    }
    const qtyId = nextId++;
    const qsetId = nextId++;
    const qrelId = nextId++;
    lines.push(`#${qtyId}=IFCQUANTITYVOLUME('NetVolume',$,$,${w + 1}.0,$);`);
    lines.push(`#${qsetId}=IFCELEMENTQUANTITY('Q${String(qsetId).padStart(21, '0')}',$,'Qto_Noise',$,$,(#${qtyId}));`);
    lines.push(`#${qrelId}=IFCRELDEFINESBYPROPERTIES('RQ${String(qrelId).padStart(20, '0')}',$,$,$,(#${wid}),#${qsetId});`);
    if (w < 2) {
      const pId = nextId++;
      const psId = nextId++;
      const rId = nextId++;
      lines.push(`#${pId}=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);`);
      lines.push(`#${psId}=IFCPROPERTYSET('M${String(psId).padStart(21, '0')}',$,'Pset_WallCommon',$,(#${pId}));`);
      lines.push(`#${rId}=IFCRELDEFINESBYPROPERTIES('RM${String(rId).padStart(20, '0')}',$,$,$,(#${wid}),#${psId});`);
    }
  }
  lines.push('ENDSEC;', 'END-ISO-10303-21;');
  return lines.join('\n');
}

describe('EntityQuery.whereProperty() — work-count regression (fails on main)', () => {
  it('reads set names before decoding member records and skips unrelated property/quantity sets', async () => {
    const bytes = new TextEncoder().encode(buildManySetsStep(40, 4));
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer);

    const spy = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    try {
      const matched = new EntityQuery(store, null)
        .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
        .execute()
        .map((e) => e.expressId);
      expect(matched).toHaveLength(2);
      // On main, all 40 * (4 psets + 4 props + 1 qset + 1 qty) + 4 = 404 records are decoded.
      // With set-name filtering, only the 2 matching Pset_WallCommon sets + their 2 properties are decoded.
      expect(spy.mock.calls.length).toBeLessThanOrEqual(20);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('EntityQuery.whereProperty() — edge-case equivalence against slow reference', () => {
  it('matches slow reference on Unicode escapes, NFC/NFD, case, doubled quotes, comments, regex-like names, empty/unset names, duplicate sets, and quantities', async () => {
    const step = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('e.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);
#10=IFCWALL('0000000000000000000010',$,'WallAllShapes',$,$,$,$,$);
#11=IFCWALL('0000000000000000000011',$,'WallOther',$,$,$,$,$);
#20=IFCPROPERTYSINGLEVALUE('K',$,IFCLABEL('nfc'),$);
#21=IFCPROPERTYSET('0000000000000000000021',$,'Caf\\X2\\00E9\\X0\\',$,(#20));
#22=IFCPROPERTYSINGLEVALUE('K',$,IFCLABEL('nfd'),$);
#23=IFCPROPERTYSET('0000000000000000000023',$,'Cafe\\X2\\0301\\X0\\',$,(#22));
#24=IFCPROPERTYSINGLEVALUE('K',$,IFCLABEL('quoted'),$);
#25=IFCPROPERTYSET('0000000000000000000025',/* comment */$,'Wall''s Set',$,(#24));
#26=IFCPROPERTYSINGLEVALUE('K',$,IFCLABEL('regexlit'),$);
#27=IFCPROPERTYSET('0000000000000000000027',$,'/Pset_.*Common/',$,(#26));
#28=IFCPROPERTYSINGLEVALUE('K',$,IFCLABEL('emptyname'),$);
#29=IFCPROPERTYSET('0000000000000000000029',$,'',$,(#28));
#30=IFCPROPERTYSINGLEVALUE('K',$,IFCLABEL('unsetname'),$);
#31=IFCPROPERTYSET('0000000000000000000031',$,$,$,(#30));
#32=IFCPROPERTYSINGLEVALUE('Dup',$,IFCLABEL('first'),$);
#33=IFCPROPERTYSET('0000000000000000000033',$,'Pset_Dup',$,(#32));
#34=IFCPROPERTYSINGLEVALUE('Dup',$,IFCLABEL('second'),$);
#35=IFCPROPERTYSET('0000000000000000000035',$,'Pset_Dup',$,(#34));
#36=IFCQUANTITYVOLUME('NetVolume',$,$,12.5,$);
#37=IFCELEMENTQUANTITY('0000000000000000000037',$,'Qto_WallBaseQuantities',$,$,(#36));
#38=IFCQUANTITYVOLUME('NetVolume',$,$,42.0,$);
#39=IFCELEMENTQUANTITY('0000000000000000000039',$,'Qto_WallBaseQuantities',$,$,(#38));
#40=IFCPROPERTYSINGLEVALUE('K',$,IFCLABEL('lower'),$);
#41=IFCPROPERTYSET('0000000000000000000041',$,'pset_case',$,(#40));
#50=IFCRELDEFINESBYPROPERTIES('0000000000000000000050',$,$,$,(#10),#21);
#51=IFCRELDEFINESBYPROPERTIES('0000000000000000000051',$,$,$,(#10),#23);
#52=IFCRELDEFINESBYPROPERTIES('0000000000000000000052',$,$,$,(#10),#25);
#53=IFCRELDEFINESBYPROPERTIES('0000000000000000000053',$,$,$,(#10),#27);
#54=IFCRELDEFINESBYPROPERTIES('0000000000000000000054',$,$,$,(#10),#29);
#55=IFCRELDEFINESBYPROPERTIES('0000000000000000000055',$,$,$,(#11),#31);
#56=IFCRELDEFINESBYPROPERTIES('0000000000000000000056',$,$,$,(#10),#33);
#57=IFCRELDEFINESBYPROPERTIES('0000000000000000000057',$,$,$,(#10),#35);
#58=IFCRELDEFINESBYPROPERTIES('0000000000000000000058',$,$,$,(#10),#37);
#59=IFCRELDEFINESBYPROPERTIES('0000000000000000000059',$,$,$,(#10),#39);
#60=IFCRELDEFINESBYPROPERTIES('0000000000000000000060',$,$,$,(#11),#41);
ENDSEC;END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer);

    const cases: Array<Parameters<EntityQuery['whereProperty']>> = [
      ['Caf\u00e9', 'K', '=', 'nfc'],
      ['Cafe\u0301', 'K', '=', 'nfd'],
      ['Caf\u00e9', 'K', '=', 'nfd'], // NFC must not match NFD
      ["Wall's Set", 'K', '=', 'quoted'],
      ['/Pset_.*Common/', 'K', '=', 'regexlit'],
      ['Pset_Dup', 'Dup', '=', 'first'],
      ['Pset_Dup', 'Dup', '=', 'second'],
      ['', 'K', '=', 'emptyname'],
      ['', 'K', '=', 'unsetname'],
      ['Pset_Case', 'K', '=', 'lower'], // case-sensitive: must not match pset_case
      ['pset_case', 'K', '=', 'lower'],
      ['Qto_WallBaseQuantities', 'NetVolume', '>', 40],
      ['Qto_WallBaseQuantities', 'NetVolume', '=', 12.5],
      ['Qto_WallBaseQuantities', 'NetVolume', '>', 100],
    ];

    for (const [pset, prop, op, value] of cases) {
      const actual = await new EntityQuery(store, null).whereProperty(pset, prop, op, value).ids();
      const expected = slowReferenceWhereProperty(store, [{ pset, prop, op, value }]);
      expect(actual, `${pset}.${prop} ${op} ${String(value)}`).toEqual(expected);
    }

    // Chained multi-filter + pagination.
    const chained = new EntityQuery(store, null)
      .whereProperty('Pset_Dup', 'Dup', '=', 'second')
      .whereProperty('Qto_WallBaseQuantities', 'NetVolume', '>', 40)
      .offset(0)
      .limit(1)
      .execute()
      .map((e) => e.expressId);
    expect(chained).toEqual([10]);
    expect(new EntityQuery(store, null).whereProperty('Pset_Dup', 'Dup', '=', 'second').limit(0).execute()).toEqual([]);
  });

  it('works on IFCX tabular stores alongside STEP stores', async () => {
    const ifcxJson = JSON.stringify({
      header: { id: 'p.ifcx', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 't', timestamp: '2026-01-01T00:00:00Z' },
      imports: [],
      schemas: {},
      data: [
        { path: 'w1', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'bsi::ifc::prop::IsExternal': true } },
        { path: 'w2', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'bsi::ifc::prop::IsExternal': false } },
      ],
    });
    const buf = new TextEncoder().encode(ifcxJson).buffer as ArrayBuffer;
    const store = buildIfcxDataStore(await parseIfcx(buf), buf);
    const actual = await new EntityQuery(store, null).whereProperty('IFC Properties', 'IsExternal', '=', true).ids();
    const expected = slowReferenceWhereProperty(store, [{ pset: 'IFC Properties', prop: 'IsExternal', op: '=', value: true }]);
    expect(actual).toHaveLength(1);
    expect(actual).toEqual(expected);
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
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(lines.join('\n')).buffer as ArrayBuffer);
    expect(await new EntityQuery(store, null).whereProperty('S', 'A', '=', 'x').ids()).toEqual([20]);
    expect(await new EntityQuery(store, null).whereProperty('S', 'Q', '>', 1).ids()).toEqual([20]);
  });
});
