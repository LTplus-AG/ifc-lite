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
import { createHeadlessContext } from '../loader.js';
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

function buildMultiStoreZip(entries: ReadonlyArray<readonly [string, Uint8Array]>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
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
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);

    localParts.push(lfh, data);
    cdParts.push(cdh);
    offset += lfh.length + data.length;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + eocd.length);
  let pos = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function buildStoreZip(name: string, data: Uint8Array): Uint8Array {
  return buildMultiStoreZip([[name, data]]);
}

const MINIMAL_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
  0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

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

  it.skipIf(!existsSync(WASM_PATH))('retains sibling .ifczip textures for headless bim.export.usdz() (r5057758270)', async () => {
    const texturedIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('textured.ifc','2026-12-26T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjTex00000000000001',$,'P',$,$,$,$,(#10),#15);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#15=IFCUNITASSIGNMENT((#16));
#16=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCSITE('0SiteTex00000000000001',$,'S',$,$,#21,$,$,.ELEMENT.,$,$,$,$,$);
#21=IFCLOCALPLACEMENT($,#11);
#22=IFCRELAGGREGATES('0AggS00000000000000001',$,$,$,#1,(#20));
#25=IFCBUILDING('0BldgTex00000000000001',$,'B',$,$,#26,$,$,.ELEMENT.,$,$,$);
#26=IFCLOCALPLACEMENT(#21,#11);
#27=IFCRELAGGREGATES('0AggB00000000000000001',$,$,$,#20,(#25));
#30=IFCBUILDINGSTOREY('0StorTex00000000000001',$,'F',$,$,#31,$,$,.ELEMENT.,0.);
#31=IFCLOCALPLACEMENT(#26,#11);
#32=IFCRELAGGREGATES('0AggF00000000000000001',$,$,$,#25,(#30));
#40=IFCWALL('0WallTex00000000000001',$,'W',$,$,#41,#45,$,.STANDARD.);
#41=IFCLOCALPLACEMENT(#31,#11);
#45=IFCPRODUCTDEFINITIONSHAPE($,$,(#46));
#46=IFCSHAPEREPRESENTATION(#10,'Body','Tessellation',(#50));
#50=IFCTRIANGULATEDFACESET(#51,$,.T.,((1,2,3),(1,3,4)),$);
#51=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(2.,0.,2.),(0.,0.,2.)));
#52=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(1.,1.),(0.,1.)));
#53=IFCINDEXEDTRIANGLETEXTUREMAP((#62),#50,#52,((1,2,3),(1,3,4)));
#60=IFCSTYLEDITEM(#50,(#61),$);
#61=IFCSURFACESTYLE('Wood',.BOTH.,(#63,#64));
#62=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,$,'Textures/Wood.PNG');
#63=IFCSURFACESTYLERENDERING(#65,0.,$,$,$,$,$,$,.NOTDEFINED.);
#64=IFCSURFACESTYLEWITHTEXTURES((#62));
#65=IFCCOLOURRGB($,1.,1.,1.);
#90=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont00000000000000001',$,$,$,(#40),#30);
ENDSEC;
END-ISO-10303-21;
`;
    const zipIn = join(tmp, 'textured.ifczip');
    await writeFile(
      zipIn,
      buildMultiStoreZip([
        ['nested/textured.ifc', new TextEncoder().encode(texturedIfc)],
        ['nested/Textures/Wood.PNG', MINIMAL_PNG],
      ]),
    );
    const { bim } = await createHeadlessContext(zipIn);
    const usdzBytes = await bim.export.usdz();
    const { report, entries } = readUsdzArchive(usdzBytes);
    expect(report.valid).toBe(true);
    const pngEntry = entries.find((e) => e.name.endsWith('.png'));
    expect(pngEntry).toBeDefined();
    expect(Array.from(pngEntry!.data)).toEqual(Array.from(MINIMAL_PNG));
  });
});
