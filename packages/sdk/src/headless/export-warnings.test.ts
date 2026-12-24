/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `bim.export.ifc` returns the text alone, so it tells the caller what the export left out (#14882). */

import { afterEach, expect, it, vi } from 'vitest';
import { openModel } from '../headless.js';

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);
#10=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);
#12=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuL',$,'Qto_A',$,$,(#10));
#13=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuM',$,$,$,(#8),#12);
ENDSEC;
END-ISO-10303-21;
`;

afterEach(() => vi.restoreAllMocks());

it.each([true, false])('gives the warnings to onWarnings, with includeMutations %s', async (includeMutations) => {
  const model = await openModel(new TextEncoder().encode(SOURCE));
  const onWarnings = vi.fn();
  const text = model.bim.export.ifc(undefined, { schema: 'IFC4', includeMutations, onWarnings });
  expect(text).not.toContain('IFCQUANTITYNUMBER');
  expect(onWarnings).toHaveBeenCalledTimes(1);
  expect(onWarnings.mock.calls[0][0]).toContain(
    "Quantity 'Ratio' in 'Qto_A' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.");
});

it('prints them without onWarnings, and stays quiet when there are none', async () => {
  const model = await openModel(new TextEncoder().encode(SOURCE));
  // Opening the small file has notices of its own, so only the export is watched.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  model.bim.export.ifc();
  expect(warn).not.toHaveBeenCalled();
  model.bim.export.ifc(undefined, { schema: 'IFC4' });
  expect(warn.mock.calls.flat().join('\n')).toContain("Quantity 'Ratio' in 'Qto_A'");
});
