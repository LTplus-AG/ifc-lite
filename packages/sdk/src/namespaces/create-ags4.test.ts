/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import {
  Ags4Error,
  CreateNamespace,
  ags4ToIfc,
  createBimContext,
  parseAgs4,
  readGeoreferencing,
} from '../index.js';
import { HeadlessBackend } from '../headless.js';

const MINI_AGS = [
  '"GROUP","PROJ"',
  '"HEADING","PROJ_ID","PROJ_NAME"',
  '"UNIT","",""',
  '"TYPE","ID","X"',
  '"DATA","P-SDK","SDK Borehole Site"',
  '"GROUP","LOCA"',
  '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GREF","LOCA_GL","LOCA_DATM","LOCA_FDEP"',
  '"UNIT","","m","m","","m","","m"',
  '"TYPE","ID","2DP","2DP","X","2DP","X","2DP"',
  '"DATA","BH01","2683100.00","1247800.00","EPSG:2056","410.50","LN02","9.00"',
  '"GROUP","GEOL"',
  '"HEADING","LOCA_ID","GEOL_TOP","GEOL_BASE","GEOL_GEOL","GEOL_DESC"',
  '"UNIT","","m","m","",""',
  '"TYPE","ID","2DP","2DP","PA","X"',
  '"DATA","BH01","0.00","3.00","FILL","Gravelly fill"',
  '"DATA","BH01","3.00","9.00","MOL","Molasse sandstone"',
  '"GROUP","ISPT"',
  '"HEADING","LOCA_ID","ISPT_TOP","ISPT_NVAL"',
  '"UNIT","","m",""',
  '"TYPE","ID","2DP","0DP"',
  '"DATA","BH01","5.00","42"',
  '"GROUP","WSTG"',
  '"HEADING","LOCA_ID","WSTG_DPTH"',
  '"UNIT","","m"',
  '"TYPE","ID","2DP"',
  '"DATA","BH01","3.50"',
  '"GROUP","CHIS"',
  '"HEADING","LOCA_ID","CHIS_TOP","CHIS_BASE"',
  '"UNIT","","m","m"',
  '"TYPE","ID","2DP","2DP"',
  '"DATA","BH01","7.00","7.50"',
].join('\n');

describe('SDK AGS 4 ground investigation conversion', () => {
  it('exposes parseAgs4 and fromAgs4 on CreateNamespace and top-level SDK, and round-trips through BimContext', async () => {
    const createNs = new CreateNamespace();
    const parsed = createNs.parseAgs4(MINI_AGS);
    expect(parsed.groupOrder).toEqual(['PROJ', 'LOCA', 'GEOL', 'ISPT', 'WSTG', 'CHIS']);
    expect(parseAgs4(MINI_AGS).stats.groupCount).toBe(6);

    const converted = createNs.fromAgs4(parsed, { timestampMs: 1_700_000_000_000 });
    expect(converted.content).toBe(ags4ToIfc(MINI_AGS, { timestampMs: 1_700_000_000_000 }).content);
    expect(converted.coverage.boreholes).toBe(1);
    expect(converted.coverage.strata).toBe(2);
    expect(converted.unusedGroups).toHaveLength(1);
    expect(converted.unusedGroups[0].group).toBe('CHIS');

    const bytes = new TextEncoder().encode(converted.content);
    const store = await new IfcParser().parseColumnar(bytes.buffer);
    const georef = readGeoreferencing(store);
    expect(georef.hasGeoreference).toBe(true);
    expect(georef.ProjectedCRS?.Name).toBe('EPSG:2056');
    expect(georef.ProjectedCRS?.VerticalDatum).toBe('LN02');
    expect(georef.MapConversion?.Eastings).toBeCloseTo(2683100, 6);
    expect(georef.MapConversion?.Northings).toBeCloseTo(1247800, 6);

    const backend = new HeadlessBackend(store, 'boreholes.ifc', 'default');
    const bim = createBimContext({ backend });

    const boreholes = bim.query().byType('IfcBorehole').toArray();
    const strata = bim.query().byType('IfcGeotechnicalStratum').toArray();
    expect(boreholes).toHaveLength(1);
    expect(strata).toHaveLength(2);
    expect(boreholes[0].name).toBe('BH01');

    // Verify BimContext relationship traversal between site -> borehole -> strata.
    const site = bim.containedIn(boreholes[0].ref);
    expect(site?.type).toBe('IfcSite');
    const parts = bim.related(boreholes[0].ref, 'IfcRelAggregates', 'forward');
    expect(parts).toHaveLength(2);
    expect(parts.map((p) => p.type)).toEqual(['IfcGeotechnicalStratum', 'IfcGeotechnicalStratum']);

    const parent = bim.related(parts[0].ref, 'IfcRelAggregates', 'inverse');
    expect(parent).toHaveLength(1);
    expect(parent[0].ref.expressId).toBe(boreholes[0].ref.expressId);

    // Verify property values read through BimContext.
    expect(bim.property(boreholes[0].ref, 'AGS4_WaterLevels', 'ShallowestStrikeDepth')).toBeCloseTo(3.5, 6);
    expect(bim.property(parts[1].ref, 'AGS4_Tests_ISPT', 'Test_1_ISPT_NVAL')).toBe(42);
  });

  it('re-exports Ags4Error for callers handling invalid input', () => {
    expect(() => ags4ToIfc('"GROUP","PROJ"\n"HEADING","PROJ_ID"\n"UNIT",""\n"TYPE","ID"\n')).toThrowError(Ags4Error);
  });
});
