/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `query --group-by storey` previously keyed groups by `storey.name`, merging
 * distinct `IfcBuildingStorey` entities that shared a Name (e.g. two "Level 1"
 * storeys in two buildings) across counts and quantity aggregations (#16136).
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { queryCommand } from './query.js';

const guid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(22 - prefix.length, '0')}`;

/**
 * IFC4 model with two buildings, each containing a storey named "Level 1".
 * Building A / Level 1 (#4): Wall A1 (Length 3), Wall A2 (Length 5).
 * Building B / Level 1 (#5): Wall B1 (Length 10).
 */
const TWO_BUILDING_SAME_NAME_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('two-buildings-same-storey.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('PRJ', 1)}',$,'Project',$,$,$,$,$,$);
#2=IFCBUILDING('${guid('BLD', 2)}',$,'Building A',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDING('${guid('BLD', 3)}',$,'Building B',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('${guid('STA', 4)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#5=IFCBUILDINGSTOREY('${guid('STB', 5)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#6=IFCRELAGGREGATES('${guid('AGP', 6)}',$,$,$,#1,(#2,#3));
#7=IFCRELAGGREGATES('${guid('AGA', 7)}',$,$,$,#2,(#4));
#8=IFCRELAGGREGATES('${guid('AGB', 8)}',$,$,$,#3,(#5));
#10=IFCWALL('${guid('WLA', 10)}',$,'Wall A1',$,$,$,$,$,.STANDARD.);
#11=IFCWALL('${guid('WLA', 11)}',$,'Wall A2',$,$,$,$,$,.STANDARD.);
#12=IFCWALL('${guid('WLB', 12)}',$,'Wall B1',$,$,$,$,$,.STANDARD.);
#13=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CTA', 13)}',$,$,$,(#10,#11),#4);
#14=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CTB', 14)}',$,$,$,(#12),#5);
#20=IFCQUANTITYLENGTH('Length',$,$,3.0,$);
#21=IFCELEMENTQUANTITY('${guid('QTA', 21)}',$,'Qto_WallBaseQuantities',$,$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('${guid('RQA', 22)}',$,$,$,(#10),#21);
#23=IFCQUANTITYLENGTH('Length',$,$,5.0,$);
#24=IFCELEMENTQUANTITY('${guid('QTA', 24)}',$,'Qto_WallBaseQuantities',$,$,(#23));
#25=IFCRELDEFINESBYPROPERTIES('${guid('RQA', 25)}',$,$,$,(#11),#24);
#26=IFCQUANTITYLENGTH('Length',$,$,10.0,$);
#27=IFCELEMENTQUANTITY('${guid('QTB', 27)}',$,'Qto_WallBaseQuantities',$,$,(#26));
#28=IFCRELDEFINESBYPROPERTIES('${guid('RQB', 28)}',$,$,$,(#12),#27);
ENDSEC;
END-ISO-10303-21;
`;

/**
 * Unique storey names plus an unplaced wall: output bytes must remain identical
 * to main when no two storeys share a name.
 */
const UNIQUE_STOREYS_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('unique-storeys.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('PRJ', 1)}',$,'Project',$,$,$,$,$,$);
#2=IFCBUILDING('${guid('BLD', 2)}',$,'Building A',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('${guid('STA', 4)}',$,'Ground Floor',$,$,$,$,$,.ELEMENT.,0.);
#5=IFCBUILDINGSTOREY('${guid('STB', 5)}',$,'Upper Floor',$,$,$,$,$,.ELEMENT.,3.);
#6=IFCRELAGGREGATES('${guid('AGP', 6)}',$,$,$,#1,(#2));
#7=IFCRELAGGREGATES('${guid('AGA', 7)}',$,$,$,#2,(#4,#5));
#10=IFCWALL('${guid('WLA', 10)}',$,'Wall G1',$,$,$,$,$,.STANDARD.);
#11=IFCWALL('${guid('WLA', 11)}',$,'Wall G2',$,$,$,$,$,.STANDARD.);
#12=IFCWALL('${guid('WLA', 12)}',$,'Wall G3',$,$,$,$,$,.STANDARD.);
#13=IFCWALL('${guid('WLB', 13)}',$,'Wall U1',$,$,$,$,$,.STANDARD.);
#14=IFCWALL('${guid('WLB', 14)}',$,'Wall U2',$,$,$,$,$,.STANDARD.);
#15=IFCWALL('${guid('WLU', 15)}',$,'Wall Free',$,$,$,$,$,.STANDARD.);
#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CTA', 16)}',$,$,$,(#10,#11,#12),#4);
#17=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CTB', 17)}',$,$,$,(#13,#14),#5);
ENDSEC;
END-ISO-10303-21;
`;

/**
 * Unnamed storeys ($, '') alongside an unplaced wall without a storey.
 */
const UNNAMED_AND_UNPLACED_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('unnamed-storeys.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('PRJ', 1)}',$,'Project',$,$,$,$,$,$);
#2=IFCBUILDING('${guid('BLD', 2)}',$,'Building A',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('${guid('STA', 4)}',$,$,$,$,$,$,$,.ELEMENT.,0.);
#5=IFCBUILDINGSTOREY('${guid('STB', 5)}',$,'',$,$,$,$,$,.ELEMENT.,3.);
#6=IFCRELAGGREGATES('${guid('AGP', 6)}',$,$,$,#1,(#2));
#7=IFCRELAGGREGATES('${guid('AGA', 7)}',$,$,$,#2,(#4,#5));
#10=IFCWALL('${guid('WLA', 10)}',$,'Wall 4',$,$,$,$,$,.STANDARD.);
#11=IFCWALL('${guid('WLB', 11)}',$,'Wall 5',$,$,$,$,$,.STANDARD.);
#12=IFCWALL('${guid('WLU', 12)}',$,'Wall Unplaced',$,$,$,$,$,.STANDARD.);
#13=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CTA', 13)}',$,$,$,(#10),#4);
#14=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CTB', 14)}',$,$,$,(#11),#5);
ENDSEC;
END-ISO-10303-21;
`;

