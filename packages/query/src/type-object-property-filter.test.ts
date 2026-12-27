/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15360 Commit 2 (L3 Must fix 1): untyped `query.all().whereProperty(...)`
 * excludes `IfcTypeObject` definitions so type objects are not mixed into
 * element-level schedules/counts, while `ofType(IfcWallType)` still matches them.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { IfcQuery } from './ifc-query.js';

const STEP = [
  'ISO-10303-21;', 'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('query-types.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,$,$);",
  "#10=IFCWALL('0wall10000000000000000',$,'Wall 1',$,$,$,$,$,.SOLIDWALL.);",
  "#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI30'),$);",
  "#21=IFCPROPERTYSET('0pset10000000000000000',$,'Pset_WallCommon',$,(#20));",
  "#22=IFCRELDEFINESBYPROPERTIES('0rdbp10000000000000000',$,$,$,(#10),#21);",
  "#30=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI60'),$);",
  "#31=IFCPROPERTYSET('0pset20000000000000000',$,'Pset_WallCommon',$,(#30));",
  "#32=IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCREAL(0.24),$);",
  "#33=IFCPROPERTYSET('0pset30000000000000000',$,'Pset_WallTypeOwn',$,(#32));",
  "#40=IFCWALLTYPE('0wt1000000000000000000',$,'Wall Type 1',$,$,(#31,#33),$,$,$,.SOLIDWALL.);",
  "#41=IFCWALLTYPE('0wt2000000000000000000',$,'Wall Type 2',$,$,(#31),$,$,$,.SOLIDWALL.);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

describe('#15360 Commit 2: EntityQuery.whereProperty excludes IfcTypeObject on untyped queries', () => {
  it('excludes IfcWallType from query.all().whereProperty(...) while keeping occurrences and typed ofType(IfcWallType)', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(STEP).buffer as ArrayBuffer, { disableWorkerScan: true });
    expect(store.properties.count).toBe(0);

    const query = new IfcQuery(store);

    // Untyped whereProperty: EI60 lives only on IfcWallType #40/#41, so untyped query returns []
    expect(query.all().whereProperty('Pset_WallCommon', 'FireRating', '=', 'EI60').execute()).toEqual([]);

    // Untyped whereProperty: EI30 lives on IfcWall #10, so occurrence is still returned
    expect(query.all().whereProperty('Pset_WallCommon', 'FireRating', '=', 'EI30').execute().map((e) => e.expressId)).toEqual([10]);

    // Typed ofType('IfcWallType') finds the type objects
    expect(query.ofType('IfcWallType').whereProperty('Pset_WallCommon', 'FireRating', '=', 'EI60').execute().map((e) => e.expressId)).toEqual([40, 41]);
    expect(query.ofType('IfcWallType').whereProperty('Pset_WallTypeOwn', 'ThermalTransmittance', '=', 0.24).execute().map((e) => e.expressId)).toEqual([40]);

    // Explicit byId still matches type objects
    expect(query.byId(40).whereProperty('Pset_WallCommon', 'FireRating', '=', 'EI60').execute().map((e) => e.expressId)).toEqual([40]);

    // Unfiltered query.all() (no whereProperty) still includes type objects unchanged
    const allIds = query.all().execute().map((e) => e.expressId);
    expect(allIds).toContain(40);
    expect(allIds).toContain(41);
  });
});
