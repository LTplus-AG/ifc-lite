/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSameFile } from '../same-file.js';
import { analyzeCommand } from './analyze.js';
import { anonymizeCommand } from './anonymize.js';
import { clashCommand } from './clash.js';
import { convertCommand } from './convert.js';
import { deliveryCommand } from './delivery.js';
import { deriveStructuralCommand } from './derive-structural.js';
import { diagnoseGeometryCommand } from './diagnose-geometry.js';
import { refuseOverwritingAnInput } from './diff-content-io.js';
import { exportKernel } from './export-retained.js';
import { extractEntitiesCommand } from './extract-entities.js';
import { flowCommand } from './flow.js';
import { generateSpacesCommand } from './generate-spaces.js';
import { georefCommand } from './georef.js';
import { lodCommand } from './lod.js';
import { mergeCommand } from './merge.js';
import { mutateCommand } from './mutate.js';
import { rekeyCommand } from './rekey.js';
import { scheduleCommand } from './schedule.js';
import { semanticCommand } from './semantic.js';
import { simplifyCommand } from './simplify.js';
import { siteContextCommand } from './site-context.js';
import { storeyCommand } from './storey.js';

describe('protect inputs and sibling outputs before writing (#13789)', () => {
  let dir: string;
  let input: string;
  let linked: string;
  let stderr: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ifc-paths-'));
    input = join(dir, 'model.ifc');
    linked = join(dir, 'alias.ifc');
    writeFileSync(input, 'unchanged input');
    linkSync(input, linked);
    stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { stderr += String(chunk); return true; });
    vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('refused'); });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { force: true, recursive: true });
  });

  it('leaves OCI model names to the registry reader while guarding local sidecars', async () => {
    // Invalid repository casing forces a deterministic error before network I/O.
    const ref = 'oci://registry.example/Model';
    const local = 'oci:/registry.example/Model';
    await expect(lodCommand([ref, '--level', '0', '--out', local])).rejects.toThrow('refused');
    expect(stderr).toContain('INVALID_REFERENCE');
    expect(stderr).not.toContain('overwrite');
    expect(() => refuseOverwritingAnInput({ basePath: ref, headPath: input, identityOut: local })).not.toThrow();
    expect(() => refuseOverwritingAnInput({ basePath: ref, headPath: input, identityOut: linked })).toThrow('refused');
    expect(() => refuseOverwritingAnInput({ basePath: ref, headPath: input, lineageIn: ref, identityOut: local })).toThrow('refused');
    await expect(lodCommand([ref, '--out', local, '--meta', local])).rejects.toThrow('refused');
    expect(stderr).toContain('--out and --meta must have different output paths');
  });

  it.each(['IFC2X3', 'IFC4', 'IFC4X3'])('rejects same-file %s conversion before opening even a missing input', async schema => {
    const missing = join(dir, 'missing.ifc');
    await expect(convertCommand([missing, '--schema', schema, '--out', missing])).rejects.toThrow('refused');
    expect(stderr).toContain('would overwrite the input file');
    expect(stderr).not.toContain('Loading');
  });

  it('refuses an IFC5 conversion that would replace a non-IFCX input', async () => {
    await expect(convertCommand([input, '--schema', 'IFC5', '--out', linked])).rejects.toThrow('refused');
    expect(stderr).toContain('would overwrite the input file');
    expect(readFileSync(input, 'utf8')).toBe('unchanged input');
  });

  it('validates IFCX before accepting a byte-preserving IFC5 pass-through to the same file', async () => {
    const bytes = '\uFEFF{"header":{"ifcxVersion":"ifcx_alpha"},"data":[{"path":"wall"}]}\n';
    writeFileSync(input, bytes);
    for (const out of [input, linked]) {
      await convertCommand([input, '--schema', 'IFC5', '--out', out]);
      expect(readFileSync(input, 'utf8')).toBe(bytes);
    }
    await expect(convertCommand([input, '--schema', 'IFC4', '--out', linked])).rejects.toThrow('refused');
    expect(readFileSync(input, 'utf8')).toBe(bytes);
    writeFileSync(input, '{}');
    await expect(convertCommand([input, '--schema', 'IFC5', '--out', linked])).rejects.toThrow('refused');
    expect(stderr).toContain('Invalid IFCX');
  });

  it('does not replace a model with a saved schedule spec', async () => {
    await expect(scheduleCommand([input, '--preset', 'door', '--save', linked])).rejects.toThrow('refused');
    expect(stderr).toContain('--save');
    expect(readFileSync(input, 'utf8')).toBe('unchanged input');
  });

  it('leaves missing parent errors to the writer for distinct Unicode names', () => {
    const parent = join(dir, 'missing');
    expect(isSameFile(join(parent, 'Gebäude.glb'), join(parent, 'Gebäude.lod1.json'))).toBe(false);
  });

  const commands = [
    ['analyze', analyzeCommand, ['--viewer', '8080']],
    ['anonymize', anonymizeCommand, []],
    ['convert', convertCommand, ['--schema', 'IFC4']],
    ['derive-structural', deriveStructuralCommand, []],
    ['diagnose-geometry', diagnoseGeometryCommand, []],
    ['extract-entities', extractEntitiesCommand, ['--type', 'IfcWall']],
    ['generate-spaces', generateSpacesCommand, []],
    ['lod', lodCommand, ['--level', '0']],
    ['mutate', mutateCommand, ['--id', '1', '--set', 'Name=Wall']],
    ['simplify', simplifyCommand, []],
    ['site-context', siteContextCommand, []],
    ['storey', storeyCommand, ['list']],
    ['storey edit', storeyCommand, ['rename', '--storey', '1', '--name', 'Second']],
  ] as const;
  it.each(commands)('%s refuses a hard link before reading the model', async (_, run, args) => {
    await expect(run([input, ...args, '--out', linked])).rejects.toThrow('refused');
    expect(stderr).toContain('would overwrite the input file');
    expect(readFileSync(input, 'utf8')).toBe('unchanged input');
  });

  it('protects any merge input, georef source and flow model', async () => {
    const graph = fileURLToPath(new URL('../__fixtures__/flows/columns-along-x.flow.json', import.meta.url));
    mkdirSync(join(dir, 'other', 'child'), { recursive: true });
    symlinkSync('other/child', join(dir, 'jump'));
    for (const run of [
      () => mergeCommand(['other.ifc', input, '--out', linked]),
      () => georefCommand(['remove', input, '--out', linked]),
      () => flowCommand(['run', graph, input, '--out', linked]),
      () => flowCommand(['run', graph, input, '--tracking', `${dir}/jump/../model.ifc`]),
      () => storeyCommand(['--out', input, input, 'list']),
      () => extractEntitiesCommand(['--out', input, input]),
    ]) {
      stderr = '';
      await expect(run()).rejects.toThrow('refused');
      expect(stderr).toContain('would overwrite the input file');
    }
    expect(readFileSync(input, 'utf8')).toBe('unchanged input');
  });

  it('checks delivery recipe dependencies and semantic query files', async () => {
    const recipe = join(dir, 'recipe.json');
    writeFileSync(recipe, JSON.stringify({ models: ['model.ifc'], structural: true }));
    await expect(deliveryCommand([recipe, '--html', linked])).rejects.toThrow('refused');
    expect(stderr).toContain('--html');
    await expect(semanticCommand(['query', '--query', input, '--out', linked])).rejects.toThrow('would overwrite');
    expect(readFileSync(input, 'utf8')).toBe('unchanged input');
  });

  it('protects inferred orphan and LOD1 files before creating primary outputs', async () => {
    const table = join(dir, 'costs.orphans.csv');
    const out = join(dir, 'costs.csv');
    const lineage = join(dir, 'lineage.json');
    writeFileSync(table, 'GlobalId,Cost\nx,9\n');
    writeFileSync(lineage, JSON.stringify({ format: 'ifc-lite/lineage', version: 1, base: { hash: 'sha256:a' },
      head: { hash: 'sha256:b' }, entries: [], deleted: ['x'] }));
    await expect(rekeyCommand([table, '--lineage', lineage, '--out', out])).rejects.toThrow('refused');
    expect(stderr).toContain('--orphans');
    expect(existsSync(out)).toBe(false);
    expect(readFileSync(table, 'utf8')).toBe('GlobalId,Cost\nx,9\n');
    linkSync(input, join(dir, 'model.lod1.json'));
    const glb = join(dir, 'model.glb');
    await expect(lodCommand([input, '--out', glb])).rejects.toThrow('refused');
    expect(stderr).toContain('--meta');
    expect(existsSync(glb)).toBe(false);
  });

  it('allows carry-forward within a format and refuses cross-format paths', () => {
    const options = { basePath: 'a.ifc', headPath: 'b.ifc', identityIn: input, identityOut: linked };
    expect(() => refuseOverwritingAnInput(options)).not.toThrow();
    const lineage = { basePath: 'a.ifc', headPath: 'b.ifc', lineageIn: input };
    expect(() => refuseOverwritingAnInput({ ...lineage, lineageOut: linked })).not.toThrow();
    expect(() => refuseOverwritingAnInput({ ...lineage, identityOut: linked })).toThrow('refused');
    expect(stderr).toContain('--identity-out');
    stderr = '';
    expect(() => refuseOverwritingAnInput({ ...options, accept: linked })).toThrow('refused');
    expect(stderr).toContain('--identity-out');
    for (const conflict of [{ identityIn: input }, { identityOut: input }, { accept: input }]) {
      stderr = '';
      expect(() => refuseOverwritingAnInput({ ...options, identityIn: undefined, identityOut: undefined,
        ...conflict, lineageOut: linked })).toThrow('refused');
      expect(stderr).toContain('--lineage-out');
    }
  });

  it('follows relative dangling links and link/.. for pending output pairs', async () => {
    mkdirSync(join(dir, 'target', 'child'), { recursive: true });
    symlinkSync('target/child', join(dir, 'jump'));
    symlinkSync('jump/../report.json', join(dir, 'alias'));
    const obj = join(dir, 'mesh.obj');
    symlinkSync('alias', obj);
    const report = join(dir, 'target', 'report.json');
    await expect(exportKernel([input, '--kernel', 'retained', '--out', obj, '--retained-report', report], 'obj'))
      .rejects.toThrow('must have different paths');
    await expect(clashCommand([input, '--csv', report, '--bcf', obj])).rejects.toThrow('refused');
    expect(stderr).toContain('--csv and --bcf');
    expect(existsSync(report)).toBe(false);
    expect(isSameFile(obj, join(dir, 'report.json'))).toBe(false);
  });

  it('recognises a case variant naming an existing file even on a case-sensitive disk', () => {
    const variant = join(dir, 'MODEL.IFC');
    if (!existsSync(variant)) linkSync(input, variant);
    expect(isSameFile(input, variant)).toBe(true);
    expect(isSameFile(variant, input)).toBe(true);
  });

  it('checks short aliases before writing a model and GUID map, in either order', () => {
    const first = join(dir, 'Longfilename.ifc');
    const short = join(dir, 'LONGFI~1.IFC');
    const before = readdirSync(dir);
    const pending = [isSameFile(first, short), isSameFile(short, first)];
    expect(readdirSync(dir)).toEqual(before);
    writeFileSync(first, 'model');
    expect(pending).toEqual(existsSync(short) ? [true, true] : [false, false]);
  });

  it.each(['report.', 'report '])('matches the writer for pending %j', (name) => {
    const first = join(dir, 'report');
    const second = join(dir, name);
    const same = isSameFile(first, second);
    writeFileSync(first, 'report');
    expect(same).toBe(existsSync(second));
  });

  it('uses the destination filesystem’s Unicode normalization rules for pending sidecars', () => {
    const first = join(dir, 'é.json');
    const second = join(dir, 'e\u0301.json');
    const before = readdirSync(dir);
    const same = isSameFile(first, second);
    expect(readdirSync(dir)).toEqual(before);
    writeFileSync(first, 'first sidecar');
    expect(same).toBe(existsSync(second));
  });

  it('honours the actual filesystem case rules for two pending outputs without leaving files', () => {
    const before = readdirSync(dir);
    expect(isSameFile(join(dir, 'Out.obj'), join(dir, 'out.obj'))).toBe(existsSync(join(dir, 'MODEL.IFC')));
    expect(readdirSync(dir)).toEqual(before);
  });
});