/**
 * Storeys whose literal Names collide with generated labels:
 * - #4 and #5 are both named "Level 1" -> generated "Level 1 #4", "Level 1 #5"
 * - #6 and #7 are literally named "Level 1 #4"
 * - #8 is unnamed -> fallback "Storey #8"
 * - #9 and #10 are literally named "Storey #8"
 * - #11 and #12 are literally named "(no storey)" alongside unplaced wall #29
 */
const COLLIDING_LABELS_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('colliding-storey-labels.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('PRJ', 1)}',$,'Project',$,$,$,$,$,$);
#2=IFCBUILDING('${guid('BLD', 2)}',$,'Building A',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('${guid('ST0', 4)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#5=IFCBUILDINGSTOREY('${guid('ST0', 5)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,3.);
#6=IFCBUILDINGSTOREY('${guid('ST0', 6)}',$,'Level 1 #4',$,$,$,$,$,.ELEMENT.,6.);
#7=IFCBUILDINGSTOREY('${guid('ST0', 7)}',$,'Level 1 #4',$,$,$,$,$,.ELEMENT.,9.);
#8=IFCBUILDINGSTOREY('${guid('ST0', 8)}',$,'',$,$,$,$,$,.ELEMENT.,12.);
#9=IFCBUILDINGSTOREY('${guid('ST0', 9)}',$,'Storey #8',$,$,$,$,$,.ELEMENT.,15.);
#10=IFCBUILDINGSTOREY('${guid('ST0', 10)}',$,'Storey #8',$,$,$,$,$,.ELEMENT.,18.);
#11=IFCBUILDINGSTOREY('${guid('ST0', 11)}',$,'(no storey)',$,$,$,$,$,.ELEMENT.,21.);
#12=IFCBUILDINGSTOREY('${guid('ST0', 12)}',$,'(no storey)',$,$,$,$,$,.ELEMENT.,24.);
#15=IFCRELAGGREGATES('${guid('AGP', 15)}',$,$,$,#1,(#2));
#16=IFCRELAGGREGATES('${guid('AGA', 16)}',$,$,$,#2,(#4,#5,#6,#7,#8,#9,#10,#11,#12));
#20=IFCWALL('${guid('WL0', 20)}',$,'W4',$,$,$,$,$,.STANDARD.);
#21=IFCWALL('${guid('WL0', 21)}',$,'W5',$,$,$,$,$,.STANDARD.);
#22=IFCWALL('${guid('WL0', 22)}',$,'W6',$,$,$,$,$,.STANDARD.);
#23=IFCWALL('${guid('WL0', 23)}',$,'W7',$,$,$,$,$,.STANDARD.);
#24=IFCWALL('${guid('WL0', 24)}',$,'W8',$,$,$,$,$,.STANDARD.);
#25=IFCWALL('${guid('WL0', 25)}',$,'W9',$,$,$,$,$,.STANDARD.);
#26=IFCWALL('${guid('WL0', 26)}',$,'W10',$,$,$,$,$,.STANDARD.);
#27=IFCWALL('${guid('WL0', 27)}',$,'W11',$,$,$,$,$,.STANDARD.);
#28=IFCWALL('${guid('WL0', 28)}',$,'W12',$,$,$,$,$,.STANDARD.);
#29=IFCWALL('${guid('WL0', 29)}',$,'WFree',$,$,$,$,$,.STANDARD.);
#30=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT0', 30)}',$,$,$,(#20),#4);
#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT0', 31)}',$,$,$,(#21),#5);
#32=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT0', 32)}',$,$,$,(#22),#6);
#33=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT0', 33)}',$,$,$,(#23),#7);
#34=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT0', 34)}',$,$,$,(#24),#8);
#35=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT0', 35)}',$,$,$,(#25),#9);
#36=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT0', 36)}',$,$,$,(#26),#10);
#37=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT0', 37)}',$,$,$,(#27),#11);
#38=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CT0', 38)}',$,$,$,(#28),#12);
ENDSEC;
END-ISO-10303-21;
`;

const SINGLE_NO_STOREY_NAME_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('single-no-storey-name.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('PRJ', 1)}',$,'Project',$,$,$,$,$,$);
#2=IFCBUILDING('${guid('BLD', 2)}',$,'Building A',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('${guid('STA', 4)}',$,'(no storey)',$,$,$,$,$,.ELEMENT.,0.);
#5=IFCRELAGGREGATES('${guid('AGP', 5)}',$,$,$,#1,(#2));
#6=IFCRELAGGREGATES('${guid('AGA', 6)}',$,$,$,#2,(#4));
#10=IFCWALL('${guid('WLA', 10)}',$,'Wall In Storey',$,$,$,$,$,.STANDARD.);
#11=IFCWALL('${guid('WLU', 11)}',$,'Wall Unplaced',$,$,$,$,$,.STANDARD.);
#12=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CTA', 12)}',$,$,$,(#10),#4);
ENDSEC;
END-ISO-10303-21;
`;

