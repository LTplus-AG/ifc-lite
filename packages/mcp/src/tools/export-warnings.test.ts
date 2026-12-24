/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Every tool that writes an IFC file from pending edits says which values lost their unit (#14672). */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import type { ToolContext } from '../context.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModel } from '../loader.js';
import { exportTools } from './export.js';
import { mutationTools } from './mutate.js';
import { transformTools } from './transform.js';

const FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvCT2_$X3_xJG3rzD8L_8',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#20=IFCWALL('0WallGlobalId000000020',$,'Wall A',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;
const WARNING = 'The unit "furlong" could not be written for Pset_New.A of IfcWall "Wall A" (#20). '
  + "The value was saved without a unit and will be read in the project's unit.";

let tmp: string;
let ctx: ToolContext;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'ifc-lite-export-warnings-'));
  const path = join(tmp, 'm.ifc');
  await writeFile(path, FILE);
  ctx = {
    registry: new InMemoryModelRegistry(), scope: fullScope(), progress: NOOP_PROGRESS, log: SILENT_LOGGER,
    signal: new AbortController().signal, config: { ...DEFAULT_CONFIG, allowedPaths: [tmp] },
  };
  ctx.registry.add(await loadIfcModel(path, { modelId: 'm' }));
});
afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });

async function call(name: string, input: Record<string, unknown>) {
  const tool = [...exportTools, ...mutationTools, ...transformTools].find(candidate => candidate.name === name)!;
  const result = await tool.handler({ file_path: join(tmp, `${name}.ifc`), ...input }, ctx);
  const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('');
  expect(result.isError, text).toBeUndefined();
  return { text, warnings: result.structuredContent?.warnings, saved: await readFile(join(tmp, `${name}.ifc`), 'utf8') };
}

const TOOLS: [string, Record<string, unknown>][] = [
  ['export_ifc', {}],
  ['export_ifc', { global_ids: ['0WallGlobalId000000020'] }],
  ['model_save', {}],
  ['model_convert', { schema: 'IFC4X3' }],
  ['model_extract', { global_ids: ['0WallGlobalId000000020'] }],
];

describe('a value saved without its unit', () => {
  it('is not mentioned while there is none', async () => {
    const result = await call('export_ifc', {});
    expect(result.warnings).toBeUndefined();
    expect(result.text).not.toContain('Warning');
  });

  it.each(TOOLS)('is reported by %s %j', async (name, input) => {
    const { backend } = ctx.registry.get('m')!;
    backend.mutate.setProperty({ modelId: 'm', expressId: 20 }, 'Pset_New', 'B', 'text');
    backend.getMutationView()!.setProperty(20, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    const result = await call(name, input);
    expect(result.saved).toContain("IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(2.),$)");
    expect(result.warnings).toEqual([WARNING]);
    expect(result.text).toContain(WARNING);
  });
});
