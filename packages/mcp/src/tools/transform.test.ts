/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Model transform tools (merge, convert, extract, anonymize, simplify, LOD).
 * Each result is checked by reading the written file back, not by trusting the
 * tool's own counts. Simplify and LOD run the real wasm mesher on the
 * committed `hello-wall.ifc` sample.
 */

import { readFileSync, statSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { link, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { splitStepTopLevel } from '@ifc-lite/encoding';
import { PropertyValueType } from '@ifc-lite/data';
import { parseStep } from '@ifc-lite/export';
import type { ToolContext } from '../context.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModel } from '../loader.js';
import { withSourceWriteLock } from '../source-write-lock.js';
import { buildDefaultToolRegistry } from './index.js';
import { toToolDefinition } from '../tool-catalog.js';
import { validateInput } from '../validate.js';
import { toolError } from '../errors.js';
import type { CallToolResult } from '../protocol/index.js';

vi.mock('node:fs/promises', { spy: true });


const HELLO_WALL = fileURLToPath(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));

const model = (tag: string, storey: string, extra = ''): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('Acme-Tower-${tag}.ifc','2026',('Jane Architect'),('Acme Corp'),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0000000000000000000PR${tag}',$,'Acme Tower ${tag}',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#41= IFCBUILDINGSTOREY('0000000000000000000ST${tag}',$,'${storey}',$,$,#40,$,$,.ELEMENT.,0.);
#42= IFCRELAGGREGATES('0000000000000000000AG${tag}',$,$,$,#1,(#41));
#50= IFCLOCALPLACEMENT(#40,#21);
#72= IFCWALL('000000000000000000WA1${tag}',$,'Wall A ${tag}',$,$,#50,$,'tagA',$);
#73= IFCWALL('000000000000000000WA2${tag}',$,'Wall B ${tag}',$,$,#50,$,'tagB',$);
#74= IFCSLAB('000000000000000000SL1${tag}',$,'Slab ${tag}',$,$,#50,$,$,$);
#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000RC${tag}',$,$,$,(#72,#73,#74),#41);
${extra}ENDSEC;
END-ISO-10303-21;
`;

const registry = buildDefaultToolRegistry();
const tool = (name: string) => {
  const t = registry.get(name);
  if (!t) throw new Error(`${name} not registered`);
  return t;
};
const call = async (name: string, input: Record<string, unknown>) =>
  (await tool(name).handler(input, ctx)) as CallToolResult & { structuredContent: Record<string, unknown> };

let tmp: string;
let ctx: ToolContext;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-transform-')));
  await writeFile(join(tmp, 'a.ifc'), model('A', 'Level 1'), 'utf-8');
  await writeFile(join(tmp, 'b.ifc'), model('B', 'Level 1'), 'utf-8');
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(async () => {
  ctx = {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [tmp, HELLO_WALL] },
  };
  ctx.registry.add(await loadIfcModel(join(tmp, 'a.ifc'), { modelId: 'a' }));
});

const TRANSFORMS = ['model_merge', 'model_convert', 'model_extract', 'model_anonymize', 'model_simplify', 'model_lod'];

/** A success result validates against the tool's outputSchema and names the file it wrote. */
function expectMatchesOutputSchema(name: string, structured: Record<string, unknown>): void {
  expect(validateInput(tool(name).outputSchema!, structured)).toMatchObject({ valid: true, errors: [] });
  expect(structured).toHaveProperty('filePath');
  expect(structured).toHaveProperty('bytes');
}

describe('transform tool metadata', () => {
  it.each(TRANSFORMS)('%s has a title, write annotations, an outputSchema and export scope', (name) => {
    const t = tool(name);
    expect(t.title).toBeTruthy();
    expect(t.scope).toBe('export');
    // destructive: each one replaces an existing file at file_path.
    expect(t.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(t.outputSchema).toMatchObject({ type: 'object', additionalProperties: false });
    // tools/list carries it to the client.
    expect(toToolDefinition(t).outputSchema).toBe(t.outputSchema);
    // An error result's structuredContent must validate too, for clients that check it.
    for (const incomplete of [{}, { filePath: '/out.ifc' }, { bytes: 12 }, { code: 'INVALID_INPUT' }]) {
      expect(validateInput(t.outputSchema!, incomplete).valid).toBe(false);
    }
    for (const hint of [undefined, 'Select a valid model.']) {
      const err = toolError({ code: 'INVALID_INPUT', message: 'Invalid model.', hint });
      const wire = JSON.parse(JSON.stringify(err)) as CallToolResult;
      expect(validateInput(t.outputSchema!, wire.structuredContent)).toMatchObject({ valid: true, errors: [] });
    }
    expect(t.inputSchema.required).toContain('file_path');
    for (const [key, prop] of Object.entries(t.inputSchema.properties ?? {})) {
      expect((prop as { description?: string }).description, `${name}.${key}`).toBeTruthy();
    }
  });
});

describe('IFC5 sources', () => {
  it.each(TRANSFORMS)('%s refuses an IFC5 (IFCX) model by name instead of reading it as STEP', async (name) => {
    const m = ctx.registry.get('a')!;
    (m.store as { schemaVersion: string }).schemaVersion = 'IFC5';
    const input: Record<string, unknown> = { file_path: join(tmp, 'ifc5-out.ifc'), schema: 'IFC4', level: 0, types: ['IfcWall'] };
    if (name === 'model_merge') input.model_ids = ['a', 'a2'];
    if (name === 'model_merge') ctx.registry.add(await loadIfcModel(join(tmp, 'b.ifc'), { modelId: 'a2' }));
    await expect(call(name, input)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION', message: expect.stringContaining('IFC5') });
  });
});

describe('model_merge', () => {
  it('writes one file holding both models, storeys unified by name', async () => {
    ctx.registry.add(await loadIfcModel(join(tmp, 'b.ifc'), { modelId: 'b' }));
    const out = join(tmp, 'merged.ifc');
    const res = await call('model_merge', { file_path: out });
    expectMatchesOutputSchema('model_merge', res.structuredContent);
    expect(res.structuredContent.modelCount).toBe(2);

    const merged = await loadIfcModel(out, { modelId: 'm' });
    const walls = merged.bim.query().byType('IfcWall').toArray().map((e) => e.name).sort();
    expect(walls).toEqual(['Wall A A', 'Wall A B', 'Wall B A', 'Wall B B']);
    expect(merged.bim.storeys().map((s) => s.name)).toEqual(['Level 1']);
  });

  it('defaults to the models the token may access, and refuses a model listed twice', async () => {
    ctx.registry.add(await loadIfcModel(join(tmp, 'b.ifc'), { modelId: 'b' }));
    await writeFile(join(tmp, 'h.ifc'), model('H', 'Level 1'), 'utf-8');
    ctx.registry.add(await loadIfcModel(join(tmp, 'h.ifc'), { modelId: 'hidden' }));
    ctx.scope = { ...fullScope(), modelIds: ['a', 'b'] };
    const res = await call('model_merge', { file_path: join(tmp, 'scoped.ifc') });
    expect(res.structuredContent.modelCount).toBe(2);
    const scoped = await readFile(join(tmp, 'scoped.ifc'), 'utf-8');
    expect(scoped).toContain("'Wall A B'");
    expect(scoped).not.toContain("'Wall A H'");
    await expect(call('model_merge', { model_ids: ['a', 'a'], file_path: join(tmp, 'dup.ifc') })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('keeps the first model\'s schema by default and reports converting the other model', async () => {
    const x3 = join(tmp, 'b-2x3.ifc');
    ctx.registry.add(await loadIfcModel(join(tmp, 'b.ifc'), { modelId: 'b' }));
    await call('model_convert', { model_id: 'b', schema: 'IFC2X3', file_path: x3 });
    ctx.registry.remove('a');
    ctx.registry.remove('b');
    ctx.registry.add(await loadIfcModel(x3, { modelId: 'old' }));
    ctx.registry.add(await loadIfcModel(join(tmp, 'a.ifc'), { modelId: 'a' }));
    const out = join(tmp, 'merged-2x3.ifc');
    await call('model_merge', { model_ids: ['old', 'a'], file_path: out });
    expect(await readFile(out, 'utf-8')).toContain("FILE_SCHEMA(('IFC2X3'))");
  });

  it('refuses an IFC4 face set in its IFC2X3 pre-check, as the merge does not convert it (#12692)', async () => {
    const faceSet = `#90= IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));
#91= IFCTRIANGULATEDFACESET(#90,$,.F.,((1,2,3)),$);
#92= IFCSHAPEREPRESENTATION(#20,'Body','Tessellation',(#91));
`;
    await writeFile(join(tmp, 'f.ifc'), model('F', 'Level 1', faceSet), 'utf-8');
    ctx.registry.add(await loadIfcModel(join(tmp, 'f.ifc'), { modelId: 'f' }));
    const out = join(tmp, 'merged-face-set.ifc');
    await expect(call('model_merge', { model_ids: ['a', 'f'], schema: 'IFC2X3', file_path: out })).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      message: expect.stringContaining("Cannot merge 'f' into IFC2X3"),
      details: { modelId: 'f', lossReport: expect.arrayContaining([expect.objectContaining({ type: 'IFCTRIANGULATEDFACESET', kind: 'blocked' })]) },
    });
    await expect(stat(out)).rejects.toMatchObject({ code: 'ENOENT' });
    // A whole model_convert does convert it, so its pre-check lets it through.
    const converted = join(tmp, 'face-set-2x3.ifc');
    await call('model_convert', { model_id: 'f', schema: 'IFC2X3', file_path: converted });
    expect(await readFile(converted, 'utf-8')).toMatch(/#91=\s*IFCFACEBASEDSURFACEMODEL\(/);
  });

  it('leaves an IFC5 model out of the default list', async () => {
    ctx.registry.add(await loadIfcModel(join(tmp, 'b.ifc'), { modelId: 'b' }));
    ctx.registry.add(await loadIfcModel(join(tmp, 'b.ifc'), { modelId: 'x' }));
    (ctx.registry.get('x')!.store as { schemaVersion: string }).schemaVersion = 'IFC5';
    const res = await call('model_merge', { file_path: join(tmp, 'no-ifc5.ifc') });
    expect(res.structuredContent.modelCount).toBe(2);
  });

  it('refuses fewer than two models', async () => {
    await expect(call('model_merge', { file_path: join(tmp, 'one.ifc') })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('refuses a model with unsaved edits instead of merging the stale source', async () => {
    ctx.registry.add(await loadIfcModel(join(tmp, 'b.ifc'), { modelId: 'b' }));
    await call('entity_set_attribute', { model_id: 'b', express_id: 72, attribute: 'Name', value: 'Edited' });
    await expect(call('model_merge', { file_path: join(tmp, 'edited.ifc') })).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
  });

  it('rechecks edits queued during the destination stat before writing (#11583)', async () => {
    ctx.registry.add(await loadIfcModel(join(tmp, 'b.ifc'), { modelId: 'b' }));
    const out = join(tmp, 'interleaved-merge.ifc');
    await writeFile(out, 'existing destination');
    const { stat: originalStat } = await vi.importActual<typeof fs>('node:fs/promises');
    let destinationStats = 0;
    const statSpy = vi.spyOn(fs, 'stat').mockImplementation(async (...args) => {
      const info = await originalStat(...args);
      // The first stat checks safe-path provenance. The second reserves the output.
      if (args[0] === out && ++destinationStats === 2) {
        await call('entity_set_attribute', { model_id: 'b', express_id: 72, attribute: 'Name', value: 'Interleaved edit' });
      }
      return info;
    });
    try {
      await expect(call('model_merge', { file_path: out })).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
      expect(destinationStats).toBe(3);
      expect(await readFile(out, 'utf-8')).toBe('existing destination');
    } finally {
      statSpy.mockRestore();
    }
  });
});

describe('model_convert', () => {
  it('downgrades to IFC2X3 with pending edits included and returns the loss report', async () => {
    await call('entity_set_attribute', { express_id: 72, attribute: 'Name', value: 'Renamed wall' });
    const out = join(tmp, 'converted.ifc');
    const res = await call('model_convert', { schema: 'IFC2X3', file_path: out });
    expectMatchesOutputSchema('model_convert', res.structuredContent);
    expect(res.structuredContent).toMatchObject({ sourceSchema: 'IFC4', targetSchema: 'IFC2X3' });

    const text = await readFile(out, 'utf-8');
    expect(text).toContain("FILE_SCHEMA(('IFC2X3'))");
    expect(text).toContain("'Renamed wall'");
    const reloaded = await loadIfcModel(out, { modelId: 'c' });
    expect(reloaded.store.schemaVersion).toBe('IFC2X3');
  });

  it('returns the warnings of the export: the dates of IFC2X3 tasks are missing in IFC4, without printing to console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const source = join(tmp, 'schedule.ifc');
      const text = model('S', 'Level 1', "#90= IFCSCHEDULETIMECONTROL('0000000000000000000TC1',$,$,$,$,$,$,$,$,$,$,$,$,345600.,$,$,$,$,.F.,$,$,$,$);\n").replace("(('IFC4'))", "(('IFC2X3'))");
      await writeFile(source, text, 'utf-8');
      ctx.registry.add(await loadIfcModel(source, { modelId: 's' }));
      const res = await call('model_convert', { model_id: 's', schema: 'IFC4', file_path: join(tmp, 'schedule-4.ifc') });
      const lost = '1 IfcScheduleTimeControl record(s) were not converted: the durations and criticality of their tasks are missing from the exported file.';
      expectMatchesOutputSchema('model_convert', res.structuredContent);
      expect(res.structuredContent.warnings).toContain(lost);
      expect(res.content[0]).toMatchObject({ text: expect.stringContaining(lost) });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('says how many indexed poly curves became polylines, though nothing was lost (#12611)', async () => {
    const source = join(tmp, 'curve.ifc');
    await writeFile(source, model('C', 'Level 1', '#90= IFCCARTESIANPOINTLIST2D(((0.,0.),(1.,0.)));\n#91= IFCINDEXEDPOLYCURVE(#90,$,$);\n'), 'utf-8');
    ctx.registry.add(await loadIfcModel(source, { modelId: 'c' }));
    const res = await call('model_convert', { model_id: 'c', schema: 'IFC2X3', file_path: join(tmp, 'curve-x3.ifc') });
    expect(res.content[0]).toMatchObject({ text: expect.stringContaining('1 × IFCINDEXEDPOLYCURVE (#91) will be written as IFCPOLYLINE, nothing lost.') });
    expectMatchesOutputSchema('model_convert', res.structuredContent);
    expect(res.structuredContent.lossReport).toEqual([]);
    expect(res.structuredContent.converted).toEqual([{ type: 'IFCINDEXEDPOLYCURVE', targetType: 'IFCPOLYLINE', kind: 'renamed', count: 1, droppedAttributes: [] }]);
    const written = await readFile(join(tmp, 'curve-x3.ifc'), 'utf-8'); // the report describes this payload
    expect(written).toMatch(/^#91=\s*IFCPOLYLINE\(\(#\d+,#\d+\)\);$/m);
    expect(written).not.toMatch(/IFCINDEXEDPOLYCURVE|IFCCARTESIANPOINTLIST2D/);
  });

  it('reports lossless tessellated face sets in converted without setting lossReport', async () => {
    const source = join(tmp, 'face-set.ifc');
    await writeFile(
      source,
      model(
        'E',
        'Level 1',
        "#90= IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.)));\n#91= IFCTRIANGULATEDFACESET(#90,$,.F.,((1,2,3)),$);\n#92= IFCSHAPEREPRESENTATION(#20,'Body','Tessellation',(#91));\n",
      ),
      'utf-8',
    );
    ctx.registry.add(await loadIfcModel(source, { modelId: 'e' }));
    const res = await call('model_convert', { model_id: 'e', schema: 'IFC2X3', file_path: join(tmp, 'face-set-x3.ifc') });
    expect(res.content[0]).toMatchObject({
      text: expect.stringContaining('1 × IFCTRIANGULATEDFACESET (#91) will be written as IFCFACEBASEDSURFACEMODEL, nothing lost.'),
    });
    expectMatchesOutputSchema('model_convert', res.structuredContent);
    expect(res.structuredContent.lossReport).toEqual([]);
    expect(res.structuredContent.converted).toEqual([
      { type: 'IFCTRIANGULATEDFACESET', targetType: 'IFCFACEBASEDSURFACEMODEL', kind: 'renamed', count: 1, droppedAttributes: [] },
    ]);
    const written = await readFile(join(tmp, 'face-set-x3.ifc'), 'utf-8');
    expect(written).toMatch(/^#91=\s*IFCFACEBASEDSURFACEMODEL\(/m);
    expect(written).toMatch(/^#92=\s*IFCSHAPEREPRESENTATION\(#20,'Body','SurfaceModel',\(#91\)\);$/m);
    expect(written).not.toMatch(/IFCTRIANGULATEDFACESET|IFCCARTESIANPOINTLIST3D/);
  });
});

it('protects an output registered by model_load during transform preparation (#11583)', async () => {
  const out = join(tmp, 'concurrently-loaded.ifc');
  const original = model('D', 'Destination');
  await writeFile(out, original);
  const { stat: originalStat } = await vi.importActual<typeof fs>('node:fs/promises');
  let destinationStats = 0;
  const statSpy = vi.spyOn(fs, 'stat').mockImplementation(async (...args) => {
    const info = await originalStat(...args);
    if (args[0] === out && ++destinationStats === 2) {
      await call('model_load', { file_path: out, model_id: 'destination' });
    }
    return info;
  });
  try {
    await expect(call('model_convert', { model_id: 'a', schema: 'IFC2X3', file_path: out }))
      .rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(ctx.registry.get('destination')?.store.schemaVersion).toBe('IFC4');
    expect(await readFile(out, 'utf-8')).toBe(original);
  } finally {
    statSpy.mockRestore();
  }
});

it('returns CANCELLED for a queued model load and lets the next load proceed (#11583)', async () => {
  const registry = ctx.registry;
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const predecessor = withSourceWriteLock(registry, () => hold);
  const abort = new AbortController();
  let enteredQueue!: () => void;
  const queued = new Promise<void>((resolve) => { enteredQueue = resolve; });
  const result = tool('model_load').handler({ file_path: join(tmp, 'b.ifc'), model_id: 'cancelled' }, {
    ...ctx,
    signal: abort.signal,
    // Read-path validation uses configured roots. The registry lookup here
    // occurs immediately before joining the source-write queue.
    get registry() {
      enteredQueue();
      return registry;
    },
  });
  try {
    await queued;
    abort.abort();
  } finally {
    release();
    await predecessor;
  }
  await expect(result).rejects.toMatchObject({ code: 'CANCELLED' });
  expect(registry.get('cancelled')).toBeNull();

  const malformed = join(tmp, 'malformed.ifc');
  await writeFile(malformed, 'not an IFC file');
  await expect(call('model_load', { file_path: malformed, model_id: 'malformed' }))
    .rejects.toMatchObject({ code: 'PARSE_FAILED' });
  expect(registry.get('malformed')).toBeNull();
  await call('model_load', { file_path: join(tmp, 'b.ifc'), model_id: 'next' });
  expect(registry.get('next')?.store.schemaVersion).toBe('IFC4');
});

describe('model_extract', () => {
  it('keeps the selected product and its context, not its siblings', async () => {
    const out = join(tmp, 'extract.ifc');
    const res = await call('model_extract', { global_ids: ['000000000000000000WA1A'], file_path: out });
    expectMatchesOutputSchema('model_extract', res.structuredContent);
    expect(res.structuredContent.seedCount).toBe(1);

    const sub = await loadIfcModel(out, { modelId: 's' });
    expect(sub.bim.query().byType('IfcWall').toArray().map((e) => e.name)).toEqual(['Wall A A']);
    expect(sub.bim.query().byType('IfcSlab').toArray()).toHaveLength(0);
    expect(sub.bim.storeys().map((s) => s.name)).toEqual(['Level 1']);
  });

  /** Loads, as the only model, an IFC2X3 file with a relation whose OwnerHistory it does not define. */
  async function loadDamagedModel() {
    const damaged = model('O', 'Level 1', "#90= IFCELEMENTASSEMBLY('000000000000000000AS1O',$,'Assembly',$,$,#50,$,$,$,$);\n#91= IFCRELAGGREGATES('000000000000000000RL1O',#888,$,$,#90,(#73));\n")
      .replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC2X3'))");
    expect(damaged).toContain("'IFC2X3'");
    await writeFile(join(tmp, 'damaged.ifc'), damaged, 'utf-8');
    const loaded = await loadIfcModel(join(tmp, 'damaged.ifc'), { modelId: 'o' });
    ctx.registry.remove('a');
    ctx.registry.add(loaded);
    return loaded;
  }

  it('passes on what the extract says about a damaged IFC2X3 file (#15018)', async () => {
    await loadDamagedModel();
    const res = await call('model_extract', { express_ids: [90], file_path: join(tmp, 'extract-damaged.ifc') });
    expectMatchesOutputSchema('model_extract', res.structuredContent);
    expect(res.structuredContent.warnings).toEqual([expect.stringMatching(/not valid IFC2X3/)]);
  });

  it('reports a lost unit and a damaged relation of the same extract, each once (#14672, #15018)', async () => {
    const { backend } = await loadDamagedModel();
    backend.mutate.setProperty({ modelId: 'o', expressId: 90 }, 'Pset_New', 'B', 'text');
    backend.getMutationView()!.setProperty(90, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    const res = await call('model_extract', { global_ids: ['000000000000000000AS1O'], file_path: join(tmp, 'extract-both.ifc') });
    expectMatchesOutputSchema('model_extract', res.structuredContent);
    const warnings = res.structuredContent.warnings as string[];
    expect(warnings).toEqual([expect.stringMatching(/"furlong" could not be written/), expect.stringMatching(/not valid IFC2X3/)]);
    const text = res.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    for (const warning of warnings) expect(text.split(warning)).toHaveLength(2);
  });

  it('unions selectors: a type plus an express id', async () => {
    const out = join(tmp, 'extract-union.ifc');
    const res = await call('model_extract', { types: ['IfcSlab'], express_ids: [73], file_path: out });
    expect(res.structuredContent.seedCount).toBe(2);
    const text = await readFile(out, 'latin1');
    expect(text).toContain("'Slab A'");
    expect(text).toContain("'Wall B A'");
    expect(text).not.toContain("'Wall A A'");
  });

  it('reads an unprefixed type as Ifc-prefixed, like model_anonymize and the CLI', async () => {
    const res = await call('model_extract', { types: ['Slab'], file_path: join(tmp, 'extract-slab.ifc') });
    expect(res.structuredContent.seedCount).toBe(1);
  });

  it('expands subtypes for the model\'s own schema, not the union of all schemas', async () => {
    // IfcReinforcingBar is an IfcBuildingElement subtype in IFC2X3 only; this model is IFC4.
    await writeFile(join(tmp, 'rebar.ifc'), model('Q', 'Level 1', "#90= IFCREINFORCINGBAR('000000000000000000RB1Q',$,'Bar',$,$,#50,$,$,$,$,$,$,$,$,$);\n"), 'utf-8');
    ctx.registry.remove('a');
    ctx.registry.add(await loadIfcModel(join(tmp, 'rebar.ifc'), { modelId: 'q' }));
    await call('model_extract', { types: ['IfcBuildingElement'], file_path: join(tmp, 'be.ifc') });
    const text = await readFile(join(tmp, 'be.ifc'), 'utf-8');
    expect(text).toContain("'Wall A Q'");
    expect(text).not.toContain("'Bar'");
  });

  it('refuses a type that matches nothing even when another selector matches', async () => {
    await expect(call('model_extract', { global_ids: ['000000000000000000WA1A'], types: ['IfcWal'], file_path: join(tmp, 'x.ifc') }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('IfcWal') });
  });

  it('refuses a storey with nothing placed under it, and a digit-only global_ids entry', async () => {
    await writeFile(join(tmp, 'empty-storey.ifc'), model('E', 'Level 1').replace('#80= IFCRELCONTAINEDINSPATIALSTRUCTURE', "#45= IFCLOCALPLACEMENT($,#21);\n#46= IFCBUILDINGSTOREY('0000000000000000000S2E',$,'Empty',$,$,#45,$,$,.ELEMENT.,9.);\n#80= IFCRELCONTAINEDINSPATIALSTRUCTURE"), 'utf-8');
    ctx.registry.remove('a');
    ctx.registry.add(await loadIfcModel(join(tmp, 'empty-storey.ifc'), { modelId: 'e' }));
    await expect(call('model_extract', { storeys: ['Empty'], file_path: join(tmp, 'x.ifc') }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('Empty') });
    await expect(call('model_extract', { global_ids: ['72'], file_path: join(tmp, 'x.ifc') }))
      .rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
  });

  it('refuses express_ids while edits are pending, since they name source-file records', async () => {
    await call('entity_set_attribute', { express_id: 72, attribute: 'Name', value: 'Edited' });
    await expect(call('model_extract', { express_ids: [72], file_path: join(tmp, 'x.ifc') }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('GlobalId') });
    await expect(call('model_extract', { storeys: ['#41'], file_path: join(tmp, 'x.ifc') }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(call('model_simplify', { express_ids: [72], file_path: join(tmp, 'x.ifc') }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('express_ids') });
  });

  it('refuses to write once the live scope no longer allows the model', async () => {
    const out = join(tmp, 'withdrawn.ifc');
    ctx.currentScope = () => ({ ...fullScope(), modelIds: ['someone-else'] });
    await expect(call('model_extract', { types: ['IfcWall'], file_path: out })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(readFile(out)).rejects.toThrow();
  });

  it('treats blank selectors as no selection', async () => {
    await expect(call('model_extract', { global_ids: [''], storeys: [' '], file_path: join(tmp, 'x.ifc') }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('Select something') });
  });

  it('accepts an all-digit storey GlobalId with pending edits, and rejects source IDs (#11583)', async () => {
    const guid = '0000000000000000000041';
    const src = join(tmp, 'numeric-storey-guid.ifc');
    const out = join(tmp, 'numeric-storey-output.ifc');
    await writeFile(src, model('N', 'Level').replace('0000000000000000000STN', guid));
    await call('model_load', { file_path: src, model_id: 'numeric' });
    await call('entity_set_attribute', { model_id: 'numeric', express_id: 72, attribute: 'Name', value: 'Edited numeric GUID wall' });
    await expect(call('model_extract', { model_id: 'numeric', storeys: ['#41'], file_path: out }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await call('model_extract', { model_id: 'numeric', storeys: [guid], file_path: out });
    expect(await readFile(out, 'utf-8')).toContain("'Edited numeric GUID wall'");
  });

  it('fails loudly on a GlobalId the model does not have, and on a type that matches nothing', async () => {
    await expect(call('model_extract', { global_ids: ['NOPE00000000000000000X'], file_path: join(tmp, 'x.ifc') }))
      .rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
    await expect(call('model_extract', { types: ['IfcDoor'], file_path: join(tmp, 'x.ifc') }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('splits a two-storey model preserving materials, property sets, and openings while isolating unselected sibling data', async () => {
    const twoStorey = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
      "FILE_NAME('two-storey-mcp.ifc','2026-12-21T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,(#4),#5);",
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#5=IFCUNITASSIGNMENT((#2));',
      '#3=IFCCARTESIANPOINT((0.,0.,0.));',
      '#6=IFCAXIS2PLACEMENT3D(#3,$,$);',
      "#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);",
      '#10=IFCLOCALPLACEMENT($,#6);',
      "#11=IFCSITE('0000000000000000000011',$,'Site',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);",
      "#12=IFCBUILDING('0000000000000000000012',$,'Bldg',$,$,#10,$,$,.ELEMENT.,$,$,$);",
      "#13=IFCBUILDINGSTOREY('0000000000000000000013',$,'Ground Floor',$,$,#10,$,$,.ELEMENT.,0.);",
      "#14=IFCBUILDINGSTOREY('0000000000000000000014',$,'Level 1',$,$,#10,$,$,.ELEMENT.,3.5);",
      "#20=IFCRELAGGREGATES('0000000000000000000020',$,$,$,#1,(#11));",
      "#21=IFCRELAGGREGATES('0000000000000000000021',$,$,$,#11,(#12));",
      "#22=IFCRELAGGREGATES('0000000000000000000022',$,$,$,#12,(#13,#14));",
      "#70=IFCMATERIAL('SharedConcrete',$,'Concrete');",
      "#71=IFCMATERIAL('TypeBrick',$,'Masonry');",
      '#72=IFCMATERIALLAYER(#71,0.2,$,$,$,$,$);',
      "#73=IFCMATERIALLAYERSET((#72),'WallLayers',$);",
      "#74=IFCWALLTYPE('0000000000000000000074',$,'WallTypeA',$,$,(#76),$,$,$,.SOLIDWALL.);",
      "#76=IFCPROPERTYSET('0000000000000000000076',$,'Pset_WallTypeCommon',$,(#77));",
      "#77=IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('50dB'),$);",
      "#78=IFCRELASSOCIATESMATERIAL('0000000000000000000078',$,$,$,(#74),#73);",
      "#79=IFCRELDEFINESBYTYPE('0000000000000000000079',$,$,$,(#101,#111),#74);",
      "#101=IFCWALL('0000000000000000000101',$,'Wall_G1',$,$,#10,$,$,.SOLIDWALL.);",
      "#102=IFCOPENINGELEMENT('0000000000000000000102',$,'Op_G1',$,$,#10,$,$,.OPENING.);",
      "#103=IFCDOOR('0000000000000000000103',$,'Door_G1',$,$,#10,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);",
      "#104=IFCWALL('0000000000000000000104',$,'Wall_G2',$,$,#10,$,$,.SOLIDWALL.);",
      "#105=IFCRELVOIDSELEMENT('0000000000000000000105',$,$,$,#101,#102);",
      "#106=IFCRELFILLSELEMENT('0000000000000000000106',$,$,$,#102,#103);",
      "#107=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('2HR'),$);",
      "#108=IFCPROPERTYSET('0000000000000000000108',$,'Pset_WallCommon',$,(#107));",
      "#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101,#104),#108);",
      "#140=IFCPROPERTYSINGLEVALUE('UnitCost',$,IFCLABEL('ConfidentialG2'),$);",
      "#141=IFCPROPERTYSET('0000000000000000000141',$,'Pset_SiblingSecret',$,(#140));",
      "#142=IFCRELDEFINESBYPROPERTIES('0000000000000000000142',$,$,$,(#104),#141);",
      "#201=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000201',$,$,$,(#101,#103,#104),#13);",
      "#111=IFCWALL('0000000000000000000111',$,'Wall_L1',$,$,#10,$,$,.SOLIDWALL.);",
      "#112=IFCOPENINGELEMENT('0000000000000000000112',$,'Op_L1',$,$,#10,$,$,.OPENING.);",
      "#113=IFCWINDOW('0000000000000000000113',$,'Win_L1',$,$,#10,$,$,1.2,1.0,.WINDOW.,.SINGLE_PANEL.,$);",
      "#114=IFCSPACE('0000000000000000000114',$,'Room_101',$,$,#10,$,$,.ELEMENT.,.INTERNAL.,$);",
      "#115=IFCRELVOIDSELEMENT('0000000000000000000115',$,$,$,#111,#112);",
      "#116=IFCRELFILLSELEMENT('0000000000000000000116',$,$,$,#112,#113);",
      "#150=IFCPROPERTYSINGLEVALUE('TenantCode',$,IFCLABEL('ConfidentialL1'),$);",
      "#151=IFCPROPERTYSET('0000000000000000000151',$,'Pset_Level1Secret',$,(#150));",
      "#152=IFCRELDEFINESBYPROPERTIES('0000000000000000000152',$,$,$,(#111),#151);",
      "#202=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000202',$,$,$,(#111,#113),#14);",
      "#203=IFCRELAGGREGATES('0000000000000000000203',$,$,$,#14,(#114));",
      "#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101,#111),#70);",
      "#160=IFCPROPERTYSINGLEVALUE('ClientCode',$,IFCLABEL('AcmeInternal'),$);",
      "#161=IFCPROPERTYSET('0000000000000000000161',$,'Pset_BuildingMeta',$,(#160));",
      "#162=IFCRELDEFINESBYPROPERTIES('0000000000000000000162',$,$,$,(#12),#161);",
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n');

    const src = join(tmp, 'two-storey-split.ifc');
    await writeFile(src, twoStorey, 'latin1');
    const loaded = await loadIfcModel(src, { modelId: 'split' });
    ctx.registry.add(loaded);

    const gfOut = join(tmp, 'split-gf.ifc');
    const l1Out = join(tmp, 'split-l1.ifc');
    const oneWallOut = join(tmp, 'split-wall-g1.ifc');
    const winOnlyOut = join(tmp, 'split-windows.ifc');

    const gfRes = await call('model_extract', { model_id: 'split', storeys: ['Ground Floor'], file_path: gfOut });
    const l1Res = await call('model_extract', { model_id: 'split', storeys: ['Level 1'], file_path: l1Out });
    expectMatchesOutputSchema('model_extract', gfRes.structuredContent);
    expectMatchesOutputSchema('model_extract', l1Res.structuredContent);

    const assertNoDangling = (text: string) => {
      const parsed = parseStep(text);
      expect(parsed.instances.size).toBeGreaterThan(0);
      for (const inst of parsed.instances.values()) {
        const clean = inst.body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/'(?:[^']|'')*'/g, "''");
        for (const [, ref] of clean.matchAll(/#(\d+)/g)) {
          expect(parsed.instances.has(Number(ref)), `dangling #${ref} in #${inst.id}`).toBe(true);
        }
      }
    };

    const gfText = await readFile(gfOut, 'latin1');
    const l1Text = await readFile(l1Out, 'latin1');
    assertNoDangling(gfText);
    assertNoDangling(l1Text);
    expect(gfText).toContain("#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101),#70);");
    expect(gfText).toContain("#71=IFCMATERIAL('TypeBrick'");
    expect(gfText).not.toContain('ConfidentialL1');
    expect(l1Text).toContain("#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#111),#70);");
    expect(l1Text).toContain("#71=IFCMATERIAL('TypeBrick'");
    expect(l1Text).not.toContain('ConfidentialG2');
    expect(l1Text).not.toContain('Pset_WallCommon');

    const gfModel = await loadIfcModel(gfOut, { modelId: 'gf' });
    try {
      expect(gfModel.bim.storeys().map((s) => s.name)).toEqual(['Ground Floor']);
      expect(gfModel.bim.query().byType('IfcOpeningElement').toArray().map((e) => e.ref.expressId)).toEqual([102]);
      expect(gfModel.bim.query().byType('IfcDoor').toArray().map((e) => e.ref.expressId)).toEqual([103]);
      expect(gfModel.bim.materials({ modelId: 'gf', expressId: 101 })?.name).toBe('SharedConcrete');
      expect(gfModel.bim.property({ modelId: 'gf', expressId: 101 }, 'Pset_WallCommon', 'FireRating')).toBe('2HR');
    } finally {
      gfModel.backend.dispose();
    }

    const l1Model = await loadIfcModel(l1Out, { modelId: 'l1' });
    try {
      expect(l1Model.bim.storeys().map((s) => s.name)).toEqual(['Level 1']);
      expect(l1Model.bim.query().byType('IfcOpeningElement').toArray().map((e) => e.ref.expressId)).toEqual([112]);
      expect(l1Model.bim.query().byType('IfcWindow').toArray().map((e) => e.ref.expressId)).toEqual([113]);
      expect(l1Model.bim.query().byType('IfcSpace').toArray().map((e) => e.ref.expressId)).toEqual([114]);
      expect(l1Model.bim.materials({ modelId: 'l1', expressId: 111 })?.name).toBe('SharedConcrete');
      expect(l1Model.bim.property({ modelId: 'l1', expressId: 111 }, 'Pset_Level1Secret', 'TenantCode')).toBe('ConfidentialL1');
    } finally {
      l1Model.backend.dispose();
    }

    // Explicit single-product selection narrows shared relations and omits unselected sibling private property data.
    await call('model_extract', { model_id: 'split', global_ids: ['0000000000000000000101'], file_path: oneWallOut });
    const wallText = await readFile(oneWallOut, 'latin1');
    assertNoDangling(wallText);
    expect(wallText).toContain("#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101),#108);");
    expect(wallText).toContain('Pset_BuildingMeta');
    for (const excluded of ['#104=', '#140=', '#141=', 'ConfidentialG2', '#111=', 'ConfidentialL1']) {
      expect(wallText).not.toContain(excluded);
    }

    // Default type filtering keeps only the requested class without pulling wall attachments.
    await call('model_extract', { model_id: 'split', types: ['IfcWindow'], file_path: winOnlyOut });
    const winText = await readFile(winOnlyOut, 'latin1');
    assertNoDangling(winText);
    expect(winText).toContain('#113=IFCWINDOW');
    for (const excluded of ['#101=', '#104=', '#111=', 'Pset_WallCommon', 'ConfidentialG2', 'ConfidentialL1', 'SharedConcrete']) {
      expect(winText).not.toContain(excluded);
    }
  });

  it('documents attached metadata preservation and non-redaction in model_extract description', () => {
    const desc = tool('model_extract').description;
    expect(desc).toMatch(/materials, property\/quantity sets, types/i);
    expect(desc).toMatch(/not redaction.*model_anonymize/i);
  });
});

