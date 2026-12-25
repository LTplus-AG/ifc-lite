/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Silent-drop and mislabelling audit regression suite for AGS 4 -> IFC4X3:
 * covers D1–D5, F1, and a generic invariant test proving every heading listed
 * in `WRITTEN_HEADINGS_BY_GROUP` reaches either the IFC file or a warning.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { ags4ToIfc } from './index.js';
import { WRITTEN_HEADINGS_BY_GROUP } from './extract-coverage.js';

function ags(lines: readonly string[]): string {
  return lines.join('\n') + '\n';
}

async function parsePsetProps(content: string, expressId: number, psetName: string): Promise<Map<string, unknown>> {
  const parser = new IfcParser();
  const store = await parser.parseColumnar(new TextEncoder().encode(content).buffer);
  const pset = extractPropertiesOnDemand(store, expressId).find((p) => p.name === psetName);
  expect(pset, `expected pset ${psetName} on #${expressId}`).toBeDefined();
  return new Map(pset!.properties.map((p) => [p.name, p.value]));
}

describe('AGS 4 silent-drop & mislabelling audit (D1–D5, F1, coverage invariant)', () => {
  it('D1: preserves secondary local/national coordinates, half-filled pairs, and alternate grid references in AGS4_Location', () => {
    const dual = ags([
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL","LOCA_GREF","LOCA_LOCX","LOCA_LOCY","LOCA_LREF"',
      '"UNIT","","m","m","m","","ft","ft",""',
      '"TYPE","ID","2DP","2DP","2DP","PA","2DP","2DP","PA"',
      '"DATA","BH1","451000","206000","10.0","OSGB36","12.5","40.0","SITEGRID"',
    ]);
    const dualRes = ags4ToIfc(dual);
    expect(dualRes.content).toContain("'LOCA_LOCX'");
    expect(dualRes.content).toContain("'12.5'");
    expect(dualRes.content).toContain("'LOCA_LOCX_Unit'");
    expect(dualRes.content).toContain("'LOCA_LOCY'");
    expect(dualRes.content).toContain("'40.0'");
    expect(dualRes.content).toContain("'LOCA_LOCY_Unit'");
    expect(dualRes.content).toContain("'ft'");
    expect(dualRes.content).toContain("'LOCA_LREF'");
    expect(dualRes.content).toContain("'SITEGRID'");

    const halfFilled = ags([
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_LOCX","LOCA_LOCY","LOCA_LOCZ","LOCA_GREF","LOCA_LREF"',
      '"UNIT","","km","","m","m","m","",""',
      '"TYPE","ID","2DP","2DP","2DP","2DP","2DP","PA","PA"',
      '"DATA","BH2","451.2","","12.5","40.0","5.0","OSGB36","SITEGRID"',
    ]);
    const halfRes = ags4ToIfc(halfFilled);
    expect(halfRes.content).toContain("'LOCA_NATE'");
    expect(halfRes.content).toContain("'451.2'");
    expect(halfRes.content).toContain("'LOCA_NATE_Unit'");
    expect(halfRes.content).toContain("'km'");
    expect(halfRes.content).toContain("'LOCA_GREF'");
    expect(halfRes.content).toContain("'OSGB36'");

    // Blank unit on secondary coordinate omits `_Unit` without assuming `m`.
    const blankUnit = ags([
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL","LOCA_LOCX"',
      '"UNIT","","m","m","m",""',
      '"TYPE","ID","2DP","2DP","2DP","2DP"',
      '"DATA","BH3","451000","206000","10.0","12.5"',
    ]);
    const blankRes = ags4ToIfc(blankUnit);
    expect(blankRes.content).toContain("'LOCA_LOCX'");
    expect(blankRes.content).not.toContain("'LOCA_LOCX_Unit'");
  });

  it('D2: resolves SAMP_SDIA vs SAMP_DIA per row with each column unit and warns when both differ', async () => {
    const input = ags([
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL"',
      '"UNIT","","m","m","m"',
      '"TYPE","ID","2DP","2DP","2DP"',
      '"DATA","BH1","100","200","10.0"',
      '"GROUP","SAMP"',
      '"HEADING","LOCA_ID","SAMP_TOP","SAMP_SDIA","SAMP_DIA"',
      '"UNIT","","m","cm","mm"',
      '"TYPE","ID","2DP","0DP","0DP"',
      '"DATA","BH1","1.0","","125"',
      '"DATA","BH1","2.0","8","75"',
    ]);
    const res = ags4ToIfc(input);
    const props = await parsePsetProps(res.content, res.boreholes[0].expressId, 'AGS4_Samples');
    expect(props.get('Sample_1_Diameter')).toBeCloseTo(0.125, 6);
    expect(props.get('Sample_2_Diameter')).toBeCloseTo(0.08, 6);
    expect(
      res.warnings.some((w) => w.code === 'AGS4_DUPLICATE_FIELD' && w.message.includes('SAMP_SDIA') && w.message.includes('SAMP_DIA')),
    ).toBe(true);
  });

  it('D3: warns when SAMP_DTIM and SAMP_DATE are both filled and differ', () => {
    const input = ags([
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL"',
      '"UNIT","","m","m","m"',
      '"TYPE","ID","2DP","2DP","2DP"',
      '"DATA","BH1","100","200","10.0"',
      '"GROUP","SAMP"',
      '"HEADING","LOCA_ID","SAMP_TOP","SAMP_DTIM","SAMP_DATE"',
      '"UNIT","","m","yyyy-mm-dd","yyyy-mm-dd"',
      '"TYPE","ID","2DP","DT","DT"',
      '"DATA","BH1","1.0","2026-01-10T09:00","2026-01-09"',
    ]);
    const res = ags4ToIfc(input);
    expect(res.content).toContain('2026-01-10T09:00');
    expect(
      res.warnings.some((w) => w.code === 'AGS4_DUPLICATE_FIELD' && w.message.includes('SAMP_DATE') && w.message.includes('2026-01-09')),
    ).toBe(true);
  });

  it('D4: warns when a water-type MOND reading is numeric but has a blank or non-length unit', () => {
    const input = ags([
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL"',
      '"UNIT","","m","m","m"',
      '"TYPE","ID","2DP","2DP","2DP"',
      '"DATA","BH1","100","200","10.0"',
      '"GROUP","MOND"',
      '"HEADING","LOCA_ID","MOND_TYPE","MOND_RDNG","MOND_UNIT"',
      '"UNIT","","","",""',
      '"TYPE","ID","PA","2DP","PU"',
      '"DATA","BH1","WDEP","3.2",""',
      '"DATA","BH1","WLEV","7.5","bar"',
    ]);
    const res = ags4ToIfc(input);
    const noElevWarnings = res.warnings.filter((w) => w.code === 'AGS4_NO_WATER_ELEVATION');
    expect(noElevWarnings.some((w) => w.message.includes('WDEP') && w.message.includes('no unit'))).toBe(true);
    expect(noElevWarnings.some((w) => w.message.includes('WLEV') && w.message.includes('bar'))).toBe(true);
  });

  it('D5: labels converted MOND readings with ReadingMeters, original Reading, and SourceUnit (never Unit beside metres)', async () => {
    const input = ags([
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL"',
      '"UNIT","","m","m","m"',
      '"TYPE","ID","2DP","2DP","2DP"',
      '"DATA","BH1","100","200","10.0"',
      '"GROUP","MOND"',
      '"HEADING","LOCA_ID","MOND_TYPE","MOND_RDNG","MOND_UNIT"',
      '"UNIT","","","mm",""',
      '"TYPE","ID","PA","0DP","PU"',
      '"DATA","BH1","WDEP","350","mm"',
    ]);
    const res = ags4ToIfc(input);
    const props = await parsePsetProps(res.content, res.boreholes[0].expressId, 'AGS4_WaterLevels');
    expect(props.get('Monitoring_1_ReadingMeters')).toBeCloseTo(0.35, 6);
    expect(props.get('Monitoring_1_Reading')).toBe('350');
    expect(props.get('Monitoring_1_SourceUnit')).toBe('mm');
    expect(props.has('Monitoring_1_Unit')).toBe(false);
  });

  it('F1: warns when HDIA declares multiple distinct borehole diameters for one LOCA_ID', () => {
    const input = ags([
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL"',
      '"UNIT","","m","m","m"',
      '"TYPE","ID","2DP","2DP","2DP"',
      '"DATA","BH1","100","200","10.0"',
      '"GROUP","HDIA"',
      '"HEADING","LOCA_ID","HDIA_DIAM"',
      '"UNIT","","mm"',
      '"TYPE","ID","0DP"',
      '"DATA","BH1","200"',
      '"DATA","BH1","150"',
    ]);
    const res = ags4ToIfc(input);
    expect(res.warnings.some((w) => w.code === 'AGS4_MULTIPLE_DIAMETERS' && w.message.includes('BH1'))).toBe(true);
  });

  it('generic invariant: every heading in WRITTEN_HEADINGS_BY_GROUP reaches either the IFC file or a warning', async () => {
    const markers = new Map<string, string>();

    const input = ags([
      '"GROUP","PROJ"',
      '"HEADING","PROJ_ID","PROJ_NAME","PROJ_LOC","PROJ_CLNT","PROJ_CONT","PROJ_ENG"',
      '"UNIT","","","","","",""',
      '"TYPE","ID","X","X","X","X","X"',
      '"DATA","MK_PROJ_ID","MK_PROJ_NAME","MK_PROJ_LOC","MK_PROJ_CLNT","MK_PROJ_CONT","MK_PROJ_ENG"',
      '"GROUP","TRAN"',
      '"HEADING","TRAN_ISNO","TRAN_DATE","TRAN_PROD","TRAN_AGS"',
      '"UNIT","","","",""',
      '"TYPE","X","DT","X","X"',
      '"DATA","MK_TRAN_ISNO","2026-04-05","MK_TRAN_PROD","4.1.1"',
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_TYPE","LOCA_STAT","LOCA_NATE","LOCA_NATN","LOCA_LOCX","LOCA_LOCY","LOCA_GL","LOCA_FDEP","LOCA_GREF","LOCA_LREF","LOCA_NATD","LOCA_DATM","LOCA_STAR","LOCA_ENDD","LOCA_PURP","LOCA_TERM","LOCA_REM"',
      '"UNIT","","","","m","m","ft","ft","m","m","","","","","","","","",""',
      '"TYPE","ID","PA","PA","2DP","2DP","2DP","2DP","2DP","2DP","PA","PA","PA","PA","DT","DT","X","X","X"',
      '"DATA","MK_LOCA_ID","MK_LOCA_TYPE","MK_LOCA_STAT","451234.5","206789.25","12.75","34.25","18.5","9.75","MK_LOCA_GREF","MK_LOCA_LREF","MK_LOCA_NATD","MK_LOCA_DATM","2026-01-01","2026-01-02","MK_LOCA_PURP","MK_LOCA_TERM","MK_LOCA_REM"',
      '"GROUP","HDIA"',
      '"HEADING","LOCA_ID","HDIA_DIAM"',
      '"UNIT","","mm"',
      '"TYPE","ID","0DP"',
      '"DATA","MK_LOCA_ID","247"',
      '"GROUP","GEOL"',
      '"HEADING","LOCA_ID","GEOL_TOP","GEOL_BASE","GEOL_DESC","GEOL_LEG","GEOL_GEOL","GEOL_GEO2","GEOL_STAT","GEOL_BGS","GEOL_FORM","GEOL_REM"',
      '"UNIT","","m","m","","","","","","","",""',
      '"TYPE","ID","2DP","2DP","X","PA","PA","PA","PA","PA","X","X"',
      '"DATA","MK_LOCA_ID","0.13","4.27","MK_GEOL_DESC","MK_GEOL_LEG","MK_GEOL_GEOL","MK_GEOL_GEO2","MK_GEOL_STAT","MK_GEOL_BGS","MK_GEOL_FORM","MK_GEOL_REM"',
      '"GROUP","SAMP"',
      '"HEADING","LOCA_ID","SAMP_TOP","SAMP_BASE","SAMP_REF","SAMP_TYPE","SAMP_ID","SAMP_DTIM","SAMP_DATE","SAMP_DESC","SAMP_COND","SAMP_SDIA","SAMP_DIA","SAMP_REM"',
      '"UNIT","","m","m","","","","","","","","mm","mm",""',
      '"TYPE","ID","2DP","2DP","X","PA","ID","DT","DT","X","X","0DP","0DP","X"',
      '"DATA","MK_LOCA_ID","1.29","1.77","MK_SAMP_REF","MK_SAMP_TYPE","MK_SAMP_ID","2026-02-01","2026-02-02","MK_SAMP_DESC","MK_SAMP_COND","113","87","MK_SAMP_REM"',
      '"GROUP","WSTG"',
      '"HEADING","LOCA_ID","WSTG_DPTH","WSTG_POST","WSTG_CAS","WSTG_DTIM","WSTG_REM"',
      '"UNIT","","m","m","m","",""',
      '"TYPE","ID","2DP","2DP","2DP","DT","X"',
      '"DATA","MK_LOCA_ID","2.17","1.83","3.37","2026-02-03","MK_WSTG_REM"',
      '"GROUP","WSTD"',
      '"HEADING","LOCA_ID","WSTG_DPTH","WSTD_POST","WSTG_CAS","WSTG_DTIM","WSTD_NMIN","WSTD_REM"',
      '"UNIT","","m","m","m","","min",""',
      '"TYPE","ID","2DP","2DP","2DP","DT","0DP","X"',
      '"DATA","MK_LOCA_ID","3.47","2.93","3.67","2026-02-04","413","MK_WSTD_REM"',
      '"GROUP","MONG"',
      '"HEADING","LOCA_ID","MONG_ID","MONG_DIS","MONG_TYPE","MONG_TRZ","MONG_BRZ"',
      '"UNIT","","","m","","m","m"',
      '"TYPE","ID","ID","2DP","PA","2DP","2DP"',
      '"DATA","MK_LOCA_ID","MK_MONG_ID","0.57","MK_MONG_TYPE","1.17","3.87"',
      '"GROUP","MOND"',
      '"HEADING","LOCA_ID","MONG_ID","MONG_DIS","MOND_TYPE","MOND_DTIM","MOND_RDNG","MOND_UNIT","MOND_REM"',
      '"UNIT","","","m","","","","",""',
      '"TYPE","ID","ID","2DP","PA","DT","2DP","PU","X"',
      '"DATA","MK_LOCA_ID","MK_MONG_ID","0.57","WDEP","2026-02-05","2650","mm","MK_MOND_REM"',
    ]);

    const res = ags4ToIfc(input);
    const haystack = `${res.content}\n${res.warnings.map((w) => w.message).join('\n')}`;

    const checks: Readonly<Record<string, Readonly<Record<string, string>>>> = {
      PROJ: { PROJ_ID: 'MK_PROJ_ID', PROJ_NAME: 'MK_PROJ_NAME', PROJ_LOC: 'MK_PROJ_LOC', PROJ_CLNT: 'MK_PROJ_CLNT', PROJ_CONT: 'MK_PROJ_CONT', PROJ_ENG: 'MK_PROJ_ENG' },
      TRAN: { TRAN_ISNO: 'MK_TRAN_ISNO', TRAN_DATE: '2026-04-05', TRAN_PROD: 'MK_TRAN_PROD', TRAN_AGS: '4.1.1' },
      LOCA: {
        LOCA_ID: 'MK_LOCA_ID', LOCA_TYPE: 'MK_LOCA_TYPE', LOCA_STAT: 'MK_LOCA_STAT',
        LOCA_NATE: '451234.5', LOCA_NATN: '206789.25', LOCA_LOCX: '12.75', LOCA_LOCY: '34.25',
        LOCA_FDEP: '9.75', LOCA_GREF: 'MK_LOCA_GREF', LOCA_LREF: 'MK_LOCA_LREF',
        LOCA_NATD: 'MK_LOCA_NATD', LOCA_DATM: 'MK_LOCA_DATM', LOCA_STAR: '2026-01-01',
        LOCA_ENDD: '2026-01-02', LOCA_PURP: 'MK_LOCA_PURP', LOCA_TERM: 'MK_LOCA_TERM', LOCA_REM: 'MK_LOCA_REM',
      },
      HDIA: { LOCA_ID: 'MK_LOCA_ID', HDIA_DIAM: '0.247' },
      GEOL: {
        LOCA_ID: 'MK_LOCA_ID', GEOL_TOP: '0.13', GEOL_BASE: '4.27', GEOL_DESC: 'MK_GEOL_DESC',
        GEOL_LEG: 'MK_GEOL_LEG', GEOL_GEOL: 'MK_GEOL_GEOL', GEOL_GEO2: 'MK_GEOL_GEO2',
        GEOL_STAT: 'MK_GEOL_STAT', GEOL_BGS: 'MK_GEOL_BGS', GEOL_FORM: 'MK_GEOL_FORM', GEOL_REM: 'MK_GEOL_REM',
      },
      SAMP: {
        LOCA_ID: 'MK_LOCA_ID', SAMP_TOP: '1.29', SAMP_BASE: '1.77', SAMP_REF: 'MK_SAMP_REF',
        SAMP_TYPE: 'MK_SAMP_TYPE', SAMP_ID: 'MK_SAMP_ID', SAMP_DTIM: '2026-02-01', SAMP_DATE: '2026-02-02',
        SAMP_DESC: 'MK_SAMP_DESC', SAMP_COND: 'MK_SAMP_COND', SAMP_SDIA: '0.113', SAMP_DIA: '87 mm', SAMP_REM: 'MK_SAMP_REM',
      },
      WSTG: { LOCA_ID: 'MK_LOCA_ID', WSTG_DPTH: '2.17', WSTG_POST: '1.83', WSTG_CAS: '3.37', WSTG_DTIM: '2026-02-03', WSTG_REM: 'MK_WSTG_REM' },
      WSTD: { LOCA_ID: 'MK_LOCA_ID', WSTG_DPTH: '3.47', WSTD_POST: '2.93', WSTG_CAS: '3.67', WSTG_DTIM: '2026-02-04', WSTD_NMIN: '413', WSTD_REM: 'MK_WSTD_REM' },
      MONG: { LOCA_ID: 'MK_LOCA_ID', MONG_ID: 'MK_MONG_ID', MONG_DIS: "'Pipe_1_Distance'", MONG_TYPE: 'MK_MONG_TYPE', MONG_TRZ: '1.17', MONG_BRZ: '3.87' },
      MOND: { LOCA_ID: 'MK_LOCA_ID', MONG_ID: 'MK_MONG_ID', MONG_DIS: "'Monitoring_1_PipeDistance'", MOND_TYPE: 'WDEP', MOND_DTIM: '2026-02-05', MOND_RDNG: '2650', MOND_UNIT: "'Monitoring_1_SourceUnit'", MOND_REM: 'MK_MOND_REM' },
    };

    // Ensure our test covers EVERY SINGLE group and heading declared in WRITTEN_HEADINGS_BY_GROUP!
    for (const [group, headings] of Object.entries(WRITTEN_HEADINGS_BY_GROUP)) {
      const groupChecks = checks[group];
      expect(groupChecks, `missing coverage test entries for group ${group}`).toBeDefined();
      for (const heading of headings) {
        const expected = groupChecks[heading];
        expect(expected, `missing marker for ${group}.${heading}`).toBeDefined();
        expect(haystack, `${group}.${heading} marker "${expected}" not found in IFC or warnings`).toContain(expected);
        markers.set(`${group}.${heading}`, expected);
      }
    }
    expect(markers.size).toBeGreaterThan(60);

    // Also assert parsed payload values (not just property names) for MONG_DIS, MOND MONG_DIS, and MOND_UNIT.
    const monProps = await parsePsetProps(res.content, res.boreholes[0].expressId, 'AGS4_WaterLevels');
    expect(monProps.get('Pipe_1_Distance')).toBeCloseTo(0.57, 6);
    expect(monProps.get('Monitoring_1_PipeDistance')).toBeCloseTo(0.57, 6);
    expect(monProps.get('Monitoring_1_SourceUnit')).toBe('mm');
  });
});
