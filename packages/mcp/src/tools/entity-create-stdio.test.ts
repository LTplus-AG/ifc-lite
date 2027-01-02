/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * End-to-end stdio JSON-RPC test for `entity_create` validation (#16210 Repair 1).
 *
 * Uses `createMCPServer` over `StdioTransport` newline-delimited JSON-RPC
 * framing (no built `dist/cli.js` required, keeping revert-oracle runs live
 * against source) with an IFC4X3_ADD2 model in metres. Verifies:
 *   - invalid inputs (`"DIFFERENCE"`, `"AREA"`, nested `IfcPolyline`, radius `-1`,
 *     unresolved `#99999`, unknown `IfcWallx`) are refused with `INVALID_INPUT`
 *     before saving;
 *   - a 4 × 3 × 2.5 m rectangular extrusion cut by a radius 0.5 m circular
 *     extrusion from z = -0.5 to 3.0 m succeeds with `.DIFFERENCE.` and `.AREA.`,
 *     persists `.DIFFERENCE.` (never `'DIFFERENCE'`), reloads cleanly, and
 *     measures ~28.0465 m³ when the WASM geometry runtime is available.
 */

import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { createMCPServer, DEFAULT_CONFIG, SILENT_LOGGER, StdioTransport } from '../index.js';
import { fullScope } from '../auth/scope.js';

const BASE_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('base.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0PROJ00000000000000001',$,'CutProxyProject',$,$,$,$,(#2),#5);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCUNITASSIGNMENT((#6,#7,#8));
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#8=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#9=IFCDIRECTION((0.,0.,1.));
#10=IFCAXIS2PLACEMENT3D(#4,$,$);
ENDSEC;
END-ISO-10303-21;
`;

interface RpcResponse {
  id?: number;
  result?: {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
  };
  error?: { code: number; message: string };
}

const wasmPath = new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const wasmAvailable = existsSync(wasmPath);

function computeMeshVolume(meshes: readonly MeshData[], expressId: number): { volume: number; triangles: number } {
  let signed6 = 0;
  let triangles = 0;
  for (const mesh of meshes) {
    if (mesh.expressId !== expressId) continue;
    const p = mesh.positions;
    const idx = mesh.indices;
    triangles += idx.length / 3;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] * 3;
      const b = idx[i + 1] * 3;
      const c = idx[i + 2] * 3;
      const ax = p[a], ay = p[a + 1], az = p[a + 2];
      const bx = p[b], by = p[b + 1], bz = p[b + 2];
      const cx = p[c], cy = p[c + 1], cz = p[c + 2];
      signed6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }
  }
  return { volume: Math.abs(signed6) / 6, triangles };
}

class StdioHarness {
  private readonly stdin = new PassThrough();
  private readonly stdout = new PassThrough();
  private readonly transport = new StdioTransport({
    stdin: this.stdin,
    stdout: this.stdout,
    stderr: new PassThrough(),
  });
  private buffer = '';
  private nextId = 1;
  private readonly replies = new Map<number, RpcResponse>();
  private readonly waiters = new Map<number, (msg: RpcResponse) => void>();

  constructor(private readonly allowedDir: string) {
    this.stdout.setEncoding('utf8');
    this.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let nl = this.buffer.indexOf('\n');
      while (nl !== -1) {
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 1);
        if (line.length > 0) {
          const parsed = JSON.parse(line) as RpcResponse;
          if (typeof parsed.id === 'number') {
            const waiter = this.waiters.get(parsed.id);
            if (waiter) {
              this.waiters.delete(parsed.id);
              waiter(parsed);
            } else {
              this.replies.set(parsed.id, parsed);
            }
          }
        }
        nl = this.buffer.indexOf('\n');
      }
    });
  }

  async start(): Promise<void> {
    const server = createMCPServer({
      scope: fullScope(),
      logger: SILENT_LOGGER,
      config: { ...DEFAULT_CONFIG, allowedPaths: [this.allowedDir] },
    });
    await this.transport.connect(server);
    await this.request('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'entity-create-stdio-test', version: '1' },
    });
    this.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  }

  async request(method: string, params: Record<string, unknown>): Promise<RpcResponse> {
    const id = this.nextId++;
    const responsePromise = new Promise<RpcResponse>((resolve) => {
      const existing = this.replies.get(id);
      if (existing) {
        this.replies.delete(id);
        resolve(existing);
      } else {
        this.waiters.set(id, resolve);
      }
    });
    this.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return responsePromise;
  }

  async callTool(name: string, args: Record<string, unknown>) {
    const res = await this.request('tools/call', { name, arguments: args });
    expect(res.error).toBeUndefined();
    if (!res.result) throw new Error(`Missing tools/call result for ${name}`);
    return res.result;
  }

  close(): void {
    this.transport.close();
    this.stdin.end();
  }
}

let tmp: string;
let basePath: string;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-entity-create-stdio-'));
  basePath = join(tmp, 'base.ifc');
  await writeFile(basePath, BASE_MODEL, 'utf-8');
  if (wasmAvailable) {
    const runtime = await import('@ifc-lite/wasm');
    runtime.initSync({ module: readFileSync(wasmPath) });
  }
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('entity_create over stdio (#16210 Repair 1)', () => {
  it('refuses invalid values before saving and round-trips the 4x3x2.5m cut proxy with .DIFFERENCE.', async () => {
    const harness = new StdioHarness(tmp);
    try {
      await harness.start();

      const loaded = await harness.callTool('model_load', { file_path: basePath, model_id: 'cut' });
      expect(loaded.isError).toBeUndefined();

      // 1. Unknown IFC class -> clean INVALID_INPUT (not INTERNAL_ERROR).
      const unknown = await harness.callTool('entity_create', {
        model_id: 'cut',
        type: 'IfcWallx',
        attributes: [],
      });
      expect(unknown.isError).toBe(true);
      expect(unknown.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

      // 2. Plain "AREA" enum string -> refused with .AREA. explanation.
      const badArea = await harness.callTool('entity_create', {
        model_id: 'cut',
        type: 'IfcRectangleProfileDef',
        attributes: ['AREA', null, null, 4, 3],
      });
      expect(badArea.isError).toBe(true);
      expect(badArea.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });
      expect(String(badArea.structuredContent?.message)).toContain('.AREA.');

      // 3. Nested coordinate array on IfcPolyline -> refused.
      const badPoly = await harness.callTool('entity_create', {
        model_id: 'cut',
        type: 'IfcPolyline',
        attributes: [[[0, 0], [1, 0], [1, 1], [0, 0]]],
      });
      expect(badPoly.isError).toBe(true);
      expect(badPoly.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

      // 4. Negative radius on IfcCircleProfileDef -> refused.
      const badRadius = await harness.callTool('entity_create', {
        model_id: 'cut',
        type: 'IfcCircleProfileDef',
        attributes: ['.AREA.', null, null, -1],
      });
      expect(badRadius.isError).toBe(true);
      expect(badRadius.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

      // 5. Unresolved #99999 reference on IfcExtrudedAreaSolid -> refused.
      const badRef = await harness.callTool('entity_create', {
        model_id: 'cut',
        type: 'IfcExtrudedAreaSolid',
        attributes: ['#99999', '#10', '#9', 1],
      });
      expect(badRef.isError).toBe(true);
      expect(badRef.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

      // All five refusals left zero mutations queued.
      const diffBefore = await harness.callTool('mutation_diff', { model_id: 'cut' });
      expect(diffBefore.structuredContent).toMatchObject({ count: 0 });

      // 6. Build the 4x3x2.5 m box and radius 0.5 m through-cylinder using staged refs.
      const createId = async (type: string, attributes: unknown[], globalId?: string): Promise<number> => {
        const res = await harness.callTool('entity_create', {
          model_id: 'cut',
          type,
          attributes,
          ...(globalId ? { global_id: globalId } : {}),
        });
        expect(res.isError, `${type}: ${JSON.stringify(res.structuredContent)}`).toBeUndefined();
        return (res.structuredContent as { expressId: number }).expressId;
      };

      const rectProfile = await createId('IfcRectangleProfileDef', ['.AREA.', null, null, 4, 3]);
      const boxSolid = await createId('IfcExtrudedAreaSolid', [`#${rectProfile}`, '#10', '#9', 2.5]);
      const circleProfile = await createId('IfcCircleProfileDef', ['.AREA.', null, null, 0.5]);
      const cutOrigin = await createId('IfcCartesianPoint', [[0, 0, -0.5]]);
      const cutPos = await createId('IfcAxis2Placement3D', [`#${cutOrigin}`, null, null]);
      const cutSolid = await createId('IfcExtrudedAreaSolid', [`#${circleProfile}`, `#${cutPos}`, '#9', 3.5]);

      const countBeforeBadBool = (
        (await harness.callTool('mutation_diff', { model_id: 'cut' })).structuredContent as { count: number }
      ).count;

      // 7. Quoted/plain "DIFFERENCE" is refused BEFORE saving and queues nothing.
      const badBool = await harness.callTool('entity_create', {
        model_id: 'cut',
        type: 'IfcBooleanResult',
        attributes: ['DIFFERENCE', `#${boxSolid}`, `#${cutSolid}`],
      });
      expect(badBool.isError).toBe(true);
      expect(badBool.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });
      expect(String(badBool.structuredContent?.message)).toContain('.DIFFERENCE.');

      const countAfterBadBool = (
        (await harness.callTool('mutation_diff', { model_id: 'cut' })).structuredContent as { count: number }
      ).count;
      expect(countAfterBadBool).toBe(countBeforeBadBool);

      // 8. Dot-wrapped ".DIFFERENCE." succeeds and attaches to an IfcBuildingElementProxy.
      const boolResult = await createId('IfcBooleanResult', ['.DIFFERENCE.', `#${boxSolid}`, `#${cutSolid}`]);
      const shapeRep = await createId('IfcShapeRepresentation', ['#2', 'Body', 'CSG', [`#${boolResult}`]]);
      const prodShape = await createId('IfcProductDefinitionShape', [null, null, [`#${shapeRep}`]]);
      const placement = await createId('IfcLocalPlacement', [null, '#10']);
      const proxyId = await createId(
        'IfcBuildingElementProxy',
        [null, null, 'CutProxy', null, null, `#${placement}`, `#${prodShape}`, null, '.ELEMENT.'],
        '1CutProxyGuid000000001',
      );

      // 9. Save and reload the edited model over stdio.
      const savedPath = join(tmp, 'cut-proxy.ifc');
      const saved = await harness.callTool('model_save', { model_id: 'cut', file_path: savedPath });
      expect(saved.isError).toBeUndefined();

      const reloaded = await harness.callTool('model_load', { file_path: savedPath, model_id: 'reloaded' });
      expect(reloaded.isError).toBeUndefined();
      const proxyRead = await harness.callTool('get_entity', {
        model_id: 'reloaded',
        global_id: '1CutProxyGuid000000001',
      });
      expect(proxyRead.isError).toBeUndefined();
      expect(proxyRead.structuredContent).toMatchObject({
        type: 'IfcBuildingElementProxy',
        name: 'CutProxy',
      });

      // Verify the saved STEP file wrote .DIFFERENCE. and .AREA. (never quoted strings).
      const savedText = await readFile(savedPath, 'utf-8');
      expect(savedText).toMatch(new RegExp(`#${boolResult}\\s*=\\s*IFCBOOLEANRESULT\\(\\.DIFFERENCE\\.,\\s*#${boxSolid},\\s*#${cutSolid}\\)`));
      expect(savedText).not.toContain("'DIFFERENCE'");
      expect(savedText).not.toContain("'AREA'");

      // 10. When WASM geometry is built, verify the round-tripped cut volume (~28.0465 m³, not 30 m³).
      if (wasmAvailable) {
        const processor = new GeometryProcessor({ enableInstancing: false });
        try {
          await processor.init();
          const { meshes } = await processor.process(new Uint8Array(await readFile(savedPath)));
          const { volume, triangles } = computeMeshVolume(meshes, proxyId);
          expect(triangles).toBeGreaterThan(12);
          expect(volume).toBeCloseTo(28.0465, 2);
          expect(volume).toBeLessThan(29.0);
        } finally {
          processor.dispose();
        }
      }
    } finally {
      harness.close();
    }
  }, 60_000);
});
