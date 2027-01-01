/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A script that deletes a project and saves is told what the project leaves in another length unit (#16082). */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runCommand } from './run.js';

const project = (o: number, name: string, prefix: string) => `
#${o + 1}=IFCPROJECT('${String(o + 1).padStart(22, '0')}',$,'${name}',$,$,$,$,$,#${o + 2});
#${o + 2}=IFCUNITASSIGNMENT((#${o + 3}));
#${o + 3}=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);
#${o + 4}=IFCSITE('${String(o + 4).padStart(22, '0')}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#${o + 5}=IFCRELAGGREGATES('${String(o + 5).padStart(22, '0')}',$,$,$,#${o + 1},(#${o + 4}));`;
const file = (second: string) => `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;${project(0, 'Main', '$')}${project(100, 'Annex', second)}
ENDSEC;
END-ISO-10303-21;`;
const DELETE_AND_SAVE = `const [model] = bim.model.list();
bim.store.removeEntity({ modelId: model.id, expressId: 101 });
bim.export.ifc();`;

let dir: string | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

async function warningsOf(second: string): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), 'ifc-run-'));
  await writeFile(join(dir, 'm.ifc'), file(second));
  await writeFile(join(dir, 's.js'), DELETE_AND_SAVE);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await runCommand([join(dir, 's.js'), join(dir, 'm.ifc')]);
  return warn.mock.calls.flat().map(String).filter((text) => text.includes('was deleted')).join('\n');
}

it('names the project, both units, the factor and how many elements are affected', async () => {
  const text = await warningsOf('.MILLI.');
  expect(text).toContain('IfcProject #101 "Annex" was deleted');
  expect(text).toContain('in mm and are now read in m, so they have 1000 times their real size (elements affected: 1)');
});

it('says nothing if the remaining project has the same length unit', async () => {
  expect(await warningsOf('$')).toBe('');
});
