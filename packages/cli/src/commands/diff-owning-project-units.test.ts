/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `diff` and `git-diff` read each entity in the units of its own project
 * (#14634). Before, a wall of a second project was read in the first project's
 * units: the same width in another unit was reported as changed, and another
 * width with the same number as unchanged.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diffModels, initDiff } from '@ifc-lite/diff';
import { beforeAll, describe, expect, it } from 'vitest';
import { runGitDiff } from '../git/index.js';
import { loadIfcBytes } from '../loader.js';
import { buildFileFingerprints } from './diff-engine.js';
import { guid } from './diff-test-helpers.js';

// #8042: these tests call synchronous hashing APIs directly.
beforeAll(async () => { await initDiff(); });

const METRE = 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)';
const MILLIMETRE = 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)';
const GRAM = 'IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.)';
/** An SI unit with a name that is not one: declared, but nobody can read it. */
const UNREADABLE = 'IFCSIUNIT(*,.LENGTHUNIT.,$,.CUBIT.)';

/** The unit of a project (`$` for a project without units) and the width written on its wall. */
interface ProjectSide { unit: string; width: string }

/** `WAL1` is in the first project and `WAL2` in the second. */
function twoProjectModel(first: ProjectSide, second: ProjectSide): string {
  const project = (at: number, { unit, width }: ProjectSide) => `
#${at}0= IFCPROJECT('${guid(`PRO${at}`)}',$,'P${at}',$,$,$,$,$,${unit === '$' ? '$' : `#${at}1`});
${unit === '$' ? '' : `#${at}1= IFCUNITASSIGNMENT((#${at}2));\n#${at}2= ${unit};`}
#${at}3= IFCBUILDINGSTOREY('${guid(`STO${at}`)}',$,'L${at}',$,$,$,$,$,.ELEMENT.,0.);
#${at}4= IFCRELAGGREGATES('${guid(`AGG${at}`)}',$,$,$,#${at}0,(#${at}3));
#${at}5= IFCWALL('${guid(`WAL${at}`)}',$,'Wall ${at}',$,$,$,$,$,$);
#${at}6= IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(`CON${at}`)}',$,$,$,(#${at}5),#${at}3);
#${at}7= IFCPROPERTYSET('${guid(`PSE${at}`)}',$,'Pset_X',$,(#${at}8));
#${at}8= IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(${width}),$);
#${at}9= IFCRELDEFINESBYPROPERTIES('${guid(`REP${at}`)}',$,$,$,(#${at}5),#${at}7);
#${at}10= IFCELEMENTQUANTITY('${guid(`QSE${at}`)}',$,'Qto_WallBaseQuantities',$,$,(#${at}11));
#${at}11= IFCQUANTITYLENGTH('Width',$,$,${width},$);
#${at}12= IFCRELDEFINESBYPROPERTIES('${guid(`REQ${at}`)}',$,$,$,(#${at}5),#${at}10);`;
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;${project(1, first)}${project(2, second)}
ENDSEC;
END-ISO-10303-21;
`;
}

const FIRST: ProjectSide = { unit: METRE, width: '1.' };
const FIRST_MM: ProjectSide = { unit: MILLIMETRE, width: '1000.' };

const fingerprintsOf = async (ifc: string) => buildFileFingerprints(await loadIfcBytes(new TextEncoder().encode(ifc), 'model'));

async function secondWall(base: ProjectSide, head: ProjectSide, first = FIRST) {
  const entries = diffModels(
    await fingerprintsOf(twoProjectModel(first, base)), await fingerprintsOf(twoProjectModel(first, head)), { scope: 'data' }).byKey;
  expect(entries.get(guid('WAL1'))?.state).toBe('unchanged');
  return entries.get(guid('WAL2'))?.state;
}

describe('diff reads the units of the owning project (#14634)', () => {
  it('does not report a width that was only written in another unit', async () => {
    for (const first of [FIRST, FIRST_MM]) {
      expect(await secondWall({ unit: MILLIMETRE, width: '2500.' }, { unit: METRE, width: '2.5' }, first), first.unit).toBe('unchanged');
    }
  });

  it('reports the same number in another unit', async () => {
    for (const first of [FIRST, FIRST_MM]) {
      expect(await secondWall({ unit: MILLIMETRE, width: '2500.' }, { unit: METRE, width: '2500.' }, first), first.unit).toBe('modified');
    }
  });

  it('reads a second project without a length unit in the unit of the file (#15690)', async () => {
    const millimetres: ProjectSide = { unit: MILLIMETRE, width: '2500.' };
    for (const unit of ['$', GRAM]) {
      expect(await secondWall(millimetres, { unit, width: '2500.' }, FIRST_MM), unit).toBe('unchanged');
      expect(await secondWall({ unit: METRE, width: '2.5' }, { unit, width: '2500.' }, FIRST_MM), unit).toBe('unchanged');
    }
  });

  it('does not read a length unit that cannot be read as the unit of the file', async () => {
    expect(await secondWall({ unit: MILLIMETRE, width: '2500.' }, { unit: UNREADABLE, width: '2500.' }, FIRST_MM)).toBe('modified');
  });
});

describe('git-diff reads the units of the owning project (#14634)', () => {
  it('lists the wall only when its width changed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-two-projects-'));
    try {
      const oldPath = join(dir, 'old.ifc');
      const newPath = join(dir, 'new.ifc');
      const changed = async (head: ProjectSide) => {
        await writeFile(oldPath, twoProjectModel(FIRST, { unit: MILLIMETRE, width: '2500.' }), 'utf-8');
        await writeFile(newPath, twoProjectModel(FIRST, head), 'utf-8');
        const result = await runGitDiff({ displayPath: 'model.ifc', oldPath, newPath });
        return result.modified.find((element) => element.globalId === guid('WAL2'));
      };
      expect(await changed({ unit: METRE, width: '2.5' })).toBeUndefined();
      const wall = await changed({ unit: METRE, width: '3.' });
      expect(wall?.properties).toHaveLength(1);
      expect(wall?.quantities).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
