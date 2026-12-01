/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite export --format geoparquet` end to end through the REAL export
 * wasm, read back with an independent Parquet reader (parquet-wasm). The
 * footprint geometry and georeferencing are pinned by the Rust tests
 * (`rust/export/src/parquet_bos_footprints_tests.rs`); this pins that the CLI
 * writes a GeoParquet file and reports its CRS or why it has none.
 */

import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { tableFromIPC, type Table } from 'apache-arrow';
import { readParquet } from 'parquet-wasm/node';
import { exportCommand } from './export.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLES = join(__dirname, '../../../../apps/viewer/public/samples');
// buildingSMART sample house: IfcMapConversion to EPSG:32760.
const GEOREFERENCED = join(SAMPLES, 'building-architecture.ifc');
// One wall, no map conversion.
const LOCAL = join(SAMPLES, 'hello-wall.ifc');

let tmp: string;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'ifc-lite-cli-geoparquet-'));
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const outFile = () => join(tmp, `${Math.random().toString(36).slice(2)}.parquet`);

/** Run the export; `exited` is true when it called `fatal()`. */
async function run(args: string[]): Promise<{ stderr: string; exited: boolean }> {
  const writes: string[] = [];
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    writes.push(String(chunk));
    return true;
  });
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
  let exited = false;
  try {
    await exportCommand(args);
  } catch (err) {
    if (!(err instanceof Error && err.message === 'exit')) throw err;
    exited = true;
  } finally {
    stderr.mockRestore();
    exit.mockRestore();
  }
  return { stderr: writes.join(''), exited };
}

function read(bytes: Uint8Array): Table {
  return tableFromIPC(readParquet(bytes).intoIPCStream());
}

/** The non-null `Footprint` values; each must be ISO WKB (little endian) Polygon or MultiPolygon. */
function footprints(table: Table): Uint8Array[] {
  const column = table.getChild('Footprint');
  expect(column).not.toBeNull();
  const values = column!.toArray().filter((v: Uint8Array | null): v is Uint8Array => v != null);
  for (const wkb of values) {
    expect(wkb[0]).toBe(1);
    expect([3, 6]).toContain(new DataView(wkb.buffer, wkb.byteOffset).getUint32(1, true));
  }
  return values;
}

describe('export --format geoparquet', () => {
  it('writes GeoParquet 1.1 in map coordinates for a georeferenced model', { timeout: 60_000 }, async () => {
    const out = outFile();
    const { stderr, exited } = await run([GEOREFERENCED, '--format', 'geoparquet', '--out', out]);
    expect(exited).toBe(false);
    const table = read(new Uint8Array(await readFile(out)));
    const geo = JSON.parse(table.schema.metadata.get('geo') ?? 'null');
    expect(geo.version).toBe('1.1.0');
    expect(geo.primary_column).toBe('Footprint');
    expect(geo.columns.Footprint.encoding).toBe('WKB');
    const shapes = footprints(table);
    expect(shapes.length).toBeGreaterThan(0);
    expect(stderr).toContain(`GeoParquet: ${shapes.length} footprint(s)`);
    expect(stderr).toContain('EPSG:32760');
    expect(stderr).not.toContain('Warning:');
    // Map coordinates: UTM eastings are six digits, IFC world metres are not.
    const xmin = table.getChild('FootprintBbox')!.toArray().find((b: { xmin: number } | null) => b != null)!.xmin;
    expect(xmin).toBeGreaterThan(100_000);
  });

  it('writes IFC world coordinates and warns when the model is not georeferenced', { timeout: 60_000 }, async () => {
    const out = outFile();
    const { stderr, exited } = await run([LOCAL, '--format', 'geoparquet', '--out', out]);
    expect(exited).toBe(false);
    expect(footprints(read(new Uint8Array(await readFile(out)))).length).toBeGreaterThan(0);
    expect(stderr).toMatch(/Warning: .+/);
    expect(stderr).toContain('IFC world coordinates (no CRS)');
  });

  it('notes that the entity filters do not apply', { timeout: 60_000 }, async () => {
    const { stderr, exited } = await run([LOCAL, '--format', 'geoparquet', '--type', 'IfcDoor', '--out', outFile()]);
    expect(exited).toBe(false);
    expect(stderr).toContain('do not apply to GEOPARQUET');
  });

  it('requires --out before loading the model', async () => {
    // A missing input file proves the check runs first: loading would fail differently.
    const missing = join(tmp, 'does-not-exist.ifc');
    const { stderr, exited } = await run([missing, '--format', 'geoparquet']);
    expect(exited).toBe(true);
    expect(stderr).toContain('--out is required for GeoParquet export');
    const flagAsPath = await run([missing, '--format', 'geoparquet', '--out', '--type']);
    expect(flagAsPath.exited).toBe(true);
    expect(flagAsPath.stderr).toContain('--out needs a file path');
  });

  it('refuses a model without placed geometry and writes no file', { timeout: 60_000 }, async () => {
    const ifc = join(tmp, 'no-geometry.ifc');
    await writeFile(ifc, [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('','',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);",
      "#2=IFCWALL('1YvctVUKr0kugbFTf53O9L',$,'W',$,$,$,$,$,$);",
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n'));
    const out = outFile();
    const { stderr, exited } = await run([ifc, '--format', 'geoparquet', '--out', out]);
    expect(exited).toBe(true);
    expect(stderr).toContain('GeoParquet export produced 0 footprints');
    await expect(access(out)).rejects.toThrow();
  });
});
