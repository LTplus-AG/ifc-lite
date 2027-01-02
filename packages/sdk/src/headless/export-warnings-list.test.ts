/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `onWarnings` of `bim.export.ifc` gets the whole list in one call, and no call without a warning (#14882, #14672). */

import type { ExportWarningDetail } from '@ifc-lite/export';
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
  const onWarnings = vi.fn<(warnings: readonly string[], details: readonly ExportWarningDetail[]) => void>();
  expect(String(bim.export.ifc(undefined, { schema: 'IFC4', includeMutations, onWarnings }))).toContain('IFCWALL(');
  return onWarnings.mock.calls;
}

it.each([true, false])('is called once with every warning and matching details, with includeMutations %s', async includeMutations => {
  const calls = await warningCalls("IFCQUANTITYNUMBER('Ratio',$,$,0.5,$)", includeMutations);
  expect(calls).toHaveLength(1);
  // The set held nothing else, so it and its relation are left out and named as well.
  expect(calls[0][0]).toEqual([
    expect.stringContaining("Quantity 'Ratio' in 'Qto_A'"),
    expect.stringContaining('IFCELEMENTQUANTITY'),
    expect.stringContaining('IFCRELDEFINESBYPROPERTIES'),
  ]);
  const details = calls[0][1];
  expect(details).toHaveLength(calls[0][0].length);
  expect(details.map((d) => d.message)).toEqual(calls[0][0]);
  expect(details.every((d) => !('routine' in d))).toBe(true);
});

it.each([true, false])('is not called without a warning, with includeMutations %s', async includeMutations => {
  expect(await warningCalls("IFCQUANTITYCOUNT('Ratio',$,$,2.,$)", includeMutations)).toEqual([]);
});

it('passes routine: true in the second argument for harmless clean-up and propagates callback throws (step3/export-warnings)', async () => {
  const routineFile = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#5=IFCBUILDINGSTOREY('0OSuGGYUFyIf0LtE29OSuS',$,'L1',$,$,$,$,$,.ELEMENT.,0.);
#6=IFCRELAGGREGATES('0OSuGGYUFyIf0LtE29OSuA',$,$,$,#1,(#5));
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,.STANDARD.);
#9=IFCRELCONTAINEDINSPATIALSTRUCTURE('0OSuGGYUFyIf0LtE29OSuC',$,$,$,(#8),#5);
ENDSEC;
END-ISO-10303-21;
`;
  const { bim } = await openModel(new TextEncoder().encode(routineFile));
  const [model] = bim.model.list();
  bim.store.removeEntity({ modelId: model.id, expressId: 8 });

  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const calls: Array<[readonly string[], readonly ExportWarningDetail[]]> = [];
  bim.export.ifc(undefined, { onWarnings: (warnings, details) => { calls.push([warnings, details]); } });
  expect(calls).toHaveLength(1);
  expect(calls[0][1]).toHaveLength(calls[0][0].length);
  expect(calls[0][1]).toEqual([expect.objectContaining({ code: 'relationshipWithheld', routine: true })]);
  expect(warn).not.toHaveBeenCalled();

  // Without onWarnings, HeadlessBackend logs via [bim.export.ifc] only (no duplicate [StepExporter] print).
  bim.export.ifc();
  expect(warn.mock.calls.flat().map(String).some((line) => line.includes('[StepExporter]'))).toBe(false);
  expect(warn.mock.calls.flat().map(String).filter((line) => line.includes('[bim.export.ifc]'))).toHaveLength(1);
  warn.mockRestore();

  // Existing one-argument callbacks keep working.
  const oneArg: string[] = [];
  const cb: (warnings: readonly string[]) => void = (warnings) => { oneArg.push(...warnings); };
  bim.export.ifc(undefined, { onWarnings: cb });
  expect(oneArg).toEqual(calls[0][0]);

  const boom = new Error('stop on warning');
  expect(() => bim.export.ifc(undefined, { onWarnings: () => { throw boom; } })).toThrow(boom);
});
