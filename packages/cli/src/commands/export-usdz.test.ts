/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readUsdzArchive } from '@ifc-lite/export';
import { exportCommand } from './export.js';
import { parseUsdzCliOptions } from './export-usdz.js';

const WASM_PATH = fileURLToPath(new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const WALL_IFC = fileURLToPath(
  new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url),
);

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildStoreZip(name: string, data: Uint8Array): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  const crc = crc32(data);
  const lfh = new Uint8Array(30 + nameBytes.length);
  const lv = new DataView(lfh.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint32(14, crc, true);
  lv.setUint32(18, data.length, true);
  lv.setUint32(22, data.length, true);
  lv.setUint16(26, nameBytes.length, true);
  lfh.set(nameBytes, 30);

  const cdh = new Uint8Array(46 + nameBytes.length);
  const cv = new DataView(cdh.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint32(16, crc, true);
  cv.setUint32(20, data.length, true);
  cv.setUint32(24, data.length, true);
  cv.setUint16(28, nameBytes.length, true);
  cdh.set(nameBytes, 46);

  const cdOffset = lfh.length + data.length;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, cdh.length, true);
  ev.setUint32(16, cdOffset, true);

  const out = new Uint8Array(cdOffset + cdh.length + eocd.length);
  out.set(lfh, 0);
  out.set(data, lfh.length);
  out.set(cdh, cdOffset);
  out.set(eocd, cdOffset + cdh.length);
  return out;
}

describe('CLI export --format usdz', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'ifc-lite-usdz-cli-'));
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it('parses USDZ CLI options and refuses invalid --units or --up-axis', () => {
    expect(parseUsdzCliOptions(['--units', 'meters', '--up-axis', 'Y', '--no-center'])).toEqual({
      units: 'meters',
      upAxis: 'Y',
      centerAtOrigin: false,
      includeTextures: true,
    });
    expect(parseUsdzCliOptions(['--no-textures'])).toEqual({
      units: undefined,
      upAxis: undefined,
      centerAtOrigin: true,
      includeTextures: false,
    });

    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      expect(() => parseUsdzCliOptions(['--units', 'feet'])).toThrow('exit');
      expect(stderr.mock.calls.flat().join('')).toContain('Invalid --units');
      expect(() => parseUsdzCliOptions(['--up-axis', 'X'])).toThrow('exit');
      expect(stderr.mock.calls.flat().join('')).toContain('Invalid --up-axis');
    } finally {
      exit.mockRestore();
      stderr.mockRestore();
    }
  });

  it.skipIf(!existsSync(WASM_PATH))('writes uncompressed 64-byte-aligned Y-up USDZ files from .ifc and .ifczip', async () => {
    const out = join(tmp, 'model.usdz');
    await exportCommand([WALL_IFC, '--format', 'usdz', '--units', 'centimeters', '--out', out]);

    const bytes = new Uint8Array(await readFile(out));
    const { report } = readUsdzArchive(bytes);
    expect(report.valid).toBe(true);
    expect(report.upAxis).toBe('Y');
    expect(report.metersPerUnit).toBe(0.01);
    expect(report.entries.every((e) => e.aligned64 && e.compressionMethod === 0)).toBe(true);

    const zipIn = join(tmp, 'hello-wall.ifczip');
    const wallBytes = new Uint8Array(await readFile(WALL_IFC));
    await writeFile(zipIn, buildStoreZip('hello-wall.ifc', wallBytes));
    const zipUsdzOut = join(tmp, 'from-zip.usdz');
    await exportCommand([zipIn, '--format', 'usdz', '--out', zipUsdzOut]);
    const zipReport = readUsdzArchive(new Uint8Array(await readFile(zipUsdzOut))).report;
    expect(zipReport.valid).toBe(true);
    expect(zipReport.upAxis).toBe('Y');
  });
});
