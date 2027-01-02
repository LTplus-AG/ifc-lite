/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Capability advertisement and refusal checks for geometry tools (#16210 Repair 3):
 * `geometry_get` and `raycast` are hidden from `tools/list` and the server
 * manifest while their mesh/ray pipeline is unavailable, direct calls return a
 * clean `UNSUPPORTED_OPERATION` refusal without obsolete "planned for v0.2"
 * guidance, and every advertised `geometry_*` tool executes cleanly on a known
 * model.
 */

import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildDefaultToolRegistry,
  createMCPServer,
  InMemoryModelRegistry,
  loadIfcModel,
  PROTOCOL_VERSION,
  StdioTransport,
} from '../index.js';
import type { CallToolResult, ToolDefinition } from '../protocol/index.js';

const WALL_WITH_QUANTITIES = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('wall-qty.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'Proj',$,$,$,$,$,#10);
#10=IFCUNITASSIGNMENT((#11,#12,#13));
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#13=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#20=IFCLOCALPLACEMENT($,$);
#72=IFCWALL('0Wall00000000000000072',$,'Wall A',$,$,#20,$,'W1',.STANDARD.);
#80=IFCELEMENTQUANTITY('0Qty000000000000000080',$,'Qto_WallBaseQuantities',$,$,(#81,#82,#83,#84,#85));
#81=IFCQUANTITYLENGTH('Length',$,$,4.0,$);
#82=IFCQUANTITYLENGTH('Width',$,$,0.25,$);
#83=IFCQUANTITYLENGTH('Height',$,$,3.0,$);
#84=IFCQUANTITYAREA('GrossSideArea',$,$,12.0,$);
#85=IFCQUANTITYVOLUME('NetVolume',$,$,3.0,$);
#86=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000086',$,$,$,(#72),#80);
ENDSEC;
END-ISO-10303-21;
`;

interface StdioHarness {
  request<T>(method: string, params?: unknown): Promise<T>;
  call(name: string, args: Record<string, unknown>): Promise<CallToolResult>;
  close(): void;
}

async function openStdioSession(modelPath: string): Promise<StdioHarness> {
  const input = new PassThrough();
  const output = new PassThrough();
  const stderr = new PassThrough();
  const registry = new InMemoryModelRegistry();
  registry.add(await loadIfcModel(modelPath, { modelId: 'wall' }));
  const server = createMCPServer({ version: '0.0.0-test', registry });
  const transport = new StdioTransport({ stdin: input, stdout: output, stderr });
  await transport.connect(server);

  const pending = new Map<number, (msg: { result?: unknown; error?: { code: number; message: string } }) => void>();
  let buffer = '';
  output.setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const idx = buffer.indexOf('\n');
      if (idx === -1) break;
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const parsed = JSON.parse(line) as { id?: number; result?: unknown; error?: { code: number; message: string } };
      if (typeof parsed.id === 'number') {
        const resolve = pending.get(parsed.id);
        if (resolve) {
          pending.delete(parsed.id);
          resolve(parsed);
        }
      }
    }
  });

  let nextId = 1;
  const request = <T,>(method: string, params?: unknown): Promise<T> => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, (msg) => {
      if (msg.error) reject(new Error(`${msg.error.code}: ${msg.error.message}`));
      else resolve(msg.result as T);
    });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })}\n`);
  });

  await request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'geometry-capabilities-test', version: '1' },
  });
  input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  return {
    request,
    call: (name, args) => request<CallToolResult>('tools/call', { name, arguments: args }),
    close() {
      transport.close();
      for (const m of registry.list()) m.backend.dispose();
    },
  };
}

const textOf = (r: CallToolResult) => r.content.map((c) => ('text' in c ? c.text : '')).join('\n');

let root: string;
let session: StdioHarness;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'mcp-geom-cap-')));
  const modelPath = join(root, 'wall-qty.ifc');
  await writeFile(modelPath, WALL_WITH_QUANTITIES, 'utf-8');
  session = await openStdioSession(modelPath);
});

afterEach(async () => {
  session.close();
  await rm(root, { recursive: true, force: true });
});

describe('geometry tool capability advertisement and refusal', () => {
  it('omits unavailable geometry_get and raycast from tools/list and manifest, with no planned-for-v0.2 text', async () => {
    const { tools } = await session.request<{ tools: ToolDefinition[] }>('tools/list', {});
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('geometry_get');
    expect(names).not.toContain('raycast');
    expect(names).toEqual(expect.arrayContaining(['geometry_bbox', 'geometry_volume', 'geometry_area']));
    for (const t of tools) {
      expect(t.description).not.toMatch(/planned for v0\.2/i);
    }

    const defaultNames = buildDefaultToolRegistry().list().map((t) => t.name);
    expect(defaultNames).not.toContain('geometry_get');
    expect(defaultNames).not.toContain('raycast');

    const manifest = await session.request<{ contents: Array<{ text: string }> }>('resources/read', {
      uri: 'ifc-lite://server/manifest',
    });
    const manifestTools = (JSON.parse(manifest.contents[0].text) as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(manifestTools).not.toContain('geometry_get');
    expect(manifestTools).not.toContain('raycast');
  });

  it('refuses direct calls to unavailable geometry_get and raycast cleanly without obsolete guidance', async () => {
    const getRes = await session.call('geometry_get', { express_id: 72 });
    expect(getRes.isError).toBe(true);
    expect(getRes.structuredContent).toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
    expect(textOf(getRes)).not.toMatch(/planned for v0\.2/i);

    const rayRes = await session.call('raycast', { origin: [1, 1, 5], direction: [0, 0, -1] });
    expect(rayRes.isError).toBe(true);
    expect(rayRes.structuredContent).toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
    expect(textOf(rayRes)).not.toMatch(/planned for v0\.2/i);
  });

  it('exercises every advertised geometry_* tool on a known wall with quantities', async () => {
    const bbox = await session.call('geometry_bbox', { express_id: 72 });
    expect(bbox.isError).toBeFalsy();
    expect(bbox.structuredContent).toMatchObject({
      unit: 'm',
      missing: 0,
      boxes: [{ expressId: 72, bbox: { length: 4, width: 0.25, height: 3 } }],
    });

    const volume = await session.call('geometry_volume', { express_id: 72 });
    expect(volume.isError).toBeFalsy();
    expect(volume.structuredContent).toMatchObject({ total: 3, counted: 1, unit: 'm³' });

    const area = await session.call('geometry_area', { express_id: 72 });
    expect(area.isError).toBeFalsy();
    expect(area.structuredContent).toMatchObject({ total: 12, counted: 1, unit: 'm²' });
  });
});
