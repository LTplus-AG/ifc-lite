/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `onWarnings` of `bim.export.ifc` gets the whole list in one call, and no call without a warning (#14882, #14672). */

import { expect, it, vi } from 'vitest';
import { openModel } from '../headless.js';

const file = (quantity: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);
#10=${quantity};
#12=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuL',$,'Qto_A',$,$,(#10));
#13=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuM',$,$,$,(#8),#12);
ENDSEC;
END-ISO-10303-21;
`;

async function warningCalls(quantity: string, includeMutations: boolean) {
  const { bim } = await openModel(new TextEncoder().encode(file(quantity)));
  const onWarnings = vi.fn<(warnings: readonly string[]) => void>();
  expect(String(bim.export.ifc(undefined, { schema: 'IFC4', includeMutations, onWarnings }))).toContain('IFCWALL(');
  return onWarnings.mock.calls;
}

it.each([true, false])('is called once with every warning, with includeMutations %s', async includeMutations => {
  const calls = await warningCalls("IFCQUANTITYNUMBER('Ratio',$,$,0.5,$)", includeMutations);
  expect(calls).toHaveLength(1);
  // The set held nothing else, so it and its relation are left out and named as well.
  expect(calls[0][0]).toEqual([
    expect.stringContaining("Quantity 'Ratio' in 'Qto_A'"),
    expect.stringContaining('IFCELEMENTQUANTITY'),
    expect.stringContaining('IFCRELDEFINESBYPROPERTIES'),
  ]);
});

it.each([true, false])('is not called without a warning, with includeMutations %s', async includeMutations => {
  expect(await warningCalls("IFCQUANTITYCOUNT('Ratio',$,$,2.,$)", includeMutations)).toEqual([]);
});
