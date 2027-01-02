/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { buildIfcxDataStore, EMPTY_SOURCE_BYTES, IfcParser, parseIfcx } from '@ifc-lite/parser';
import { computeValidationIssues } from './compute-validation-issues.js';

const CLEAN_STEP = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('clean.ifc','2027-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0Project0000000000000a',$,'Proj',$,$,$,$,$,$);",
  "#2=IFCSITE('0Site0000000000000000a',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
  "#3=IFCBUILDING('0Building000000000000a',$,'Bldg',$,$,$,$,$,.ELEMENT.,$,$,$);",
  "#4=IFCBUILDINGSTOREY('0Storey00000000000000a',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);",
  "#5=IFCRELAGGREGATES('0Agg10000000000000000a',$,$,$,#1,(#2));",
  "#6=IFCRELAGGREGATES('0Agg20000000000000000a',$,$,$,#2,(#3));",
  "#7=IFCRELAGGREGATES('0Agg30000000000000000a',$,$,$,#3,(#4));",
  "#8=IFCWALL('0Wall0000000000000000a',$,'Wall 1',$,$,$,$,$,$);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

describe('computeValidationIssues gentle unread-record handling', () => {
  it('returns no issues on a clean STEP model and no file-not-evaluated on tabular IFCX', async () => {
    const cleanStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(CLEAN_STEP).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    expect(computeValidationIssues(cleanStore).some(i => i.rule === 'file-not-evaluated' || i.rule === 'records-not-read')).toBe(false);

    const ifcxJson = JSON.stringify({
      header: { id: 'ifcx-test', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 't', timestamp: '2027-01-01T00:00:00Z' },
      imports: [],
      schemas: {},
      data: [{ path: 'root', attributes: { note: 'ISO-10303-21;/*/' } }],
    });
    const buf = new TextEncoder().encode(ifcxJson).buffer as ArrayBuffer;
    const store = buildIfcxDataStore(await parseIfcx(buf), buf);
    expect(computeValidationIssues(store).some(issue => issue.rule === 'file-not-evaluated')).toBe(false);
  });

  it('prepends records-not-read while still running all structural checks on partially read files', async () => {
    // Missing IfcBuildingStorey warning + repeated ID #9 -> both records-not-read AND has-storeys are reported!
    const duplicateStep = CLEAN_STEP
      .replace("#4=IFCBUILDINGSTOREY('0Storey00000000000000a',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);\n", '')
      .replace("#7=IFCRELAGGREGATES('0Agg30000000000000000a',$,$,$,#3,(#4));\n", '')
      .replace('ENDSEC;\nEND-ISO-10303-21;', "#9=IFCDIRECTION((1.,0.,0.));\n#9=IFCDIRECTION((0.,1.,0.));\nENDSEC;\nEND-ISO-10303-21;");
    const duplicateStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(duplicateStep).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const dupIssues = computeValidationIssues(duplicateStore);
    expect(dupIssues[0]).toMatchObject({
      severity: 'error',
      rule: 'records-not-read',
      entityId: 9,
      message: expect.stringMatching(/#9/),
      notEvaluated: [{ expressId: 9, reason: expect.stringMatching(/#9/) }],
    });
    expect(dupIssues.some(i => i.rule === 'has-storeys')).toBe(true);
    expect(dupIssues.some(i => i.rule === 'file-not-evaluated')).toBe(false);

    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const wideStep = CLEAN_STEP.replace(
        'ENDSEC;\nEND-ISO-10303-21;',
        `#11=IFCDOOR('0aBcDeFgHiJkLmNoPqRsT2',$,'Wide',$,$,$,$,$,$${',$'.repeat(260)});\nENDSEC;\nEND-ISO-10303-21;`,
      );
      const wideStore = await new IfcParser().parseColumnar(
        new TextEncoder().encode(wideStep).buffer as ArrayBuffer,
        { disableWorkerScan: true },
      );
      const wideIssues = computeValidationIssues(wideStore);
      expect(wideIssues[0]).toEqual({
        severity: 'error',
        rule: 'records-not-read',
        entityId: 11,
        message: expect.stringMatching(/#11.*too wide/i),
        notEvaluated: [{ expressId: 11, reason: expect.stringMatching(/#11.*too wide/i) }],
      });
      expect(wideIssues.some(i => i.rule === 'quantity-completeness')).toBe(true);
      expect(wideIssues.some(i => i.rule === 'file-not-evaluated')).toBe(false);
    } finally {
      spy.mockRestore();
    }

    // Synthetic scanWarnings-only store falls back to records-not-read gently without throwing.
    const cleanStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(CLEAN_STEP).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const syntheticIssues = computeValidationIssues({
      ...cleanStore,
      unreadRecords: undefined,
      scanWarnings: ['scan: synthetic warning'],
    });
    expect(syntheticIssues[0]).toEqual({
      severity: 'error',
      rule: 'records-not-read',
      message: 'synthetic warning',
      notEvaluated: [{ expressId: null, reason: 'synthetic warning' }],
    });
  });

  it('returns [file-not-evaluated] only when nothing reliable can be read', async () => {
    const cleanStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(CLEAN_STEP).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    expect(computeValidationIssues({ ...cleanStore, source: EMPTY_SOURCE_BYTES })).toEqual([
      { severity: 'error', rule: 'file-not-evaluated', message: expect.stringMatching(/no retained STEP source/) },
    ]);

    const ambiguousStep = CLEAN_STEP.replace('DATA;', 'DATA;\n/*/ a */');
    const ambiguousStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(ambiguousStep).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    expect(computeValidationIssues(ambiguousStore)).toEqual([
      { severity: 'error', rule: 'file-not-evaluated', message: expect.stringMatching(/comment/i) },
    ]);

    const truncatedStep = CLEAN_STEP.replace(/\nENDSEC;\nEND-ISO-10303-21;$/, '');
    const truncatedStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(truncatedStep).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    expect(computeValidationIssues(truncatedStore)).toEqual([
      { severity: 'error', rule: 'file-not-evaluated', message: expect.stringMatching(/truncated/i) },
    ]);
  });
});
