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
import { loadIfcModel, loadIfcModelFromBytes } from '../loader.js';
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

it('model_convert reports what the target schema could not take, after the lost units of the edits (#15092)', async () => {
  // IFC4 requires IfcProjectedCRS.Name, IFC4X3 does not (#5202).
  const text = FILE.replace("'IFC4'", "'IFC4X3'").replace('ENDSEC;\nEND-ISO', "#50=IFCPROJECTEDCRS($,'A description',$,$,$,$,$);\nENDSEC;\nEND-ISO");
  const model = await loadIfcModelFromBytes(new TextEncoder().encode(text), 'x.ifc', 'x');
  ctx.registry.add(model);
  try {
    const input = { model_id: 'x', schema: 'IFC4' };
    const required = expect.stringContaining('1 slot(s) keep $ where IFC4 requires a value');
    expect((await call('model_convert', input)).warnings).toEqual([required]);

    model.backend.mutate.setProperty({ modelId: 'x', expressId: 20 }, 'Pset_New', 'B', 'text');
    model.backend.getMutationView()!.setProperty(20, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    expect((await call('model_convert', input)).warnings).toEqual([WARNING, required]);
  } finally {
    ctx.registry.remove('x');
  }
});

const TWO_PROJECTS = FILE.replace('ENDSEC;\nEND-ISO', `#30=IFCPROJECT('0YvCT2_$X3_xJG3rzD8L_9',$,'Annex',$,$,$,$,$,#31);
#31=IFCUNITASSIGNMENT((#32));
#32=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#33=IFCSITE('0SiteGlobalId000000033',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#34=IFCRELAGGREGATES('0RelGlobalId0000000034',$,$,$,#30,(#33));
ENDSEC;
END-ISO`);
const LEFT_BEHIND = 'IfcProject #30 "Annex" was deleted, but its elements stay in the file. Their numbers are in mm and are now read in m, '
  + 'so they have 1000 times their real size (elements affected: 1).';

it.each(['export_ifc', 'model_save'])('%s says what a deleted project leaves in another length unit (#16082)', async (name) => {
  const model = await loadIfcModelFromBytes(new TextEncoder().encode(TWO_PROJECTS), 'two.ifc', 'two');
  ctx.registry.add(model);
  try {
    model.bim.store.removeEntity({ modelId: 'two', expressId: 30 });
    const result = await call(name, { model_id: 'two' });
    expect(result.warnings).toContain(LEFT_BEHIND);
    expect(result.text).toContain(LEFT_BEHIND);
  } finally {
    ctx.registry.remove('two');
  }
});