describe('model_anonymize', () => {
  it('removes the old GUID map before replacing an IFC when access is withdrawn mid-write (#11583)', async () => {
    const out = join(tmp, 'revoked-anonymize.ifc');
    const map = join(tmp, 'revoked-map.json');
    await writeFile(out, 'old IFC');
    await writeFile(map, 'old map');
    // Withdraw access once the primary is on disk. Observed through the file
    // itself, so it holds wherever the write happens (in-process or helper).
    ctx.currentScope = () => readFileSync(out, 'utf-8').includes('IFCWALL(') ? { ...fullScope(), scopes: [] } : fullScope();
    await expect(call('model_anonymize', { express_ids: [72], file_path: out, guid_map_path: map }))
      .rejects.toMatchObject({ code: 'PERMISSION_DENIED', message: expect.stringMatching(/writing .* failed/) });
    expect(await readFile(out, 'utf-8')).toContain('IFCWALL(');
    await expect(readFile(map)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('excludes spatial IfcRelAggregates ancestors while keeping containment (#11583)', async () => {
    const src = join(tmp, 'spatial-exclusion.ifc');
    const buildingGuid = '0000000000000000000BLD';
    const relationGuid = '0000000000000000000REL';
    const data = model('X', 'Level', [
      `#43= IFCBUILDING('${buildingGuid}',$,'Building',$,$,#40,$,$,.ELEMENT.,$,$,$);`,
      `#44= IFCRELAGGREGATES('${relationGuid}',$,$,$,#43,(#41));\n`,
    ].join('\n')).replace('#1,(#41)', '#1,(#43)');
    await writeFile(src, data);
    await call('model_load', { file_path: src, model_id: 'spatial' });
    for (const exclude of [false, true]) {
      const out = join(tmp, `spatial-${exclude}.ifc`);
      const map = join(tmp, `spatial-${exclude}.json`);
      await call('model_anonymize', {
        model_id: 'spatial', express_ids: [72], file_path: out, guid_map_path: map,
        exclude_relationships: exclude ? ['IfcRelAggregates'] : [],
      });
      const guids = JSON.parse(await readFile(map, 'utf-8')) as Record<string, string>;
      expect(guids).toHaveProperty('0000000000000000000STX');
      expect(guids).toHaveProperty('0000000000000000000RCX');
      expect(Object.hasOwn(guids, buildingGuid)).toBe(!exclude);
      expect(Object.hasOwn(guids, relationGuid)).toBe(!exclude);
    }
  });

  it('strips project-identifying names and writes a separate GUID map', async () => {
    const out = join(tmp, 'anon.ifc');
    const map = join(tmp, 'anon-guids.json');
    const res = await call('model_anonymize', { global_ids: ['000000000000000000WA1A'], file_path: out, guid_map_path: map });
    expectMatchesOutputSchema('model_anonymize', res.structuredContent);

    const text = await readFile(out, 'latin1');
    for (const secret of ['Acme', 'Jane Architect', 'Wall A A', '000000000000000000WA1A']) expect(text).not.toContain(secret);
    expect(text).toContain('IFCWALL(');
    const guidMap = JSON.parse(await readFile(map, 'utf-8')) as Record<string, string>;
    const anon = await loadIfcModel(out, { modelId: 'anon' });
    const [wall] = anon.bim.query().byType('IfcWall').toArray();
    expect(guidMap['000000000000000000WA1A']).toBe(wall.globalId);
    if (process.platform !== 'win32') expect((await stat(map)).mode & 0o777).toBe(0o600);
  });

  it('matches a storey by case-insensitive name fragment, as the CLI does', async () => {
    const res = await call('model_anonymize', { storey: 'level', file_path: join(tmp, 'anon-storey.ifc') });
    expect(res.structuredContent.seedCount).toBe(3);
  });

  it('refuses a GUID map path equal to the output path, so the map cannot replace the anonymized file', async () => {
    const out = join(tmp, 'same.ifc');
    await expect(call('model_anonymize', { global_ids: ['000000000000000000WA1A'], file_path: out, guid_map_path: out }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await writeFile(out, 'probe');
    const caseAlias = join(tmp, 'SAME.ifc');
    if (statSync(caseAlias, { throwIfNoEntry: false })?.ino === (await stat(out)).ino) {
      await expect(call('model_anonymize', { global_ids: ['000000000000000000WA1A'], file_path: out, guid_map_path: join(tmp, 'SAME.ifc') }))
        .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
  });

  it('refuses a blank storey and a name fragment that matches several storeys', async () => {
    await expect(call('model_anonymize', { storey: ' ', file_path: join(tmp, 'x.ifc') })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await writeFile(join(tmp, 'two.ifc'), model('C', 'Level 10').replace('ENDSEC;\nEND', "#43= IFCBUILDINGSTOREY('0000000000000000000S2C',$,'Level 11',$,$,#40,$,$,.ELEMENT.,3.);\nENDSEC;\nEND"), 'utf-8');
    ctx.registry.remove('a');
    ctx.registry.add(await loadIfcModel(join(tmp, 'two.ifc'), { modelId: 'two' }));
    await expect(call('model_anonymize', { storey: 'level 1', file_path: join(tmp, 'x.ifc') }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('Level 10, Level 11') });
  });

  it('reads an unprefixed type as Ifc-prefixed, like the CLI', async () => {
    const res = await call('model_anonymize', { types: [' Wall'], file_path: join(tmp, 'anon-type.ifc') });
    expect(res.structuredContent.seedCount).toBe(2);
  });

  it('reads a null guid_map_path as absent', async () => {
    const res = await call('model_anonymize', { global_ids: ['000000000000000000WA1A'], file_path: join(tmp, 'anon-null.ifc'), guid_map_path: null });
    expect(res.structuredContent.guidMapPath).toBeNull();
  });

  it('falls back to the storey LongName, as model_extract does', async () => {
    await writeFile(join(tmp, 'revit.ifc'), model('R', '02').replace("'02',$,$,#40,$,$,.ELEMENT.", "'02',$,$,#40,$,'Level 2',.ELEMENT."), 'utf-8');
    ctx.registry.remove('a');
    ctx.registry.add(await loadIfcModel(join(tmp, 'revit.ifc'), { modelId: 'r' }));
    const res = await call('model_anonymize', { storey: 'Level 2', file_path: join(tmp, 'anon-long.ifc') });
    expect(res.structuredContent.seedCount).toBe(3);
    await call('model_extract', { storeys: ['Level 2'], file_path: join(tmp, 'extract-long.ifc') });
    const text = await readFile(join(tmp, 'extract-long.ifc'), 'utf-8');
    for (const name of ['Wall A R', 'Wall B R', 'Slab R']) expect(text).toContain(`'${name}'`);
  });

  it.each(['Name', 'LongName'].flatMap((attribute) =>
    ['model_extract', 'model_anonymize'].map((toolName) => ({ attribute, toolName })),
  ))('keeps authored whitespace in storey $attribute for $toolName (#11583)', async ({ attribute, toolName }) => {
    const fixture = model('S', attribute === 'Name' ? 'L01' : '01').replace('(#41));', '(#41,#43));');
    const first = attribute === 'Name' ? fixture : fixture.replace("#40,$,$,.ELEMENT.,0.);", "#40,$,'L01',.ELEMENT.,0.);");
    const otherStorey = attribute === 'Name' ? "' L01 ',$,$,#40,$,$" : "'02',$,$,#40,$,' L01 '";
    const text = first.replace('ENDSEC;\nEND-ISO', [
      `#43= IFCBUILDINGSTOREY('0000000000000000000S2S',$,${otherStorey},.ELEMENT.,3.);`,
      "#75= IFCWALL('000000000000000000WA3S',$,'Other storey wall',$,$,#50,$,$,$);",
      "#81= IFCRELCONTAINEDINSPATIALSTRUCTURE('000000000000000000RC2S',$,$,$,(#75),#43);",
      'ENDSEC;', 'END-ISO',
    ].join('\n'));
    const path = join(tmp, `authored-${attribute}.ifc`);
    await writeFile(path, text);
    ctx.registry.remove('a');
    ctx.registry.add(await loadIfcModel(path, { modelId: 'authored' }));

    for (const [index, selector] of ['L01', ' L01 '].entries()) {
      const output = join(tmp, `${toolName}-${attribute}-${index}.ifc`);
      const guidMap = join(tmp, `guids-${attribute}-${index}.json`);
      const expected = index === 0 ? '000000000000000000WA1S' : '000000000000000000WA3S';
      const excluded = index === 0 ? '000000000000000000WA3S' : '000000000000000000WA1S';
      if (toolName === 'model_extract') {
        await call(toolName, { storeys: [null, selector], file_path: output });
        const extracted = await readFile(output, 'utf-8');
        expect(extracted).toContain(expected);
        expect(extracted).not.toContain(excluded);
      } else {
        await call(toolName, { storey: selector, file_path: output, guid_map_path: guidMap });
        const map = JSON.parse(await readFile(guidMap, 'utf-8')) as Record<string, string>;
        expect(Object.keys(map)).toContain(expected);
        expect(Object.keys(map)).not.toContain(excluded);
      }
    }
    if (toolName === 'model_anonymize' && attribute === 'Name') {
      await expect(call(toolName, { storey: 'l01', file_path: join(tmp, 'ambiguous.ifc') }))
        .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
  });

  it('accepts a storey express id written as #id', async () => {
    const res = await call('model_anonymize', { storey: '#41', file_path: join(tmp, 'anon-hash.ifc') });
    expect(res.structuredContent.seedCount).toBe(3);
  });

  it('matches a storey whose Name starts with # only by exact name, never by fragment, and keeps #digits as an id (#16138)', async () => {
    const nordPath = join(tmp, 'hash-storey.ifc');
    await writeFile(nordPath, model('N', '#Nord'), 'utf-8');
    ctx.registry.remove('a');
    ctx.registry.add(await loadIfcModel(nordPath, { modelId: 'n' }));
    const nord = await call('model_anonymize', { storey: '#Nord', file_path: join(tmp, 'anon-nord.ifc') });
    expect(nord.structuredContent.seedCount).toBe(3);

    // '#12a' must not match 'Level #12A East' by fragment, but matches an exact '#12a' Name.
    const fragPath = join(tmp, 'hash-fragment.ifc');
    await writeFile(fragPath, model('F', 'Level #12A East'), 'utf-8');
    ctx.registry.remove('n');
    ctx.registry.add(await loadIfcModel(fragPath, { modelId: 'f' }));
    await expect(call('model_anonymize', { storey: '#12a', file_path: join(tmp, 'anon-frag.ifc') }))
      .rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND', message: expect.stringContaining('#digits') });

    const exactPath = join(tmp, 'hash-exact.ifc');
    await writeFile(exactPath, model('E', '#12a'), 'utf-8');
    ctx.registry.remove('f');
    ctx.registry.add(await loadIfcModel(exactPath, { modelId: 'e' }));
    const exact = await call('model_anonymize', { storey: '#12a', file_path: join(tmp, 'anon-exact.ifc') });
    expect(exact.structuredContent.seedCount).toBe(3);

    // '#999' stays an express id even when a storey is literally named '#999'.
    const numPath = join(tmp, 'hash-digits.ifc');
    await writeFile(numPath, model('D', '#999'), 'utf-8');
    ctx.registry.remove('e');
    ctx.registry.add(await loadIfcModel(numPath, { modelId: 'd' }));
    await expect(call('model_anonymize', { storey: '#999', file_path: join(tmp, 'anon-missing-id.ifc') }))
      .rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND', message: expect.stringContaining('#digits') });
  });

  it('fails loudly on a storey that does not exist', async () => {
    await expect(call('model_anonymize', { storey: 'Level 9', file_path: join(tmp, 'x.ifc') })).rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
  });
});

describe('model_simplify and model_lod on a real model (wasm)', () => {
  beforeEach(async () => {
    ctx.registry.remove('a');
    ctx.registry.add(await loadIfcModel(HELLO_WALL, { modelId: 'hw' }));
  });

  it('model_simplify at level 5 replaces element bodies with box face sets and the IFC still loads', async () => {
    const source = fileURLToPath(new URL('../../../../apps/viewer/public/samples/building-architecture.ifc', import.meta.url));
    ctx.registry.add(await loadIfcModel(source, { modelId: 'architecture' }));
    const wallId = 262;
    const out = join(tmp, 'simple.ifc');
    const res = await call('model_simplify', { model_id: 'architecture', level: 5, express_ids: [wallId, 999999], file_path: out });
    expect(res.structuredContent).toMatchObject({ replaced: 1, skipped: 1, exportSkipped: 0 });
    expectMatchesOutputSchema('model_simplify', res.structuredContent);
    const s = res.structuredContent as { simplified: number; replaced: number; trianglesAfter: number; trianglesBefore: number; bytes: number };
    expect(s.replaced).toBeGreaterThan(0);
    expect((await readFile(out)).length).toBe(s.bytes);
    // Level 5 is a bounding box per element: 12 triangles each, written as one face set per replacement.
    expect(s.trianglesAfter).toBe(12 * s.simplified);
    const written = await readFile(out, 'latin1');
    expect((written.match(/IFCTRIANGULATEDFACESET\(/g) ?? []).length).toBeGreaterThanOrEqual(s.replaced);
    const reloaded = await loadIfcModel(out, { modelId: 'r' });
    expect(reloaded.bim.query().byType('IfcWall').toArray().map((wall) => wall.ref.expressId)).toContain(wallId);
    const { instances } = parseStep(written);
    const args = (id: number) => splitStepTopLevel(instances.get(id)!.body);
    const ref = (slot: string) => Number(slot.trim().slice(1));
    const representation = args(ref(args(wallId)[6]));
    const bodyId = Array.from(representation[2].matchAll(/#(\d+)/g), ([, id]) => Number(id))
      .find((id) => args(id)[1].trim() === "'Body'");
    expect(bodyId).toBeDefined();
    const [faceId] = Array.from(args(bodyId!)[3].matchAll(/#(\d+)/g), ([, id]) => Number(id));
    expect(instances.get(faceId)?.type).toBe('IFCTRIANGULATEDFACESET');
    expect(splitStepTopLevel(args(faceId)[3].trim().slice(1, -1))).toHaveLength(12);
  }, 60_000);

  it('model_lod level 1 on a model with no geometry reports the box fallback as degraded', async () => {
    ctx.registry.add(await loadIfcModel(join(tmp, 'a.ifc'), { modelId: 'a' }));
    // No mesh: generateLod1 falls back to LOD0 boxes and says so, as `ifc-lite lod` does.
    const res = await call('model_lod', { model_id: 'a', level: 1, file_path: join(tmp, 'boxes-lod1.glb') });
    expect(res.structuredContent).toMatchObject({ status: 'degraded' });
    expect(res.content[0]).toMatchObject({ text: expect.stringContaining('degraded') });
  }, 60_000);

  it('rejects LOD1 outputs that are hard links to the same file (#11583)', async () => {
    const glb = join(tmp, 'linked.glb');
    const meta = join(tmp, 'linked.json');
    await writeFile(glb, 'previous file');
    await link(glb, meta);
    await expect(call('model_lod', { level: 1, file_path: glb, meta_path: meta }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(await readFile(glb, 'utf-8')).toBe('previous file');
  }, 60_000);

  it('model_lod level 0 writes one JSON row per element; level 1 writes a GLB and its metadata', async () => {
    const json = join(tmp, 'lod0.json');
    const res0 = await call('model_lod', { level: 0, file_path: json });
    expectMatchesOutputSchema('model_lod', res0.structuredContent);
    const lod0 = JSON.parse(await readFile(json, 'utf-8')) as { elements: { expressID: number }[] };
    expect(lod0.elements.length).toBe(res0.structuredContent.elementCount);
    const wallIds = ctx.registry.get('hw')!.bim.query().byType('IfcWall').toArray().map((e) => e.ref.expressId);
    expect(wallIds.length).toBeGreaterThan(0);
    for (const id of wallIds) expect(lod0.elements.map((e) => e.expressID)).toContain(id);

    const glb = join(tmp, 'lod1.glb');
    const meta = join(tmp, 'lod1.json');
    const res1 = await call('model_lod', { level: 1, file_path: glb, meta_path: meta });
    expectMatchesOutputSchema('model_lod', res1.structuredContent);
    const glbBytes = await readFile(glb);
    expect(glbBytes.subarray(0, 4).toString('latin1')).toBe('glTF');
    expect(glbBytes.subarray(16, 20).toString('latin1')).toBe('JSON');
    const gltf = JSON.parse(glbBytes.subarray(20, 20 + glbBytes.readUInt32LE(12)).toString('utf-8')) as {
      nodes: { mesh?: number; extras?: { expressId?: number } }[];
      meshes: { primitives: unknown[] }[];
    };
    const metaJson = JSON.parse(await readFile(meta, 'utf-8')) as { lod: number; mapping: Record<string, { node: number }> };
    expect(metaJson.lod).toBe(1);
    for (const id of wallIds) {
      const node = gltf.nodes[metaJson.mapping[String(id)].node];
      expect(node.extras?.expressId).toBe(id);
      expect(gltf.meshes[node.mesh!]?.primitives.length).toBeGreaterThan(0);
    }
  }, 60_000);
});
