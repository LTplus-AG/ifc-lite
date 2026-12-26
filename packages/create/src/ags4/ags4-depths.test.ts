/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { Ags4Error, ags4ToIfc } from './index.js';

const LOCA = [
  '"GROUP","LOCA"',
  '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL","LOCA_FDEP"',
  '"UNIT","","m","m","m","m"',
  '"TYPE","ID","2DP","2DP","2DP","2DP"',
  '"DATA","BH01","10.00","20.00","5.00","10.00"',
];

function geol(...intervals: Array<[string, string]>): string[] {
  return [
    '"GROUP","GEOL"',
    '"HEADING","LOCA_ID","GEOL_TOP","GEOL_BASE"',
    '"UNIT","","m","m"',
    '"TYPE","ID","2DP","2DP"',
    ...intervals.map(([top, base]) => `"DATA","BH01","${top}","${base}"`),
  ];
}

function depthGroup(group: string, heading: string, value: string, unit = 'm'): string[] {
  return [
    `"GROUP","${group}"`,
    `"HEADING","LOCA_ID","${heading}"`,
    `"UNIT","","${unit}"`,
    '"TYPE","ID","2DP"',
    `"DATA","BH01","${value}"`,
  ];
}

function errorCode(lines: string[]): string | undefined {
  try {
    ags4ToIfc(lines.join('\n'));
  } catch (err) {
    if (err instanceof Ags4Error) return err.code;
    throw err;
  }
  return undefined;
}

describe('AGS 4 sample and test depth validation', () => {
  it.each([
    ['ISPT', 'ISPT_TOP'],
    ['LNMC', 'SPEC_DPTH'],
    ['LNMC', 'SAMP_TOP'],
    ['LLPL', 'SPEC_DPTH'],
    ['SCPT', 'SCPT_DPTH'],
    ['IVAN', 'IVAN_DPTH'],
  ])('refuses a negative %s.%s and accepts the same positive depth', (group, heading) => {
    expect(errorCode([...LOCA, ...depthGroup(group, heading, '-5.00')])).toBe('INVALID_DEPTH');
    expect(errorCode([...LOCA, ...depthGroup(group, heading, '5.00')])).toBeUndefined();
  });

  it.each([
    ['SAMP_DIA', '-100', 'INVALID_NUMBER'],
    ['SAMP_SDIA', '-100', 'INVALID_NUMBER'],
    ['SAMP_SDIA', '0', 'INVALID_NUMBER'],
    ['SAMP_SDIA', '100', undefined],
  ])(
    'checks that %s "%s" is positive',
    (heading, diameter, code) => {
      expect(errorCode([
        ...LOCA,
        '"GROUP","SAMP"',
        `"HEADING","LOCA_ID","SAMP_TOP","${heading}"`,
        '"UNIT","","m","mm"',
        '"TYPE","ID","2DP","0DP"',
        `"DATA","BH01","2.00","${diameter}"`,
      ])).toBe(code);
    },
  );
});

describe('AGS 4 observations on a layer base', () => {
  /** Indices of the layers whose reopened IFC entity carries the ISPT record. */
  async function layersWithTest(intervals: Array<[string, string]>, depth: string): Promise<number[]> {
    const result = ags4ToIfc([...LOCA, ...geol(...intervals), ...depthGroup('ISPT', 'ISPT_TOP', depth)].join('\n'));
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(result.content).buffer);
    return result.boreholes[0].strata.flatMap((s, i) => (
      extractPropertiesOnDemand(store, s.expressId).some((p) => p.name === 'AGS4_Tests_ISPT') ? [i] : []
    ));
  }

  it('links to the layer above a gap', async () => {
    expect(await layersWithTest([['0', '2.0'], ['3.0', '5.0']], '2.0')).toEqual([0]);
  });

  it('links to the deeper of two overlapping layers at its base', async () => {
    expect(await layersWithTest([['0', '10.0'], ['2.0', '4.0']], '10.0')).toEqual([0]);
  });

  it('links to the lower layer only when layers are continuous', async () => {
    expect(await layersWithTest([['0', '2.0'], ['2.0', '5.0']], '2.0')).toEqual([1]);
  });

  it('links to no layer inside a gap', async () => {
    expect(await layersWithTest([['0', '2.0'], ['3.0', '5.0']], '2.5')).toEqual([]);
  });
});
