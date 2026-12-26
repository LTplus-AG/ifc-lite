/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encodeRgbaToPng, readUsdzArchive } from '@ifc-lite/export';
import { fullScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { loadIfcModel } from '../loader.js';
import { validateInput } from '../validate.js';
import { exportTools } from './export.js';

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildStoreZip(entries: ReadonlyArray<{ name: string; data: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder();
  const prep = entries.map((e) => ({ name: enc.encode(e.name), data: e.data, crc: crc32(e.data), off: 0 }));
  let off = 0;
  for (const p of prep) { p.off = off; off += 30 + p.name.length + p.data.byteLength; }
  const cdOff = off;
  let cdSize = 0;
  for (const p of prep) cdSize += 46 + p.name.length;
  const out = new Uint8Array(cdOff + cdSize + 22);
  const v = new DataView(out.buffer);
  for (const p of prep) {
    v.setUint32(p.off, 0x04034b50, true); v.setUint16(p.off + 4, 20, true);
    v.setUint32(p.off + 14, p.crc, true); v.setUint32(p.off + 18, p.data.byteLength, true); v.setUint32(p.off + 22, p.data.byteLength, true);
    v.setUint16(p.off + 26, p.name.length, true);
    out.set(p.name, p.off + 30); out.set(p.data, p.off + 30 + p.name.length);
  }
  let pos = cdOff;
  for (const p of prep) {
    v.setUint32(pos, 0x02014b50, true); v.setUint16(pos + 4, 20, true); v.setUint16(pos + 6, 20, true);
    v.setUint32(pos + 16, p.crc, true); v.setUint32(pos + 20, p.data.byteLength, true); v.setUint32(pos + 24, p.data.byteLength, true);
    v.setUint16(pos + 28, p.name.length, true); v.setUint32(pos + 42, p.off, true);
    out.set(p.name, pos + 46); pos += 46 + p.name.length;
  }
  v.setUint32(pos, 0x06054b50, true); v.setUint16(pos + 8, prep.length, true); v.setUint16(pos + 10, prep.length, true);
  v.setUint32(pos + 12, cdSize, true); v.setUint32(pos + 16, cdOff, true);
  return out;
}

const wasm = new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const wall = fileURLToPath(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));

let root: string;
let ctx: ToolContext;

beforeAll(async () => {
  if (!existsSync(wasm)) return;
  const runtime = await import('@ifc-lite/wasm');
  runtime.initSync({ module: readFileSync(wasm) });
});

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-usdz-')));
  ctx = {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [root] },
  };
});

afterEach(async () => {
  for (const model of ctx.registry.list()) model.backend.dispose();
  await rm(root, { recursive: true, force: true });
});

