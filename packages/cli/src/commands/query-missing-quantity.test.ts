/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for #16209:
 * CLI `query`, `ask`, `analyze`, and `export` must distinguish an omitted STEP
 * quantity measurement (`$`) from an explicit `0.`, excluding missing
 * measurements from aggregations, sorting, filters, inspection, heatmaps, and
 * column reads without mutating public API shapes.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { openModel } from '@ifc-lite/sdk/headless';
import { queryCommand } from './query.js';
import { propsCommand } from './props.js';
import { RECIPES } from './ask.js';
import { evaluateWhere } from './analyze.js';
import { resolveColumnValue } from './export.js';

const guid = (n: number): string => `QTYM${String(n).padStart(18, '0')}`;

function buildTakeoffModel(secondRunLiteral: string, secondAreaLiteral = '$'): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('takeoff-missing.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCBUILDING('${guid(10)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#11=IFCBUILDINGSTOREY('${guid(11)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#10));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#10,(#11));
#20=IFCWALL('${guid(20)}',$,'Wall Measured',$,$,$,$,'W1',$);
#21=IFCWALL('${guid(21)}',$,'Wall Second',$,$,$,$,'W2',$);
#22=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(22)}',$,$,$,(#20,#21),#11);
#30=IFCQUANTITYLENGTH('Run',$,$,7.,$);
#31=IFCQUANTITYAREA('GrossSideArea',$,$,12.,$);
#32=IFCELEMENTQUANTITY('${guid(32)}',$,'Takeoff',$,$,(#30,#31));
#33=IFCRELDEFINESBYPROPERTIES('${guid(33)}',$,$,$,(#20),#32);
#40=IFCQUANTITYLENGTH('Run',$,$,${secondRunLiteral},$);
#41=IFCQUANTITYAREA('GrossSideArea',$,$,${secondAreaLiteral},$);
#42=IFCELEMENTQUANTITY('${guid(42)}',$,'Takeoff',$,$,(#40,#41));
#43=IFCRELDEFINESBYPROPERTIES('${guid(43)}',$,$,$,(#21),#42);
ENDSEC;
END-ISO-10303-21;
`;
}

const MULTI_MATCH_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('multi-match.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#10=IFCBUILDING('${guid(10)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#11=IFCBUILDINGSTOREY('${guid(11)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#10));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#10,(#11));
#20=IFCWALL('${guid(20)}',$,'Wall Dual',$,$,$,$,'W1',$);
#22=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(22)}',$,$,$,(#20),#11);
#30=IFCQUANTITYLENGTH('Run',$,$,3.,$);
#31=IFCELEMENTQUANTITY('${guid(31)}',$,'SetA',$,$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('${guid(32)}',$,$,$,(#20),#31);
#40=IFCQUANTITYLENGTH('Run',$,$,4.,$);
#41=IFCELEMENTQUANTITY('${guid(41)}',$,'SetB',$,$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('${guid(42)}',$,$,$,(#20),#41);
ENDSEC;
END-ISO-10303-21;
`;

const ONLY_MISSING_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('only-missing.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#10=IFCBUILDING('${guid(10)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#11=IFCBUILDINGSTOREY('${guid(11)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#10));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#10,(#11));
#20=IFCWALL('${guid(20)}',$,'Wall Missing',$,$,$,$,'W1',$);
#22=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(22)}',$,$,$,(#20),#11);
#30=IFCQUANTITYAREA('GrossSideArea',$,$,$,$);
#31=IFCELEMENTQUANTITY('${guid(31)}',$,'Qto_WallBaseQuantities',$,$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('${guid(32)}',$,$,$,(#20),#31);
ENDSEC;
END-ISO-10303-21;
`;

const ONLY_ZERO_MODEL = ONLY_MISSING_MODEL.replace(
  "#30=IFCQUANTITYAREA('GrossSideArea',$,$,$,$);",
  "#30=IFCQUANTITYAREA('GrossSideArea',$,$,0.,$);",
);

function buildWwrExteriorModel(windowAreaLiteral: string, wallAreaLiteral: string, includeIsExternal = true): string {
  const isExternalLines = includeIsExternal
    ? `#50=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#51=IFCPROPERTYSET('${guid(51)}',$,'Pset_WallCommon',$,(#50));
#52=IFCRELDEFINESBYPROPERTIES('${guid(52)}',$,$,$,(#20),#51);`
    : '';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('wwr-ext.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#10=IFCBUILDING('${guid(10)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#11=IFCBUILDINGSTOREY('${guid(11)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#10));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#10,(#11));
#20=IFCWALL('${guid(20)}',$,'Ext Wall',$,$,$,$,'W1',$);
#21=IFCWINDOW('${guid(21)}',$,'Win 1',$,$,$,$,'WIN1',$,$);
#22=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(22)}',$,$,$,(#20,#21),#11);
#30=IFCQUANTITYAREA('GrossSideArea',$,$,${wallAreaLiteral},$);
#31=IFCELEMENTQUANTITY('${guid(31)}',$,'Qto_WallBaseQuantities',$,$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('${guid(32)}',$,$,$,(#20),#31);
#40=IFCQUANTITYAREA('Area',$,$,${windowAreaLiteral},$);
#41=IFCELEMENTQUANTITY('${guid(41)}',$,'Qto_WindowBaseQuantities',$,$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('${guid(42)}',$,$,$,(#21),#41);
${isExternalLines}
ENDSEC;
END-ISO-10303-21;
`;
}

let tmpDir: string;
let missingModelPath: string;
let explicitZeroModelPath: string;
let multiMatchPath: string;

async function runQueryJson<T = Record<string, unknown>>(args: string[]): Promise<T> {
  let stdout = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

  await queryCommand([...args, '--json']);
  return JSON.parse(stdout) as T;
}

async function runPropsJson<T = Record<string, unknown>>(args: string[]): Promise<T> {
  let stdout = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

  await propsCommand(args);
  return JSON.parse(stdout) as T;
}

beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'ifc-lite-query-missing-qty-'));
  missingModelPath = join(tmpDir, 'missing.ifc');
  explicitZeroModelPath = join(tmpDir, 'explicit-zero.ifc');
  multiMatchPath = join(tmpDir, 'multi-match.ifc');
  await writeFile(missingModelPath, buildTakeoffModel('$', '$'), 'utf8');
  await writeFile(explicitZeroModelPath, buildTakeoffModel('0.', '0.'), 'utf8');
  await writeFile(multiMatchPath, MULTI_MATCH_MODEL, 'utf8');
});

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CLI query excludes missing ($) quantities while keeping explicit 0. (#16209)', () => {
  it('excludes missing ($) from --sum, --avg, --min, --max, --group-by, and --where', async () => {
    expect(await runQueryJson([missingModelPath, '--type', 'IfcWall', '--sum', 'Run'])).toMatchObject({
      total: 7,
      matchedEntities: 1,
      totalEntities: 2,
    });
    expect(await runQueryJson([missingModelPath, '--type', 'IfcWall', '--sum', 'Takeoff.Run'])).toMatchObject({
      total: 7,
      matchedEntities: 1,
      totalEntities: 2,
    });
    expect(await runQueryJson([missingModelPath, '--type', 'IfcWall', '--avg', 'Run'])).toMatchObject({
      average: 7,
      matchedEntities: 1,
      totalEntities: 2,
    });
    expect(await runQueryJson([missingModelPath, '--type', 'IfcWall', '--min', 'Run'])).toMatchObject({
      min: 7,
      matchedEntities: 1,
      totalEntities: 2,
    });
    expect(await runQueryJson([missingModelPath, '--type', 'IfcWall', '--max', 'Run'])).toMatchObject({
      max: 7,
      matchedEntities: 1,
      totalEntities: 2,
    });
    expect(await runQueryJson([missingModelPath, '--type', 'IfcWall', '--group-by', 'storey', '--avg', 'Run'])).toEqual({
      'Level 1': { count: 2, Run: 7, matchedEntities: 1, aggregation: 'avg' },
    });

    const whereEqZero = await runQueryJson<Array<{ name: string }>>([
      missingModelPath, '--type', 'IfcWall', '--where', 'Takeoff.Run=0',
    ]);
    expect(whereEqZero).toEqual([]);

    const whereExists = await runQueryJson<Array<{ name: string }>>([
      missingModelPath, '--type', 'IfcWall', '--where', 'Takeoff.Run',
    ]);
    expect(whereExists.map((e) => e.name)).toEqual(['Wall Measured']);
  });

  it('sorts missing ($) last in --sort while sorting explicit 0. before positive numbers', async () => {
    const sortedMissing = await runQueryJson<Array<{ name: string }>>([
      missingModelPath, '--type', 'IfcWall', '--sort', 'Run',
    ]);
    expect(sortedMissing.map((e) => e.name)).toEqual(['Wall Measured', 'Wall Second']);

    const sortedZero = await runQueryJson<Array<{ name: string }>>([
      explicitZeroModelPath, '--type', 'IfcWall', '--sort', 'Run',
    ]);
    expect(sortedZero.map((e) => e.name)).toEqual(['Wall Second', 'Wall Measured']);
  });

  it('counts explicit 0. as a real measurement across --sum, --avg, --min, --where, and --quantity-names', async () => {
    expect(await runQueryJson([explicitZeroModelPath, '--type', 'IfcWall', '--sum', 'Run'])).toMatchObject({
      total: 7,
      matchedEntities: 2,
      totalEntities: 2,
    });
    expect(await runQueryJson([explicitZeroModelPath, '--type', 'IfcWall', '--avg', 'Run'])).toMatchObject({
      average: 3.5,
      matchedEntities: 2,
      totalEntities: 2,
    });
    expect(await runQueryJson([explicitZeroModelPath, '--type', 'IfcWall', '--min', 'Run'])).toMatchObject({
      min: 0,
      matchedEntities: 2,
      totalEntities: 2,
    });
    const whereEqZero = await runQueryJson<Array<{ name: string }>>([
      explicitZeroModelPath, '--type', 'IfcWall', '--where', 'Takeoff.Run=0',
    ]);
    expect(whereEqZero.map((e) => e.name)).toEqual(['Wall Second']);

    const qnamesMissing = await runQueryJson<{ availableQuantities: Record<string, Record<string, { foundIn: string }>> }>([
      missingModelPath, '--type', 'IfcWall', '--quantity-names',
    ]);
    expect(qnamesMissing.availableQuantities.Takeoff.Run.foundIn).toBe('1/2 entities');
  });

  it('counts matchedEntities once per entity even when multiple quantity sets match', async () => {
    expect(await runQueryJson([multiMatchPath, '--type', 'IfcWall', '--sum', 'Run'])).toMatchObject({
      total: 7,
      matchedEntities: 1,
      totalEntities: 1,
    });
  });

  it('serializes missing ($) quantities as null and explicit 0. as 0 in query --quantities and props', async () => {
    type DetailRow = { name: string; quantities: Array<{ name: string; quantities: Array<{ name: string; value: number | null }> }> };
    const queryMissing = await runQueryJson<DetailRow[]>([
      missingModelPath, '--type', 'IfcWall', '--quantities',
    ]);
    const missingWall = queryMissing.find((e) => e.name === 'Wall Second')!;
    expect(missingWall.quantities[0].quantities.find((q) => q.name === 'Run')?.value).toBeNull();
    expect(missingWall.quantities[0].quantities.find((q) => q.name === 'GrossSideArea')?.value).toBeNull();

    const queryZero = await runQueryJson<DetailRow[]>([
      explicitZeroModelPath, '--type', 'IfcWall', '--quantities',
    ]);
    const zeroWall = queryZero.find((e) => e.name === 'Wall Second')!;
    expect(zeroWall.quantities[0].quantities.find((q) => q.name === 'Run')?.value).toBe(0);
    expect(zeroWall.quantities[0].quantities.find((q) => q.name === 'GrossSideArea')?.value).toBe(0);

    const propsMissing = await runPropsJson<DetailRow>([missingModelPath, '--id', '21']);
    expect(propsMissing.quantities[0].quantities.find((q) => q.name === 'Run')?.value).toBeNull();
    expect(propsMissing.quantities[0].quantities.find((q) => q.name === 'GrossSideArea')?.value).toBeNull();

    const propsZero = await runPropsJson<DetailRow>([explicitZeroModelPath, '--id', '21']);
    expect(propsZero.quantities[0].quantities.find((q) => q.name === 'Run')?.value).toBe(0);
    expect(propsZero.quantities[0].quantities.find((q) => q.name === 'GrossSideArea')?.value).toBe(0);
  });
});

describe('CLI ask, analyze, and export distinguish missing ($) from explicit 0. (#16209)', () => {
  it('ask total-wall-area, window-wall-ratio, and exterior-walls report null when omitted ($) and 0 for explicit 0.', async () => {
    const wallAreaRecipe = RECIPES.find((r) => r.name === 'total-wall-area')!;
    const wwrRecipe = RECIPES.find((r) => r.name === 'window-wall-ratio')!;
    const extWallRecipe = RECIPES.find((r) => r.name === 'exterior-walls')!;

    const missingSession = await openModel(new TextEncoder().encode(ONLY_MISSING_MODEL), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    const zeroSession = await openModel(new TextEncoder().encode(ONLY_ZERO_MODEL), {
      modelId: 'z',
      disableWorkerScan: true,
    });
    const wwrMissingWin = await openModel(new TextEncoder().encode(buildWwrExteriorModel('$', '20.')), {
      modelId: 'wwr-m',
      disableWorkerScan: true,
    });
    const wwrZeroWin = await openModel(new TextEncoder().encode(buildWwrExteriorModel('0.', '20.')), {
      modelId: 'wwr-z',
      disableWorkerScan: true,
    });
    const extMissing = await openModel(new TextEncoder().encode(buildWwrExteriorModel('4.', '$', true)), {
      modelId: 'ext-m',
      disableWorkerScan: true,
    });
    const extZero = await openModel(new TextEncoder().encode(buildWwrExteriorModel('4.', '0.', true)), {
      modelId: 'ext-z',
      disableWorkerScan: true,
    });
    const extFallbackMissing = await openModel(new TextEncoder().encode(buildWwrExteriorModel('4.', '$', false)), {
      modelId: 'ext-fb-m',
      disableWorkerScan: true,
    });
    try {
      const missingOut = wallAreaRecipe.execute(missingSession.bim, missingSession.store);
      expect(missingOut.value).toBeNull();
      expect(missingOut.matchedEntities).toBe(0);

      const zeroOut = wallAreaRecipe.execute(zeroSession.bim, zeroSession.store);
      expect(zeroOut.value).toBe(0);
      expect(zeroOut.matchedEntities).toBe(1);

      const wwrMissingOut = wwrRecipe.execute(wwrMissingWin.bim, wwrMissingWin.store);
      expect(wwrMissingOut.ratio).toBeNull();
      expect(wwrMissingOut.windowArea).toBeNull();
      expect(wwrMissingOut.wallArea).toBe(20);
      expect(wwrMissingOut.answer).not.toContain('0%');

      const wwrZeroOut = wwrRecipe.execute(wwrZeroWin.bim, wwrZeroWin.store);
      expect(wwrZeroOut.ratio).toBe(0);
      expect(wwrZeroOut.windowArea).toBe(0);
      expect(wwrZeroOut.wallArea).toBe(20);

      const extMissingOut = extWallRecipe.execute(extMissing.bim, extMissing.store);
      expect(extMissingOut.area).toBeNull();
      expect(extMissingOut.count).toBe(1);
      expect(extMissingOut.answer).not.toContain('0 m2');

      const extZeroOut = extWallRecipe.execute(extZero.bim, extZero.store);
      expect(extZeroOut.area).toBe(0);
      expect(extZeroOut.count).toBe(1);

      const extFallbackOut = extWallRecipe.execute(extFallbackMissing.bim, extFallbackMissing.store);
      expect(extFallbackOut.area).toBeNull();
      expect(extFallbackOut.count).toBe(1);
    } finally {
      missingSession.close();
      zeroSession.close();
      wwrMissingWin.close();
      wwrZeroWin.close();
      extMissing.close();
      extZero.close();
      extFallbackMissing.close();
    }
  });

  it('analyze evaluateWhere and export resolveColumnValue treat missing ($) as absent and explicit 0. as 0', async () => {
    const missingSession = await openModel(new TextEncoder().encode(buildTakeoffModel('$', '$')), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    const zeroSession = await openModel(new TextEncoder().encode(buildTakeoffModel('0.', '0.')), {
      modelId: 'z',
      disableWorkerScan: true,
    });
    try {
      const missingWall = missingSession.bim.entity({ modelId: 'm', expressId: 21 })!;
      expect(evaluateWhere(missingSession.bim, missingWall.ref, 'Takeoff.Run=0')).toBe(false);
      expect(evaluateWhere(missingSession.bim, missingWall.ref, 'Run<5')).toBe(false);
      expect(resolveColumnValue(missingWall, 'Takeoff.Run', missingSession.bim)).toBeNull();
      expect(resolveColumnValue(missingWall, 'Run', missingSession.bim)).toBeNull();

      const zeroWall = zeroSession.bim.entity({ modelId: 'z', expressId: 21 })!;
      expect(evaluateWhere(zeroSession.bim, zeroWall.ref, 'Takeoff.Run=0')).toBe(true);
      expect(evaluateWhere(zeroSession.bim, zeroWall.ref, 'Run<5')).toBe(true);
      expect(resolveColumnValue(zeroWall, 'Takeoff.Run', zeroSession.bim)).toBe(0);
      expect(resolveColumnValue(zeroWall, 'Run', zeroSession.bim)).toBe(0);
    } finally {
      missingSession.close();
      zeroSession.close();
    }
  });
});
