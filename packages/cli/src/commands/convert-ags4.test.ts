/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EntityExtractor } from '@ifc-lite/parser';
import { createBimContext, readGeoreferencing } from '@ifc-lite/sdk';
import { loadIfcFile } from '../loader.js';
import { HeadlessBackend } from '../headless-backend.js';
import { convertCommand } from './convert.js';

const AGS4_MAX_BYTES = 50 * 1024 * 1024;

const CLI_AGS = [
  '"GROUP","PROJ"',
  '"HEADING","PROJ_ID","PROJ_NAME"',
  '"UNIT","",""',
  '"TYPE","ID","X"',
  '"DATA","CLI-01","CLI Bridge Investigation"',
  '"GROUP","LOCA"',
  '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GREF","LOCA_GL","LOCA_NATD","LOCA_FDEP"',
  '"UNIT","","m","m","","m","","m"',
  '"TYPE","ID","2DP","2DP","X","2DP","X","2DP"',
  '"DATA","BH10","531000.00","181000.00","OSGB36","12.50","ODN","8.00"',
  '"GROUP","GEOL"',
  '"HEADING","LOCA_ID","GEOL_TOP","GEOL_BASE","GEOL_GEOL","GEOL_DESC"',
  '"UNIT","","m","m","",""',
  '"TYPE","ID","2DP","2DP","PA","X"',
  '"DATA","BH10","0.00","2.50","MG","Made Ground"',
  '"DATA","BH10","2.50","8.00","LC","Stiff London Clay"',
  '"GROUP","SAMP"',
  '"HEADING","LOCA_ID","SAMP_TOP","SAMP_REF","SAMP_TYPE","SAMP_ID"',
  '"UNIT","","m","","",""',
  '"TYPE","ID","2DP","X","PA","ID"',
  '"DATA","BH10","4.00","1","U100","BH10-S1"',
  '"GROUP","WSTG"',
  '"HEADING","LOCA_ID","WSTG_DPTH"',
  '"UNIT","","m"',
  '"TYPE","ID","2DP"',
  '"DATA","BH10","3.00"',
  '"GROUP","DETL"',
  '"HEADING","LOCA_ID","DETL_TOP","DETL_DESC"',
  '"UNIT","","m",""',
  '"TYPE","ID","2DP","X"',
  '"DATA","BH10","3.10","Thin sand parting"',
].join('\n');

