/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite check` / `delivery` load models here. A DATA section of only
 * unreadable records parsed to an empty store, so the structural and IDS
 * checks ran on nothing and could read as clean (#12226 follow-up).
 */

import { describe, expect, it } from 'vitest';
import { loadModelForDelivery } from './delivery-checks.js';

const withData = (data: string) => new TextEncoder().encode(
  `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${data}ENDSEC;\nEND-ISO-10303-21;\n`);
const load = (bytes: Uint8Array) => loadModelForDelivery('m.ifc', async () => ({ bytes, name: 'm.ifc' }));

describe('loadModelForDelivery refuses an unreadable DATA section', () => {
  it('reports a garbage-only DATA section as an error entry', async () => {
    expect(await load(withData('#1=garbage;\n'))).toMatchObject({ path: 'm.ifc', error: expect.stringMatching(/no record the parser can read/) });
  });

  it('reports a file cut off inside DATA as an error entry, not an empty model (#12230 review)', async () => {
    const cut = new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n/* cut off");
    expect(await load(cut)).toMatchObject({ path: 'm.ifc', error: expect.stringMatching(/truncated/) });
  });

  it('reports a complete file with no DATA section as an error entry (#12230 review)', async () => {
    const noData = new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nEND-ISO-10303-21;\n");
    expect(await load(noData)).toMatchObject({ error: expect.stringMatching(/no DATA section/) });
  });

  it('still loads an empty DATA section and a model with an unreadable record among good ones', async () => {
    expect(await load(withData(''))).toHaveProperty('store');
    const loaded = await load(withData("#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);\n#2=garbage;\n"));
    expect(loaded).toHaveProperty('store.entityCount', 1);
  });

  it('reports binary non-STEP inputs containing NUL bytes as invalid STEP, not NUL-byte ambiguity', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    expect(await load(png)).toEqual({ path: 'm.ifc', error: 'is not a valid IFC/STEP file' });
    const pdf = new TextEncoder().encode('%PDF-1.7\n%\x00\x00\n');
    expect(await load(pdf)).toEqual({ path: 'm.ifc', error: 'is not a valid IFC/STEP file' });
    // Binary metadata containing `ISO-10303-21` + NUL byte must still be rejected as non-STEP (anchored start)
    const pngWithStepTag = new TextEncoder().encode('\x89PNG\r\n\x1a\ntEXtISO-10303-21;\x00\x00');
    expect(await load(pngWithStepTag)).toEqual({ path: 'm.ifc', error: 'is not a valid IFC/STEP file' });
    const ambiguousStep = withData("#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);\n/*\0*/\n");
    expect(await load(ambiguousStep)).toMatchObject({ path: 'm.ifc', error: expect.stringMatching(/could not be checked.*(?:zero byte|NUL)/i) });
  });
});
