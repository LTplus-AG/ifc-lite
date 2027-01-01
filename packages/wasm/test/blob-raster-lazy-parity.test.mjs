/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-format bit-exact pixel parity between the built-in Rust raster decoder
 * (`pkg-core`) and the core + lazy `pkg-extras` bridge (`pkg`). Also covers
 * hostile headers, truncated streams, malformed STEP binaries, CMYK refusal,
 * EXIF-tagged JPEG invariance, and late mixed-case `ifcBlobTexture` records.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
const pkgJs = join(packageDir, 'pkg', 'ifc-lite.js');
const pkgWasm = join(packageDir, 'pkg', 'ifc-lite_bg.wasm');
const coreJs = join(packageDir, 'pkg-core', 'ifc-lite.js');
const coreWasm = join(packageDir, 'pkg-core', 'ifc-lite_bg.wasm');
const extrasWasm = join(packageDir, 'pkg-extras', 'ifc-lite-extras_bg.wasm');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const body = Buffer.concat([tag, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function makePng(width, height, bitDepth, colorType, rawRows, { interlace = 0, extraChunks = [] } = {}) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = interlace;
  const idat = deflateSync(Buffer.concat(rawRows));
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    ...extraChunks,
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function adam7Rows(width, height, pixelsRgba) {
  const passes = [
    [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
    [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
  ];
  const rows = [];
  for (const [x0, y0, dx, dy] of passes) {
    if (x0 >= width || y0 >= height) continue;
    for (let y = y0; y < height; y += dy) {
      const row = [0];
      for (let x = x0; x < width; x += dx) {
        const i = (y * width + x) * 4;
        row.push(pixelsRgba[i], pixelsRgba[i + 1], pixelsRgba[i + 2], pixelsRgba[i + 3]);
      }
      rows.push(Buffer.from(row));
    }
  }
  return rows;
}

/** Minimal valid grey JPEG using DC=0, EOB=0 Huffman tables (exact structure as `raster_size_tests.rs`). */
function makeGreyJpeg(width, height, { progressive = false, scan = null, exifOrientation = null } = {}) {
  const parts = [[0xff, 0xd8]];
  if (exifOrientation !== null) {
    // Little-endian TIFF header inside APP1 Exif segment with Orientation tag (0x0112).
    const app1 = [
      0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
      0x01, 0x00,
      0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00,
      exifOrientation & 0xff, (exifOrientation >>> 8) & 0xff, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
    ];
    const len = app1.length + 2;
    parts.push([0xff, 0xe1, (len >>> 8) & 0xff, len & 0xff, ...app1]);
  }
  parts.push([0xff, 0xdb, 0, 67, 0, ...new Array(64).fill(1)]);
  parts.push([
    0xff, progressive ? 0xc2 : 0xc0, 0, 11, 8,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    1, 1, 0x11, 0,
  ]);
  for (const table of [0x00, 0x10]) {
    parts.push([0xff, 0xc4, 0, 20, table, 1, ...new Array(16).fill(0)]);
  }
  parts.push([0xff, 0xda, 0, 8, 1, 1, 0, 0, progressive ? 0 : 63, 0]);
  const blocks = Math.ceil(width / 8) * Math.ceil(height / 8);
  const scanBytes = scan ?? new Array(Math.ceil((blocks * (progressive ? 1 : 2)) / 8)).fill(0);
  parts.push(scanBytes);
  parts.push([0xff, 0xd9]);
  return Buffer.from(parts.flat());
}

/** Minimal valid 3-component (RGB24/YCbCr) or 4-component (CMYK) baseline JPEG. */
function makeMultiComponentJpeg(width, height, components) {
  const sofLen = 8 + components * 3;
  const sosLen = 6 + components * 2;
  const compDefs = [];
  const sosDefs = [];
  for (let c = 1; c <= components; c++) {
    compDefs.push(c, 0x11, 0);
    sosDefs.push(c, 0x00);
  }
  const blocks = Math.ceil(width / 8) * Math.ceil(height / 8);
  const scan = new Array(Math.ceil((blocks * components * 2) / 8)).fill(0);
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xdb, 0, 67, 0, ...new Array(64).fill(1),
    0xff, 0xc0, (sofLen >>> 8) & 0xff, sofLen & 0xff, 8,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    components, ...compDefs,
    0xff, 0xc4, 0, 20, 0x00, 1, ...new Array(16).fill(0),
    0xff, 0xc4, 0, 20, 0x10, 1, ...new Array(16).fill(0),
    0xff, 0xda, (sosLen >>> 8) & 0xff, sosLen & 0xff, components, ...sosDefs, 0, 63, 0,
    ...scan,
    0xff, 0xd9,
  ]);
}

function toStepBinary(bytes) {
  return `"0${Buffer.from(bytes).toString('hex').toUpperCase()}"`;
}

function buildIfcWithBlob(binaryLiteral, { keyword = 'IFCBLOBTEXTURE', late = false } = {}) {
  const blobLine = `#20=${keyword}(.T.,.F.,$,$,$,'PNG',${binaryLiteral});`;
  const mapLine = `#22=IFCINDEXEDTRIANGLETEXTUREMAP((#20),#14,#21,$);`;
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('blob raster parity'),'2;1');
FILE_NAME('blob.ifc','2027-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCBUILDINGELEMENTPROXY('1ProxyBlobTexture0000',$,'Textured',$,$,#11,#12,$,$);
#11=IFCLOCALPLACEMENT($,#5);
#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#13=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#14));
#14=IFCTRIANGULATEDFACESET(#15,$,.T.,((1,2,3),(1,2,4),(1,4,3),(2,3,4)),$);
#15=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.)));
${late ? '' : `${blobLine}\n`}#21=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.),(1.,1.)));
${mapLine}
#23=IFCSTYLEDITEM(#14,(#24),$);
#24=IFCSURFACESTYLE('Tex',.BOTH.,(#25,#26));
#25=IFCSURFACESTYLERENDERING(#27,0.,$,$,$,$,$,$,.NOTDEFINED.);
#26=IFCSURFACESTYLEWITHTEXTURES((#20));
#27=IFCCOLOURRGB($,0.5,0.4,0.3);
${late ? `${blobLine}\n` : ''}ENDSEC;
END-ISO-10303-21;
`;
}

function runOnApi(api, ifcText) {
  const bytes = new TextEncoder().encode(ifcText);
  const pre = api.buildPrePassOnce(bytes);
  const col = api.processGeometryBatch(
    bytes, pre.jobs, pre.unitScale,
    pre.rtcOffset[0], pre.rtcOffset[1], pre.rtcOffset[2], pre.needsShift,
    pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
  );
  try {
    let mesh = null;
    for (let i = 0; i < col.length; i++) {
      const m = col.get(i);
      try {
        if (m && m.expressId === 10) {
          mesh = {
            hasTexture: Boolean(m.hasTexture),
            width: m.hasTexture ? m.textureWidth : 0,
            height: m.hasTexture ? m.textureHeight : 0,
            rgba: m.hasTexture ? Uint8Array.from(m.textureRgba) : new Uint8Array(0),
            tris: m.triangleCount,
            verts: m.vertexCount,
          };
        }
      } finally {
        m.free();
      }
    }
    return { mesh, hasBlobTexture: Boolean(pre.hasBlobTexture) };
  } finally {
    col.free();
    api.clearPrePassCache?.();
  }
}

const sampleRgba = [
  255, 0, 0, 255,    0, 255, 0, 128,
  0, 0, 255, 0,      255, 255, 0, 200,
];
const adam7Pixels = new Uint8Array(4 * 4 * 4);
for (let i = 0; i < 16; i++) {
  adam7Pixels[i * 4] = (i * 17) & 0xff;
  adam7Pixels[i * 4 + 1] = (255 - i * 13) & 0xff;
  adam7Pixels[i * 4 + 2] = (i * 29) & 0xff;
  adam7Pixels[i * 4 + 3] = i % 2 === 0 ? 255 : 96;
}

const CASES = [
  { name: 'png-rgba-alpha', expectTexture: true, bin: toStepBinary(makePng(2, 2, 8, 6, [Buffer.from([0, ...sampleRgba.slice(0, 8)]), Buffer.from([0, ...sampleRgba.slice(8)])])) },
  { name: 'png-rgb', expectTexture: true, bin: toStepBinary(makePng(2, 1, 8, 2, [Buffer.from([0, 10, 20, 30, 200, 150, 100])])) },
  { name: 'png-greyscale', expectTexture: true, bin: toStepBinary(makePng(2, 1, 8, 0, [Buffer.from([0, 42, 210])])) },
  { name: 'png-greyscale-alpha', expectTexture: true, bin: toStepBinary(makePng(2, 1, 8, 4, [Buffer.from([0, 42, 128, 210, 255])])) },
  {
    name: 'png-palette-trns',
    expectTexture: true,
    bin: toStepBinary(makePng(2, 1, 8, 3, [Buffer.from([0, 0, 1])], {
      extraChunks: [
        pngChunk('PLTE', Buffer.from([255, 0, 0, 0, 200, 50])),
        pngChunk('tRNS', Buffer.from([64, 255])),
      ],
    })),
  },
  {
    name: 'png-16bit-rgba',
    expectTexture: true,
    bin: toStepBinary(makePng(2, 1, 16, 6, [Buffer.from([0, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0xff, 0x00, 0x80, 0x00, 0x40, 0x00, 0xc0, 0x00])])),
  },
  {
    name: 'png-adam7-interlaced',
    expectTexture: true,
    bin: toStepBinary(makePng(4, 4, 8, 6, adam7Rows(4, 4, adam7Pixels), { interlace: 1 })),
  },
  { name: 'jpeg-grey-baseline', expectTexture: true, bin: toStepBinary(makeGreyJpeg(8, 8)) },
  { name: 'jpeg-grey-progressive', expectTexture: true, bin: toStepBinary(makeGreyJpeg(8, 8, { progressive: true })) },
  { name: 'jpeg-rgb24-baseline', expectTexture: true, bin: toStepBinary(makeMultiComponentJpeg(8, 8, 3)) },
  { name: 'jpeg-cmyk-refused', expectTexture: false, bin: toStepBinary(makeMultiComponentJpeg(8, 8, 4)) },
  { name: 'jpeg-exif-rotated-parity', expectTexture: true, bin: toStepBinary(makeGreyJpeg(16, 8, { exifOrientation: 6 })) },
  { name: 'png-truncated', expectTexture: false, bin: toStepBinary(makePng(2, 2, 8, 6, [Buffer.from([0, ...sampleRgba.slice(0, 8)]), Buffer.from([0, ...sampleRgba.slice(8)])]).subarray(0, 24)) },
  { name: 'jpeg-truncated', expectTexture: false, bin: toStepBinary(makeGreyJpeg(8, 8).subarray(0, 40)) },
  { name: 'png-oversized-header', expectTexture: false, bin: toStepBinary(makePng(16385, 1, 8, 0, [Buffer.alloc(16386)])) },
  { name: 'jpeg-data-cannot-hold-pixels', expectTexture: false, bin: toStepBinary(makeGreyJpeg(2048, 2048, { scan: [0] })) },
  { name: 'step-binary-malformed', expectTexture: false, bin: '"1FF"' },
  { name: 'late-lowercase-blob', expectTexture: true, keyword: 'ifcBlobTexture', late: true, bin: toStepBinary(makePng(2, 1, 8, 6, [Buffer.from([0, ...sampleRgba.slice(0, 8)])])) },
];

describe('IfcBlobTexture lazy pkg-extras pixel parity vs built-in Rust decoder', () => {
  it('matches width, height, and every RGBA byte across all formats and edge cases', async (t) => {
    if (![pkgJs, pkgWasm, coreJs, coreWasm, extrasWasm].every((p) => existsSync(p))) {
      t.skip('wasm bundles not built — run `BUILD_CORE=1 bash scripts/build-wasm.sh`');
      return;
    }
    const lazyMod = await import(`${pathToFileURL(pkgJs).href}?parity=${Date.now()}`);
    const builtinMod = await import(`${pathToFileURL(coreJs).href}?parity=${Date.now()}`);
    lazyMod.initSync({ module: readFileSync(pkgWasm) });
    builtinMod.initSync({ module: readFileSync(coreWasm) });
    const lazyApi = new lazyMod.IfcAPI();
    const builtinApi = new builtinMod.IfcAPI();
    try {
      for (const c of CASES) {
        const ifc = buildIfcWithBlob(c.bin, { keyword: c.keyword, late: c.late });
        const expected = runOnApi(builtinApi, ifc);
        const actual = runOnApi(lazyApi, ifc);
        assert.ok(actual.hasBlobTexture, `${c.name}: prepass must flag hasBlobTexture`);
        assert.ok(expected.mesh && actual.mesh, `${c.name}: proxy mesh must still emit`);
        assert.equal(actual.mesh.tris, expected.mesh.tris, `${c.name}: triangle count parity`);
        assert.equal(actual.mesh.verts, expected.mesh.verts, `${c.name}: vertex count parity`);
        assert.equal(actual.mesh.hasTexture, c.expectTexture, `${c.name}: expected hasTexture=${c.expectTexture}`);
        assert.equal(actual.mesh.hasTexture, expected.mesh.hasTexture, `${c.name}: hasTexture parity`);
        assert.equal(actual.mesh.width, expected.mesh.width, `${c.name}: width parity`);
        assert.equal(actual.mesh.height, expected.mesh.height, `${c.name}: height parity`);
        assert.deepEqual(actual.mesh.rgba, expected.mesh.rgba, `${c.name}: exact RGBA byte parity`);
      }
      // Deflate-bomb PNG header claiming 2048x2048 with only 1 row of data.
      const singleRow = makePng(8, 1, 1, 0, [Buffer.from([0, 0])]);
      const bomb = Buffer.from(singleRow);
      bomb.writeUInt32BE(2048, 16);
      bomb.writeUInt32BE(2048, 20);
      bomb.writeUInt32BE(crc32(bomb.subarray(12, 29)), 29);
      const bombIfc = buildIfcWithBlob(toStepBinary(bomb));
      assert.equal(runOnApi(builtinApi, bombIfc).mesh.hasTexture, false);
      assert.equal(runOnApi(lazyApi, bombIfc).mesh.hasTexture, false);
    } finally {
      lazyApi.free?.();
      builtinApi.free?.();
    }
  });
});