describe('convertCommand — AGS 4 ground investigation', () => {
  let stdoutBuf = '';
  let stderrBuf = '';
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  function stubIoAndExit() {
    stdoutBuf = '';
    stderrBuf = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdoutBuf += chunk;
      return true;
    }) as typeof process.stdout.write);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderrBuf += chunk;
      return true;
    }) as typeof process.stderr.write);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code ?? 0})`);
    }) as never);
  }

  async function makeAgsInput(name = 'site.ags', content = CLI_AGS): Promise<{ dir: string; src: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-convert-ags4-'));
    tempDirs.push(dir);
    const src = join(dir, name);
    await writeFile(src, content, 'utf8');
    return { dir, src };
  }

  it('converts a .ags file to IFC4X3 without --schema, reports unused groups in JSON, and reopens cleanly', async () => {
    stubIoAndExit();
    const { dir, src } = await makeAgsInput();
    const out = join(dir, 'boreholes.ifc');

    await convertCommand([src, '--out', out, '--json']);

    const report = JSON.parse(stdoutBuf) as {
      file: string;
      sourceFormat: string;
      targetSchema: string;
      fileSize: number;
      coverage: { boreholes: number; strata: number; samples: number; waterStrikes: number; unusedGroups: number };
      crs: { Name: string; Eastings: number; Northings: number } | null;
      unusedGroups: Array<{ group: string; rowCount: number }>;
    };
    expect(report.sourceFormat).toBe('AGS4');
    expect(report.targetSchema).toBe('IFC4X3');
    expect(report.file).toBe(out);
    expect(report.fileSize).toBe((await stat(out)).size);
    expect(report.coverage.boreholes).toBe(1);
    expect(report.coverage.strata).toBe(2);
    expect(report.coverage.samples).toBe(1);
    expect(report.coverage.waterStrikes).toBe(1);
    expect(report.coverage.unusedGroups).toBe(1);
    expect(report.unusedGroups).toEqual([
      expect.objectContaining({ group: 'DETL', rowCount: 1 }),
    ]);
    expect(report.crs?.Name).toBe('EPSG:27700');

    // Reopen written file through CLI loader + HeadlessBackend + BimContext.
    const store = await loadIfcFile(out);
    expect(store.schemaVersion).toBe('IFC4X3');
    const georef = readGeoreferencing(store);
    expect(georef.ProjectedCRS?.Name).toBe('EPSG:27700');

    const bim = createBimContext({ backend: new HeadlessBackend(store, 'boreholes.ifc') });
    const boreholes = bim.query().byType('IfcBorehole').toArray();
    const strata = bim.query().byType('IfcGeotechnicalStratum').toArray();
    expect(boreholes).toHaveLength(1);
    expect(strata).toHaveLength(2);
    expect(bim.related(boreholes[0].ref, 'IfcRelAggregates', 'forward')).toHaveLength(2);
  });

  it('honours --crs, --diameter, --no-rebase, and --schema IFC4X3', async () => {
    stubIoAndExit();
    const { dir, src } = await makeAgsInput();
    const out = join(dir, 'custom.ifc');

    await convertCommand([
      src,
      '--schema=IFC4X3',
      '--crs=EPSG:2056',
      '--diameter=0.25',
      '--no-rebase',
      '--out',
      out,
      '--json',
    ]);

    const report = JSON.parse(stdoutBuf) as {
      crs: { Name: string; Eastings: number; Northings: number } | null;
    };
    expect(report.crs?.Name).toBe('EPSG:2056');
    expect(report.crs?.Eastings).toBe(0);
    expect(report.crs?.Northings).toBe(0);

    const store = await loadIfcFile(out);
    const bim = createBimContext({ backend: new HeadlessBackend(store, 'custom.ifc') });
    const bh = bim.query().byType('IfcBorehole').toArray()[0];
    expect(bim.property(bh.ref, 'AGS4_Location', 'Diameter')).toBeCloseTo(0.25, 6);
    // Verify `--no-rebase` kept the borehole's own ObjectPlacement at the authored coordinates.
    const extractor = new EntityExtractor(store.source);
    const readEnt = (id: number) => extractor.extractEntity(store.entityIndex.byId.get(id)!);
    const bhEnt = readEnt(bh.ref.expressId);
    const localPlacement = readEnt(bhEnt?.attributes[5] as number);
    const axisPlacement = readEnt(localPlacement?.attributes[1] as number);
    const point = readEnt(axisPlacement?.attributes[0] as number);
    const coords = point?.attributes[0] as number[];
    expect(coords[0]).toBeCloseTo(531000, 6);
    expect(coords[1]).toBeCloseTo(181000, 6);
  });

  it('refuses non-IFC4X3 --schema, invalid --diameter, and malformed AGS 4 input without writing --out', async () => {
    stubIoAndExit();
    const { dir, src } = await makeAgsInput();
    const out = join(dir, 'nope.ifc');

    await expect(convertCommand([src, '--schema', 'IFC4', '--out', out])).rejects.toThrow('process.exit(1)');
    expect(stderrBuf).toContain('AGS 4 conversion outputs IFC4X3');
    await expect(stat(out)).rejects.toThrow();

    stderrBuf = '';
    await expect(convertCommand([src, '--diameter', '-0.5', '--out', out])).rejects.toThrow('process.exit(1)');
    expect(stderrBuf).toContain('Invalid --diameter');

    const bad = await makeAgsInput('bad.ags', '"GROUP","LOCA"\n"HEADING","LOCA_ID"\n');
    const badOut = join(bad.dir, 'bad.ifc');
    stderrBuf = '';
    await expect(convertCommand([bad.src, '--out', badOut])).rejects.toThrow('process.exit(1)');
    expect(stderrBuf).toContain('INVALID_STRUCTURE');
    await expect(stat(badOut)).rejects.toThrow();
  });

  it('recognises AGS 4 content in a .txt file without --schema', async () => {
    stubIoAndExit();
    const { dir, src } = await makeAgsInput('investigation.txt', `\uFEFF\r\n${CLI_AGS}`);
    const out = join(dir, 'boreholes.ifc');

    await convertCommand([src, '--out', out, '--json']);

    expect(JSON.parse(stdoutBuf)).toMatchObject({ sourceFormat: 'AGS4', targetSchema: 'IFC4X3' });
    const store = await loadIfcFile(out);
    expect(store.entityIndex.byType.get('IFCBOREHOLE')).toHaveLength(1);
  });

  it('still requires --schema for a .txt file that is not AGS 4', async () => {
    stubIoAndExit();
    const { dir, src } = await makeAgsInput('notes.txt', 'site notes');
    await expect(convertCommand([src, '--out', join(dir, 'out.ifc')])).rejects.toThrow('process.exit(1)');
    expect(stderrBuf).toContain('--schema is required');
  });

  it.each([[[]], [['--schema', 'IFC4X3']]])('refuses an oversized AGS 4 .txt file before loading it (%j)', async (schemaArgs: string[]) => {
    stubIoAndExit();
    const { dir, src } = await makeAgsInput('investigation.txt');
    await truncate(src, AGS4_MAX_BYTES + 1);
    const out = join(dir, 'out.ifc');

    await expect(convertCommand([src, ...schemaArgs, '--out', out])).rejects.toThrow('process.exit(1)');
    expect(stderrBuf).toContain(`exceeds limit of ${AGS4_MAX_BYTES} bytes`);
    expect(stderrBuf).not.toContain('Loading');
    await expect(stat(out)).rejects.toThrow();
  });

  it('escapes terminal control characters in CLI warnings and CRS stderr output', async () => {
    stubIoAndExit();
    const injected = [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL","LOCA_GREF"',
      '"UNIT","","m","m","m",""',
      '"TYPE","ID","2DP","2DP","2DP","X"',
      '"DATA","BH\u001b[31m1","10","20","","EPSG:27700"',
    ].join('\n');
    const { dir, src } = await makeAgsInput('ctrl.ags', injected);
    const out = join(dir, 'ctrl.ifc');
    await convertCommand([src, '--out', out]);
    expect(stderrBuf).not.toContain('\u001b');
    expect(stderrBuf).toContain('\\x1b[31m');
  });
});
