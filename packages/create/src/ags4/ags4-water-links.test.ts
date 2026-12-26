/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { Ags4Error, ags4ToIfc } from './index.js';

const BASE = [
  '"GROUP","LOCA"',
  '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL","LOCA_FDEP"',
  '"UNIT","","m","m","m","m"',
  '"TYPE","ID","2DP","2DP","2DP","2DP"',
  '"DATA","BH01","10.00","20.00","5.00","10.00"',
  '"GROUP","GEOL"',
  '"HEADING","LOCA_ID","GEOL_TOP","GEOL_BASE"',
  '"UNIT","","m","m"',
  '"TYPE","ID","2DP","2DP"',
  '"DATA","BH01","0.00","2.00"',
  '"DATA","BH01","2.00","10.00"',
];

function mong(...rows: Array<[id: string, top: string, base: string]>): string[] {
  return [
    '"GROUP","MONG"',
    '"HEADING","LOCA_ID","MONG_ID","MONG_TRZ","MONG_BRZ","MONG_TYPE"',
    '"UNIT","","","m","m",""',
    '"TYPE","ID","X","2DP","2DP","PA"',
    ...rows.map(([id, top, base]) => `"DATA","BH01","${id}","${top}","${base}","SP"`),
  ];
}

async function waterProperties(content: string, expressId: number): Promise<Map<string, unknown>> {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(content).buffer);
  const pset = extractPropertiesOnDemand(store, expressId).find((p) => p.name === 'AGS4_WaterLevels');
  return new Map((pset?.properties ?? []).map((p) => [p.name, p.value]));
}

