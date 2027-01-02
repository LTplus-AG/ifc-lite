/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** CLI `HeadlessBackend.store.removeEntity` shares the SDK's left-behind assembly-parts warning (#16138). */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { createBimContext } from '@ifc-lite/sdk';
import { HeadlessBackend } from './headless-backend.js';

const ASSEMBLY_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('a.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);
#20=IFCCURTAINWALL('0000000000000000000020',$,'CW-1',$,$,$,$,$,.NOTDEFINED.);
#100=IFCMEMBER('0000000000000000000100',$,'M0',$,$,$,$,$,.MULLION.);
#30=IFCRELAGGREGATES('0000000000000000000030',$,$,$,#20,(#100));
ENDSEC;
END-ISO-10303-21;
`;

describe('CLI headless removeEntity warns when assembly parts stay behind (#16138)', () => {
  // Only this warning counts. The parser also warns about these small files, e.g. that they name no unit.
  const warn = vi.fn<(message: string) => void>();

  beforeEach(() => {
    warn.mockClear();
    vi.spyOn(console, 'warn').mockImplementation((message: unknown) => {
      if (String(message).startsWith('[@ifc-lite/sdk] Deleted ')) warn(String(message));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('warns once when an assembly is removed without its parts', async () => {
    const bytes = new TextEncoder().encode(ASSEMBLY_IFC);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { disableWorkerScan: true });
    const bim = createBimContext({ backend: new HeadlessBackend(store, 'a.ifc') });

    expect(bim.store.removeEntity({ modelId: 'default', expressId: 20 })).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('IfcCurtainWall #20 "CW-1"');
    expect(String(warn.mock.calls[0][0])).toContain('#100');
  });
});