describe('MCP export_usdz tool', () => {
  it('validates input schema and rejects invalid options cleanly', () => {
    const usdzTool = exportTools.find((t) => t.name === 'export_usdz')!;
    expect(usdzTool).toBeDefined();

    expect(validateInput(usdzTool.inputSchema, { file_path: 'out.usdz', units: 'centimeters', up_axis: 'Y' }).valid).toBe(true);
    expect(validateInput(usdzTool.inputSchema, { file_path: 'out.usdz', units: 'feet' }).valid).toBe(false);
    expect(validateInput(usdzTool.inputSchema, { file_path: 'out.usdz', up_axis: 'X' }).valid).toBe(false);
  });

  it.skipIf(!existsSync(wasm))('exports a phone-ready 64-byte-aligned USDZ archive', async () => {
    ctx.registry.add(await loadIfcModel(wall));
    const tool = exportTools.find((t) => t.name === 'export_usdz')!;
    const filePath = join(root, 'wall.usdz');
    const res = await tool.handler({ file_path: filePath, units: 'centimeters', up_axis: 'Y' }, ctx);

    const bytes = new Uint8Array(await readFile(filePath));
    expect(res.structuredContent).toMatchObject({
      filePath,
      bytes: bytes.byteLength,
      units: 'centimeters',
      metersPerUnit: 0.01,
      upAxis: 'Y',
    });

    const { report } = readUsdzArchive(bytes);
    expect(report.valid).toBe(true);
    expect(report.upAxis).toBe('Y');
    expect(report.metersPerUnit).toBe(0.01);
    expect(report.entries.every((e) => e.aligned64 && e.compressionMethod === 0)).toBe(true);
  });

  it('refuses export_usdz when a loaded .ifczip path is replaced with a symlink outside allowed roots (r5057495178)', async () => {
    const outsideDir = await realpath(await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-usdz-outside-')));
    try {
      const sampleIfc = readFileSync(wall);
      const inRootZip = join(root, 'model.ifczip');
      const outsideZip = join(outsideDir, 'secret.ifczip');
      const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      await writeFile(inRootZip, buildStoreZip([{ name: 'model.ifc', data: sampleIfc }]));
      await writeFile(outsideZip, buildStoreZip([{ name: 'model.ifc', data: sampleIfc }, { name: 'secret.png', data: fakePng }]));

      ctx.registry.add(await loadIfcModel(inRootZip, { allowedPaths: [root] }));
      // Replace the loaded .ifczip on disk with a symlink pointing outside allowedPaths.
      await unlink(inRootZip);
      await symlink(outsideZip, inRootZip);

      const tool = exportTools.find((t) => t.name === 'export_usdz')!;
      const outPath = join(root, 'out.usdz');
      await expect(tool.handler({ file_path: outPath }, ctx)).rejects.toMatchObject({
        code: ToolErrorCode.PERMISSION_DENIED,
      } satisfies Partial<ToolExecutionError>);
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it.each(['missing', 'replaced'])('refuses a %s source archive without disclosing its path', async (change) => {
    const path = join(root, 'source.ifczip');
    const bytes = buildStoreZip([{ name: 'model.ifc', data: readFileSync(wall) }]);
    await writeFile(path, bytes);
    ctx.registry.add(await loadIfcModel(path, { allowedPaths: [root] }));
    await rename(path, path + '.original');
    if (change === 'replaced') await writeFile(path, bytes);

    const tool = exportTools.find((t) => t.name === 'export_usdz')!;
    const output = join(root, 'out.usdz');
    await expect(tool.handler({ file_path: output }, ctx)).rejects.toMatchObject({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: 'Cannot re-read the original model archive.',
    });
    expect(existsSync(output)).toBe(false);
  });

  it.skipIf(!existsSync(wasm))('prefers model-relative archive textures over root collisions in MCP export_usdz regardless of ZIP order', async () => {
    const nestedPng = encodeRgbaToPng(new Uint8Array([255, 0, 0, 255]), 1, 1);
    const rootPng = encodeRgbaToPng(new Uint8Array([0, 255, 0, 255, 0, 0, 255, 255]), 2, 1);
    const ifcBytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('nested.ifc','2026-12-26T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjMcp00000000000001',$,'P',$,$,$,$,(#10),#15);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#15=IFCUNITASSIGNMENT((#16));
#16=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCSITE('0SiteMcp00000000000001',$,'S',$,$,#21,$,$,.ELEMENT.,$,$,$,$,$);
#21=IFCLOCALPLACEMENT($,#11);
#22=IFCRELAGGREGATES('0AggS00000000000000001',$,$,$,#1,(#20));
#25=IFCBUILDING('0BldgMcp00000000000001',$,'B',$,$,#26,$,$,.ELEMENT.,$,$,$);
#26=IFCLOCALPLACEMENT(#21,#11);
#27=IFCRELAGGREGATES('0AggB00000000000000001',$,$,$,#20,(#25));
#30=IFCBUILDINGSTOREY('0StorMcp00000000000001',$,'F',$,$,#31,$,$,.ELEMENT.,0.);
#31=IFCLOCALPLACEMENT(#26,#11);
#32=IFCRELAGGREGATES('0AggF00000000000000001',$,$,$,#25,(#30));
#40=IFCWALL('0WallMcp00000000000001',$,'W',$,$,#41,#45,$,.STANDARD.);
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
`);
    const tool = exportTools.find((t) => t.name === 'export_usdz')!;
    const orders = [
      [{ name: 'Textures/Wood.PNG', data: rootPng }, { name: 'nested/m.ifc', data: ifcBytes }, { name: 'nested/Textures/Wood.PNG', data: nestedPng }],
      [{ name: 'nested/Textures/Wood.PNG', data: nestedPng }, { name: 'nested/m.ifc', data: ifcBytes }, { name: 'Textures/Wood.PNG', data: rootPng }],
    ];
    for (let i = 0; i < orders.length; i++) {
      const zipPath = join(root, `dup-${i}.ifczip`);
      const outPath = join(root, `dup-${i}.usdz`);
      await writeFile(zipPath, buildStoreZip(orders[i]));
      const loaded = await loadIfcModel(zipPath, { allowedPaths: [root] });
      ctx.registry.add(loaded);
      await tool.handler({ model_id: loaded.id, file_path: outPath }, ctx);
      const pngEntry = readUsdzArchive(new Uint8Array(await readFile(outPath))).entries.find((e) => e.name.endsWith('.png'));
      expect(pngEntry).toBeDefined();
      expect(Array.from(pngEntry!.data)).toEqual(Array.from(nestedPng));
    }
  });
});