describe('AGS 4 monitoring pipes and unmatched rows', () => {
  it.each([
    ['inverted', '6.00', '2.00'],
    ['negative top', '-1.00', '2.00'],
    ['negative base', '', '-2.00'],
  ])('refuses a MONG interval with %s', (_name, top, base) => {
    let caught: unknown;
    try {
      ags4ToIfc([...BASE, ...mong(['P1', top, base])].join('\n'));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Ags4Error);
    expect(caught).toMatchObject({ code: 'INVALID_DEPTH' });
  });

  it('writes MONG pipes and their layer links without any MOND reading', async () => {
    const result = ags4ToIfc([...BASE, ...mong(['P1', '3.00', '6.00'])].join('\n'));
    expect(result.coverage.waterPipes).toBe(1);
    expect(result.coverage.waterMonitoring).toBe(0);

    const [bh] = result.boreholes;
    const props = await waterProperties(result.content, bh.expressId);
    expect(props.get('MonitoringPipeCount')).toBe(1);
    expect(props.get('Pipe_1_Id')).toBe('P1');
    expect(props.get('Pipe_1_Type')).toBe('SP');
    expect(props.get('Pipe_1_TopDepth')).toBeCloseTo(3, 6);
    expect(props.get('Pipe_1_BaseDepth')).toBeCloseTo(6, 6);
    expect(props.get('Pipe_1_StratumGlobalIds')).toBe(bh.strata[1].globalId);

    expect((await waterProperties(result.content, bh.strata[0].expressId)).size).toBe(0);
    expect((await waterProperties(result.content, bh.strata[1].expressId)).get('Pipe_1_Id')).toBe('P1');
  });

  it('keeps both nameless MONG rows and warns that they share one key', async () => {
    const result = ags4ToIfc([...BASE, ...mong(['', '1.00', '1.50'], ['', '4.00', '5.00'])].join('\n'));
    expect(result.warnings.filter((w) => w.code === 'AGS4_DUPLICATE_PIPE').map((w) => w.group)).toEqual(['MONG']);

    const props = await waterProperties(result.content, result.boreholes[0].expressId);
    expect(props.get('MonitoringPipeCount')).toBe(2);
    expect(props.get('Pipe_1_TopDepth')).toBeCloseTo(1, 6);
    expect(props.get('Pipe_2_TopDepth')).toBeCloseTo(4, 6);
  });

  function installations(...rows: Array<[id: string, distance: string, top: string, base: string]>): string[] {
    return [
      '"GROUP","MONG"',
      '"HEADING","LOCA_ID","MONG_ID","MONG_DIS","MONG_TRZ","MONG_BRZ"',
      '"UNIT","","","m","m","m"',
      '"TYPE","ID","X","2DP","2DP","2DP"',
      ...rows.map(([id, distance, top, base]) => `"DATA","BH01","${id}","${distance}","${top}","${base}"`),
    ];
  }

  function readings(...rows: Array<[id: string, distance: string, type: string, value: string, unit: string]>): string[] {
    return [
      '"GROUP","MOND"',
      '"HEADING","LOCA_ID","MONG_ID","MONG_DIS","MOND_TYPE","MOND_RDNG","MOND_UNIT"',
      '"UNIT","","","m","","",""',
      '"TYPE","ID","X","2DP","PA","XN","PU"',
      ...rows.map((row) => `"DATA","BH01","${row.join('","')}"`),
    ];
  }

  it('links a MOND reading to the response zone of its MONG installation, not to the water depth', async () => {
    const result = ags4ToIfc([
      ...BASE, ...installations(['P1', '', '6.00', '8.00']), ...readings(['P1', '', 'WDEP', '1.50', 'm']),
    ].join('\n'));
    expect(result.unusedGroups).toEqual([]);
    expect(result.warnings.some((w) => w.code === 'AGS4_UNMATCHED_PIPE')).toBe(false);

    const [bh] = result.boreholes;
    const props = await waterProperties(result.content, bh.expressId);
    expect(props.get('Monitoring_1_PipeId')).toBe('P1');
    expect(props.get('Monitoring_1_PipeTopDepth')).toBeCloseTo(6, 6);
    expect(props.get('Monitoring_1_PipeBaseDepth')).toBeCloseTo(8, 6);
    expect(props.get('Monitoring_1_WaterElevation')).toBeCloseTo(3.5, 6);
    expect(props.get('Monitoring_1_StratumGlobalIds')).toBe(bh.strata[1].globalId);
    expect((await waterProperties(result.content, bh.strata[0].expressId)).size).toBe(0);
  });

  it('uses MONG_DIS to tell apart installations with the same MONG_ID', async () => {
    const result = ags4ToIfc([
      ...BASE,
      ...installations(['P1', '1.50', '1.00', '1.80'], ['P1', '7.00', '6.00', '8.00']),
      ...readings(['P1', '7.0', 'WDEP', '1.50', 'm'], ['P1', '1.5', 'WDEP', '1.20', 'm']),
    ].join('\n'));
    expect(result.warnings.some((w) => w.code === 'AGS4_DUPLICATE_PIPE')).toBe(false);

    const [bh] = result.boreholes;
    const props = await waterProperties(result.content, bh.expressId);
    expect(props.get('Monitoring_1_PipeDistance')).toBeCloseTo(7, 6);
    expect(props.get('Monitoring_1_PipeTopDepth')).toBeCloseTo(6, 6);
    expect(props.get('Monitoring_1_StratumGlobalIds')).toBe(bh.strata[1].globalId);
    expect(props.get('Monitoring_2_PipeTopDepth')).toBeCloseTo(1, 6);
    expect(props.get('Monitoring_2_StratumGlobalIds')).toBe(bh.strata[0].globalId);
  });

  it('warns once and does not guess when a reading fits several installations or none', async () => {
    const result = ags4ToIfc([
      ...BASE,
      ...installations(['P1', '1.50', '1.00', '1.80'], ['P1', '7.00', '6.00', '8.00']),
      ...readings(['P1', '', 'WDEP', '1.50', 'm'], ['P1', '', 'WDEP', '1.40', 'm'], ['P9', '', 'WDEP', '1.30', 'm']),
    ].join('\n'));
    const messages = result.warnings.filter((w) => w.code === 'AGS4_UNMATCHED_PIPE').map((w) => w.message);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain('match 2 MONG rows');
    expect(messages[1]).toContain('"P9"');

    const props = await waterProperties(result.content, result.boreholes[0].expressId);
    expect(props.get('Monitoring_1_PipeId')).toBe('P1');
    expect(props.has('Monitoring_1_PipeTopDepth')).toBe(false);
    expect(props.has('Monitoring_1_StratumGlobalIds')).toBe(false);
    expect(props.get('Monitoring_3_PipeId')).toBe('P9');
  });

  it('does not turn a displacement reading into a water level', async () => {
    const result = ags4ToIfc([
      ...BASE, ...installations(['S1', '', '', '']), ...readings(['S1', '', 'DISP', '5', 'mm'], ['S1', '', 'WDEP', '1.50', 'm']),
    ].join('\n'));
    const props = await waterProperties(result.content, result.boreholes[0].expressId);
    expect(props.get('Monitoring_1_ReadingMeters')).toBeCloseTo(0.005, 9);
    expect(props.has('Monitoring_1_WaterElevation')).toBe(false);
    expect(props.has('Monitoring_1_StratumGlobalIds')).toBe(false);
    expect(props.get('Monitoring_2_WaterElevation')).toBeCloseTo(3.5, 6);
  });

  it.each([
    ['WDEP', '1.50', 'm', 3.5],
    ['', '1.50', 'm', 3.5],
    ['', '3.50', 'm OD', 3.5],
    ['WLEV', '3.50', 'm', 3.5],
    ['WLEV', '3.50', 'm OD', 3.5],
  ])('reads MOND_TYPE "%s" %s %s as water elevation %d', async (type, value, unit, elevation) => {
    const result = ags4ToIfc([
      ...BASE, ...installations(['P1', '8.00', '', '']), ...readings(['P1', '8.00', type, value, unit]),
    ].join('\n'));
    const props = await waterProperties(result.content, result.boreholes[0].expressId);
    expect(props.get('Monitoring_1_WaterElevation')).toBeCloseTo(elevation, 6);
    expect(result.warnings.some((w) => w.code === 'AGS4_NO_WATER_ELEVATION')).toBe(false);
  });

  it.each([
    ['WHD', '3.00', 'm', 'tip depth is not given'],
    ['WXYZ', '3.00', 'm', 'does not know this type'],
    ['WDEP', '3.00', 'm OD', 'is an elevation'],
    ['WLEV', '3.00', 'm bgl', 'is a depth'],
  ])('writes MOND_TYPE "%s" %s %s without an elevation and says why', async (type, value, unit, reason) => {
    const result = ags4ToIfc([
      ...BASE,
      ...installations(['P1', '8.00', '', '']),
      ...readings(['P1', '8.00', type, value, unit], ['P1', '8.00', type, value, unit]),
    ].join('\n'));
    const props = await waterProperties(result.content, result.boreholes[0].expressId);
    expect(props.get('Monitoring_1_Type')).toBe(type);
    expect(props.get('Monitoring_1_ReadingMeters')).toBeCloseTo(3, 6);
    expect(props.has('Monitoring_1_WaterElevation')).toBe(false);
    expect(props.has('Monitoring_1_StratumGlobalIds')).toBe(false);
    const messages = result.warnings.filter((w) => w.code === 'AGS4_NO_WATER_ELEVATION').map((w) => w.message);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(reason);
  });

  it('does not compare a WLEV level above OD with levels to a local datum', async () => {
    const localDatum = BASE.map((line) => line
      .replace('"LOCA_NATE","LOCA_NATN","LOCA_GL"', '"LOCA_LOCX","LOCA_LOCY","LOCA_LOCZ"'));
    const result = ags4ToIfc([...localDatum, ...readings(['', '', 'WLEV', '3.50', 'm'])].join('\n'));
    const props = await waterProperties(result.content, result.boreholes[0].expressId);
    expect(props.has('Monitoring_1_WaterElevation')).toBe(false);
    expect(result.warnings.find((w) => w.code === 'AGS4_NO_WATER_ELEVATION')?.message).toContain('LOCA_LOCZ');
  });

  it('warns about an HDIA row whose borehole is not in LOCA', () => {
    const result = ags4ToIfc([
      ...BASE,
      '"GROUP","HDIA"',
      '"HEADING","LOCA_ID","HDIA_DIAM"',
      '"UNIT","","mm"',
      '"TYPE","ID","0DP"',
      '"DATA","BH01","200"',
      '"DATA","BH99","150"',
    ].join('\n'));
    expect(result.boreholes[0].diameter).toBeCloseTo(0.2, 6);
    const orphans = result.warnings.filter((w) => w.code === 'AGS4_ORPHAN_ROW');
    expect(orphans).toHaveLength(1);
    expect(orphans[0].group).toBe('HDIA');
    expect(orphans[0].message).toContain('BH99');
  });

  it('does not mix a blank MOND_TYPE reading in m OD with local LOCA_LOCZ levels (r5056278972)', async () => {
    const localDatum = BASE.map((line) => line
      .replace('"LOCA_NATE","LOCA_NATN","LOCA_GL"', '"LOCA_LOCX","LOCA_LOCY","LOCA_LOCZ"'));
    const result = ags4ToIfc([...localDatum, ...readings(['', '', '', '3.50', 'm OD'])].join('\n'));
    const props = await waterProperties(result.content, result.boreholes[0].expressId);
    expect(props.get('Monitoring_1_ReadingMeters')).toBeCloseTo(3.5, 6);
    expect(props.has('Monitoring_1_WaterElevation')).toBe(false);
    expect(props.has('Monitoring_1_StratumGlobalIds')).toBe(false);
    const w = result.warnings.find((item) => item.code === 'AGS4_NO_WATER_ELEVATION');
    expect(w?.message).toContain('LOCA_LOCZ');
    expect(w?.message).not.toContain('undefined');
  });
});
