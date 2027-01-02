/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadIfcBytes } from '../loader.js';
import { exportCommand, parseWhereFilter as parseExportWhere } from './export.js';
import { mutateCommand, parseWhereFilter as parseMutateWhere } from './mutate.js';
import { parseWhereFilter as parseQueryWhere, queryCommand } from './query.js';
import { scheduleCommand } from './schedule.js';
import { loadScheduleSpec } from './schedule-spec.js';

const CLI_ENTRY = fileURLToPath(new URL('../index.ts', import.meta.url));
const TSX_PRELOAD = createRequire(import.meta.url).resolve('tsx');

const ZONE_WALLS_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('zones.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);
#2=IFCBUILDING('0000000000000000000002',$,'Bldg',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDINGSTOREY('0000000000000000000003',$,'L1',$,$,$,$,$,.ELEMENT.,0.);
#4=IFCRELAGGREGATES('0000000000000000000004',$,$,$,#1,(#2));
#5=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#2,(#3));
#10=IFCWALL('0000000000000000000010',$,'WallA',$,$,$,$,$,.NOTDEFINED.);
#11=IFCWALL('0000000000000000000011',$,'WallB',$,$,$,$,$,.NOTDEFINED.);
#12=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000012',$,$,$,(#10,#11),#3);
#20=IFCPROPERTYSET('0000000000000000000020',$,'P',$,(#21));
#21=IFCPROPERTYSINGLEVALUE('Zone',$,IFCLABEL('A'),$);
#22=IFCRELDEFINESBYPROPERTIES('0000000000000000000022',$,$,$,(#10),#20);
#30=IFCPROPERTYSET('0000000000000000000030',$,'P',$,(#31));
#31=IFCPROPERTYSINGLEVALUE('Zone',$,IFCLABEL('B'),$);
#32=IFCRELDEFINESBYPROPERTIES('0000000000000000000032',$,$,$,(#11),#30);
ENDSEC;
END-ISO-10303-21;
`;

const OPERATOR_IN_VALUE_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('op-in-val.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1000000000000000000001',$,'Proj',$,$,$,$,$,$);
#2=IFCBUILDING('1000000000000000000002',$,'Bldg',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDINGSTOREY('1000000000000000000003',$,'L1',$,$,$,$,$,.ELEMENT.,0.);
#4=IFCRELAGGREGATES('1000000000000000000004',$,$,$,#1,(#2));
#5=IFCRELAGGREGATES('1000000000000000000005',$,$,$,#2,(#3));
#10=IFCWALL('1000000000000000000010',$,'WallA',$,$,$,$,$,.NOTDEFINED.);
#11=IFCWALL('1000000000000000000011',$,'WallB',$,$,$,$,$,.NOTDEFINED.);
#12=IFCRELCONTAINEDINSPATIALSTRUCTURE('1000000000000000000012',$,$,$,(#10,#11),#3);
#20=IFCPROPERTYSET('1000000000000000000020',$,'P',$,(#21));
#21=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('A!=B'),$);
#22=IFCRELDEFINESBYPROPERTIES('1000000000000000000022',$,$,$,(#10),#20);
#30=IFCPROPERTYSET('1000000000000000000030',$,'P',$,(#31));
#31=IFCPROPERTYSINGLEVALUE('Code=A',$,IFCLABEL('C'),$);
#32=IFCRELDEFINESBYPROPERTIES('1000000000000000000032',$,$,$,(#11),#30);
ENDSEC;
END-ISO-10303-21;
`;

class ProcessExited extends Error {
  constructor(public readonly code: number | string | null | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

async function runInProcess(fn: () => Promise<void>): Promise<{ stdout: string; stderr: string; exited: boolean }> {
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
  vi.spyOn(process, 'exit').mockImplementation(((code?: number | string | null) => {
    throw new ProcessExited(code);
  }) as never);

  try {
    await fn();
    return { stdout, stderr, exited: false };
  } catch (err) {
    if (err instanceof ProcessExited) return { stdout, stderr, exited: true };
    throw err;
  }
}

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('parseWhereFilter leftmost operator selection (#15574)', () => {
  const parsers = [
    ['query', parseQueryWhere],
    ['mutate', parseMutateWhere],
    ['export', parseExportWhere],
  ] as const;

  it.each(parsers)('%s keeps operator tokens inside the RHS value intact', (_name, parse) => {
    expect(parse('P.Code=A!=B')).toEqual({ psetName: 'P', propName: 'Code', operator: '=', value: 'A!=B' });
    expect(parse('P.Code=A>=B')).toEqual({ psetName: 'P', propName: 'Code', operator: '=', value: 'A>=B' });
    expect(parse('P.Code=A<=B')).toEqual({ psetName: 'P', propName: 'Code', operator: '=', value: 'A<=B' });
    expect(parse('P.Code=A~=B')).toEqual({ psetName: 'P', propName: 'Code', operator: '=', value: 'A~=B' });
    expect(parse('P.Code=A>B<C~D')).toEqual({ psetName: 'P', propName: 'Code', operator: '=', value: 'A>B<C~D' });
    expect(parse('P.Code!=A=B')).toEqual({ psetName: 'P', propName: 'Code', operator: '!=', value: 'A=B' });
    expect(parse('P.Code~A=B!=C')).toEqual({ psetName: 'P', propName: 'Code', operator: 'contains', value: 'A=B!=C' });
    expect(parse('P.Code~=^A!=B$')).toEqual({ psetName: 'P', propName: 'Code', operator: 'matches', value: '^A!=B$' });
  });

  it('targets only #10 (Code=A!=B) and skips #11 (Code=A = C) across mutate, query, export, and schedule', async () => {
    const dir = await makeTempDir('ifc-where-op-val-');
    const input = join(dir, 'op.ifc');
    const outIfc = join(dir, 'mutated.ifc');
    const specPath = join(dir, 'spec.json');
    await writeFile(input, OPERATOR_IN_VALUE_IFC, 'utf8');
    await writeFile(specPath, JSON.stringify({ type: 'IfcWall', columns: 'Name=Name', where: 'P.Code=A!=B' }), 'utf8');

    const loadedSpec = await loadScheduleSpec(specPath);
    expect(loadedSpec.where).toBe('P.Code=A!=B');

    const queryRes = await runInProcess(() => queryCommand([input, '--type', 'IfcWall', '--where', 'P.Code=A!=B', '--json']));
    expect(queryRes.exited, queryRes.stderr).toBe(false);
    expect((JSON.parse(queryRes.stdout) as Array<{ name: string }>).map(e => e.name)).toEqual(['WallA']);
    vi.restoreAllMocks();

    const exportRes = await runInProcess(() => exportCommand([input, '--format', 'json', '--type', 'IfcWall', '--where', 'P.Code=A!=B', '--columns', 'Name']));
    expect(exportRes.exited, exportRes.stderr).toBe(false);
    expect((JSON.parse(exportRes.stdout) as Array<{ Name: string }>).map(e => e.Name)).toEqual(['WallA']);
    vi.restoreAllMocks();

    const scheduleRes = await runInProcess(() => scheduleCommand([input, '--spec', specPath, '--format', 'json']));
    expect(scheduleRes.exited, scheduleRes.stderr).toBe(false);
    expect((JSON.parse(scheduleRes.stdout) as Array<{ Name: string }>).map(e => e.Name)).toEqual(['WallA']);
    vi.restoreAllMocks();

    const mutateRes = await runInProcess(() => mutateCommand([input, '--type', 'IfcWall', '--where', 'P.Code=A!=B', '--set', 'Name=Done', '--out', outIfc, '--json']));
    expect(mutateRes.exited, mutateRes.stderr).toBe(false);
    expect((JSON.parse(mutateRes.stdout) as { mutated: number }).mutated).toBe(1);

    const store = await loadIfcBytes(new Uint8Array(await readFile(outIfc)));
    const names = [10, 11].map(id => store.entities.getName(id));
    expect(names).toEqual(['Done', 'WallB']);
  });
});

describe('--where inline syntax and fail-closed validation (#15573)', () => {
  it('supports inline --where=P.Zone=A across mutate, export, query, and schedule', async () => {
    const dir = await makeTempDir('ifc-where-inline-');
    const input = join(dir, 'zones.ifc');
    const mutOut = join(dir, 'mutated.ifc');
    const expOut = join(dir, 'exported.ifc');
    await writeFile(input, ZONE_WALLS_IFC, 'utf8');

    const mutateRes = await runInProcess(() => mutateCommand([input, '--type', 'IfcWall', '--where=P.Zone=A', '--set', 'Name=Done', '--out', mutOut, '--json']));
    expect(mutateRes.exited, mutateRes.stderr).toBe(false);
    expect((JSON.parse(mutateRes.stdout) as { mutated: number }).mutated).toBe(1);
    const mutatedStore = await loadIfcBytes(new Uint8Array(await readFile(mutOut)));
    expect([10, 11].map(id => mutatedStore.entities.getName(id))).toEqual(['Done', 'WallB']);
    vi.restoreAllMocks();

    const exportRes = await runInProcess(() => exportCommand([input, '--format', 'ifc', '--type', 'IfcWall', '--where=P.Zone=A', '--out', expOut]));
    expect(exportRes.exited, exportRes.stderr).toBe(false);
    const exportedStore = await loadIfcBytes(new Uint8Array(await readFile(expOut)));
    expect(exportedStore.entityIndex.byType.get('IFCWALL')?.map(id => exportedStore.entities.getName(id))).toEqual(['WallA']);
    vi.restoreAllMocks();

    const queryRes = await runInProcess(() => queryCommand([input, '--type', 'IfcWall', '--where=P.Zone=A', '--json']));
    expect(queryRes.exited, queryRes.stderr).toBe(false);
    expect((JSON.parse(queryRes.stdout) as Array<{ name: string }>).map(e => e.name)).toEqual(['WallA']);
    vi.restoreAllMocks();

    const scheduleRes = await runInProcess(() => scheduleCommand([input, '--type', 'IfcWall', '--columns', 'Name=Name', '--where=P.Zone=A', '--format', 'json']));
    expect(scheduleRes.exited, scheduleRes.stderr).toBe(false);
    expect((JSON.parse(scheduleRes.stdout) as Array<{ Name: string }>).map(e => e.Name)).toEqual(['WallA']);
  });

  it.each([
    ['trailing --where', ['--type', 'IfcWall', '--set', 'Name=Done', '--where']],
    ['empty --where', ['--type', 'IfcWall', '--where', '', '--set', 'Name=Done']],
    ['whitespace --where', ['--type', 'IfcWall', '--where', '   ', '--set', 'Name=Done']],
    ['inline empty --where=', ['--type', 'IfcWall', '--where=', '--set', 'Name=Done']],
    ['missing value before next flag', ['--type', 'IfcWall', '--where', '--set', 'Name=Done']],
    ['duplicate --where', ['--type', 'IfcWall', '--where', 'P.Zone=A', '--where', 'P.Zone=B', '--set', 'Name=Done']],
    ['mixed inline and separate duplicate --where', ['--type', 'IfcWall', '--where=P.Zone=A', '--where', 'P.Zone=B', '--set', 'Name=Done']],
  ] as const)('mutate fails closed without writing output on %s', async (_label, extraArgs) => {
    const dir = await makeTempDir('ifc-where-fail-mutate-');
    const input = join(dir, 'zones.ifc');
    const output = join(dir, 'should-not-exist.ifc');
    await writeFile(input, ZONE_WALLS_IFC, 'utf8');

    const res = await runInProcess(() => mutateCommand([input, ...extraArgs, '--out', output, '--json']));
    expect(res.exited).toBe(true);
    expect(res.stderr).toContain('--where');
    expect(existsSync(output)).toBe(false);
  });

  it.each([
    ['trailing --where', ['--format', 'ifc', '--type', 'IfcWall', '--where']],
    ['empty --where', ['--format', 'ifc', '--type', 'IfcWall', '--where', '']],
    ['inline empty --where=', ['--format', 'ifc', '--type', 'IfcWall', '--where=']],
    ['duplicate --where', ['--format', 'ifc', '--type', 'IfcWall', '--where', 'P.Zone=A', '--where', 'P.Zone=B']],
  ] as const)('export fails closed without writing output on %s', async (_label, extraArgs) => {
    const dir = await makeTempDir('ifc-where-fail-export-');
    const input = join(dir, 'zones.ifc');
    const output = join(dir, 'should-not-exist.ifc');
    await writeFile(input, ZONE_WALLS_IFC, 'utf8');

    const res = await runInProcess(() => exportCommand([input, ...extraArgs, '--out', output]));
    expect(res.exited).toBe(true);
    expect(res.stderr).toContain('--where');
    expect(existsSync(output)).toBe(false);
  });

  it('query and schedule fail closed on missing, empty, or duplicate --where', async () => {
    const dir = await makeTempDir('ifc-where-fail-qs-');
    const input = join(dir, 'zones.ifc');
    await writeFile(input, ZONE_WALLS_IFC, 'utf8');

    for (const bad of [['--where'], ['--where', ''], ['--where='], ['--where', 'P.Zone=A', '--where', 'P.Zone=B']]) {
      const qRes = await runInProcess(() => queryCommand([input, '--type', 'IfcWall', ...bad, '--json']));
      expect(qRes.exited).toBe(true);
      expect(qRes.stderr).toContain('--where');
      vi.restoreAllMocks();

      const sRes = await runInProcess(() => scheduleCommand([input, '--type', 'IfcWall', '--columns', 'Name=Name', ...bad, '--format', 'json']));
      expect(sRes.exited).toBe(true);
      expect(sRes.stderr).toContain('--where');
      vi.restoreAllMocks();
    }
  });

  it('CLI entrypoint normalizes --where=... and rejects blank --where before writing', async () => {
    const dir = await makeTempDir('ifc-where-cli-entry-');
    const input = join(dir, 'zones.ifc');
    const okOut = join(dir, 'ok.ifc');
    const badOut = join(dir, 'bad.ifc');
    const tsconfig = join(dir, 'tsconfig.json');
    await writeFile(input, ZONE_WALLS_IFC, 'utf8');
    writeFileSync(tsconfig, JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} } }));

    const env = { ...process.env, TSX_TSCONFIG_PATH: tsconfig };
    const ok = spawnSync(
      process.execPath,
      ['--import', TSX_PRELOAD, CLI_ENTRY, 'mutate', input, '--type', 'IfcWall', '--where=P.Zone=A', '--set', 'Name=Done', '--out', okOut, '--json'],
      { cwd: dir, encoding: 'utf8', timeout: 120_000, env },
    );
    expect(ok.status, ok.stderr).toBe(0);
    expect((JSON.parse(ok.stdout) as { mutated: number }).mutated).toBe(1);

    const bad = spawnSync(
      process.execPath,
      ['--import', TSX_PRELOAD, CLI_ENTRY, 'mutate', input, '--type', 'IfcWall', '--where=', '--set', 'Name=Done', '--out', badOut, '--json'],
      { cwd: dir, encoding: 'utf8', timeout: 120_000, env },
    );
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('--where');
    expect(existsSync(badOut)).toBe(false);
  }, 150_000);
});