async function runQuery(args: string[]): Promise<{ stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stderr.write);
  await queryCommand(args);
  return { stdout, stderr };
}

describe('query --group-by storey keeps equal-named storeys separate (#16136)', () => {
  let dir = '';
  let twoBuildingFile = '';
  let uniqueFile = '';
  let unnamedFile = '';
  let collidingFile = '';
  let singleNoStoreyFile = '';

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ifc-query-group-storey-'));
    twoBuildingFile = join(dir, 'two-buildings.ifc');
    uniqueFile = join(dir, 'unique-storeys.ifc');
    unnamedFile = join(dir, 'unnamed-storeys.ifc');
    collidingFile = join(dir, 'colliding-labels.ifc');
    singleNoStoreyFile = join(dir, 'single-no-storey.ifc');
    await writeFile(twoBuildingFile, TWO_BUILDING_SAME_NAME_MODEL, 'utf8');
    await writeFile(uniqueFile, UNIQUE_STOREYS_MODEL, 'utf8');
    await writeFile(unnamedFile, UNNAMED_AND_UNPLACED_MODEL, 'utf8');
    await writeFile(collidingFile, COLLIDING_LABELS_MODEL, 'utf8');
    await writeFile(singleNoStoreyFile, SINGLE_NO_STOREY_NAME_MODEL, 'utf8');
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps two "Level 1" storeys in two buildings separate in table, --count, and --json (#16136)', async () => {
    const table = await runQuery([twoBuildingFile, '--type', 'IfcWall', '--group-by', 'storey']);
    expect(table.stdout).toBe(
      '\nGrouped by storey:\n\n  Level 1 #4: 2\n  Level 1 #5: 1\n\n  Total: 3 entities in 2 groups\n\n',
    );
    vi.restoreAllMocks();

    const withCount = await runQuery([twoBuildingFile, '--type', 'IfcWall', '--group-by', 'storey', '--count']);
    expect(withCount.stdout).toBe(table.stdout);
    vi.restoreAllMocks();

    const json = await runQuery([twoBuildingFile, '--type', 'IfcWall', '--group-by', 'storey', '--json']);
    expect(JSON.parse(json.stdout)).toEqual({
      'Level 1 #4': { count: 2 },
      'Level 1 #5': { count: 1 },
    });
    vi.restoreAllMocks();

    const countJson = await runQuery([twoBuildingFile, '--type', 'IfcWall', '--group-by', 'storey', '--count', '--json']);
    expect(countJson.stdout).toBe(json.stdout);
  });

  it('keeps --sum, --avg, --min, and --max separate per storey when two buildings share a storey name (#16136)', async () => {
    const sumTable = await runQuery([twoBuildingFile, '--type', 'IfcWall', '--group-by', 'storey', '--sum', 'Length']);
    expect(sumTable.stdout).toBe(
      '\nGrouped by storey (sum: Length):\n\n  Level 1 #4:  2 elements,  Length sum: 8\n  Level 1 #5:  1 elements,  Length sum: 10\n\n  Total: 3 entities in 2 groups\n\n',
    );
    vi.restoreAllMocks();

    const sumJson = await runQuery([twoBuildingFile, '--type', 'IfcWall', '--group-by', 'storey', '--sum', 'Length', '--json']);
    expect(JSON.parse(sumJson.stdout)).toEqual({
      'Level 1 #4': { count: 2, Length: 8, matchedEntities: 2 },
      'Level 1 #5': { count: 1, Length: 10, matchedEntities: 1 },
    });
    vi.restoreAllMocks();

    const avgJson = await runQuery([twoBuildingFile, '--type', 'IfcWall', '--group-by', 'storey', '--avg', 'Length', '--json']);
    expect(JSON.parse(avgJson.stdout)).toEqual({
      'Level 1 #4': { count: 2, Length: 4, matchedEntities: 2, aggregation: 'avg' },
      'Level 1 #5': { count: 1, Length: 10, matchedEntities: 1, aggregation: 'avg' },
    });
    vi.restoreAllMocks();

    const minJson = await runQuery([twoBuildingFile, '--type', 'IfcWall', '--group-by', 'storey', '--min', 'Length', '--json']);
    expect(JSON.parse(minJson.stdout)).toEqual({
      'Level 1 #4': { count: 2, Length: 3, matchedEntities: 2, aggregation: 'min' },
      'Level 1 #5': { count: 1, Length: 10, matchedEntities: 1, aggregation: 'min' },
    });
    vi.restoreAllMocks();

    const maxJson = await runQuery([twoBuildingFile, '--type', 'IfcWall', '--group-by', 'storey', '--max', 'Length', '--json']);
    expect(JSON.parse(maxJson.stdout)).toEqual({
      'Level 1 #4': { count: 2, Length: 5, matchedEntities: 2, aggregation: 'max' },
      'Level 1 #5': { count: 1, Length: 10, matchedEntities: 1, aggregation: 'max' },
    });
  });

  it('produces identical bytes when every storey name is unique (#16136)', async () => {
    const table = await runQuery([uniqueFile, '--type', 'IfcWall', '--group-by', 'storey']);
    expect(table.stdout).toBe(
      '\nGrouped by storey:\n\n  Ground Floor: 3\n  Upper Floor: 2\n  (no storey): 1\n\n  Total: 6 entities in 3 groups\n\n',
    );
    vi.restoreAllMocks();

    const json = await runQuery([uniqueFile, '--type', 'IfcWall', '--group-by', 'storey', '--json']);
    expect(json.stdout).toBe(
      JSON.stringify(
        {
          'Ground Floor': { count: 3 },
          'Upper Floor': { count: 2 },
          '(no storey)': { count: 1 },
        },
        null,
        2,
      ) + '\n',
    );
  });

  it('separates unnamed storeys as "Storey #<id>" from elements without a storey "(no storey)" (#16136)', async () => {
    const json = await runQuery([unnamedFile, '--type', 'IfcWall', '--group-by', 'storey', '--json']);
    expect(JSON.parse(json.stdout)).toEqual({
      'Storey #4': { count: 1 },
      'Storey #5': { count: 1 },
      '(no storey)': { count: 1 },
    });
  });

  it('keeps storeys separate when literal names match generated or "(no storey)" labels (#16136)', async () => {
    const json = await runQuery([collidingFile, '--type', 'IfcWall', '--group-by', 'storey', '--json']);
    expect(JSON.parse(json.stdout)).toEqual({
      'Level 1 #4': { count: 1 },
      'Level 1 #5': { count: 1 },
      'Level 1 #4 #6': { count: 1 },
      'Level 1 #4 #7': { count: 1 },
      'Storey #8 #8': { count: 1 },
      'Storey #8 #9': { count: 1 },
      'Storey #8 #10': { count: 1 },
      '(no storey) #11': { count: 1 },
      '(no storey) #12': { count: 1 },
      '(no storey)': { count: 1 },
    });
  });

  it('disambiguates a single storey literally named "(no storey)" when unplaced elements also exist (#16136)', async () => {
    const json = await runQuery([singleNoStoreyFile, '--type', 'IfcWall', '--group-by', 'storey', '--json']);
    expect(JSON.parse(json.stdout)).toEqual({
      '(no storey) #4': { count: 1 },
      '(no storey)': { count: 1 },
    });
  });
});
