/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15360 Seam 2: headless SDK `bim.properties` and `bim.query().byType(...).whereProperty(...)`
 * read an `IfcTypeObject`'s own `HasPropertySets` on on-demand STEP stores before any edit.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { createHeadlessReadBim } from './read.js';

const STEP = [
  'ISO-10303-21;', 'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('sdk-type.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,$,$);",
  "#10=IFCWALL('0wall00000000000000000',$,'Wall 1',$,$,$,$,$,.SOLIDWALL.);",
  "#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI60'),$);",
  "#21=IFCPROPERTYSET('0pset10000000000000000',$,'Pset_WallCommon',$,(#20));",
  "#22=IFCRELDEFINESBYPROPERTIES('0rdbp10000000000000000',$,$,$,(#10),#21);",
  "#30=IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCREAL(0.24),$);",
  "#31=IFCPROPERTYSET('0pset20000000000000000',$,'Pset_WallTypeOwn',$,(#30));",
  "#40=IFCWALLTYPE('0wtype0000000000000000',$,'Wall Type A',$,$,(#31),$,$,$,.SOLIDWALL.);",
  "#41=IFCRELDEFINESBYTYPE('0rdbt10000000000000000',$,$,$,(#10),#40);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

describe('#15360 Seam 2: headless SDK reads IfcTypeObject HasPropertySets without edits', () => {
  it('bim.properties and bim.query().byType(IfcWallType).whereProperty(...) return own type properties', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(STEP).buffer as ArrayBuffer, { disableWorkerScan: true });
    expect(store.properties.count).toBe(0);

    const bim = createHeadlessReadBim(store, 'm-sdk');
    const psets = bim.properties({ modelId: 'm-sdk', expressId: 40 });
    expect(psets.map((s) => s.name)).toEqual(['Pset_WallTypeOwn']);
    expect(psets[0].properties.map((p) => [p.name, p.value])).toEqual([['ThermalTransmittance', 0.24]]);

    const elements = bim.query().where('Pset_WallTypeOwn', 'ThermalTransmittance', '=', 0.24).toArray();
    expect(elements.map(e => e.ref.expressId)).not.toContain(40);
    const matched = bim.query().byType('IfcWallType').where('Pset_WallTypeOwn', 'ThermalTransmittance', '=', 0.24).toArray();
    expect(matched.map((e) => e.ref.expressId)).toEqual([40]);
  });
});
