/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15106: the layer registry keeps every digit of large integers over HTTP and on disk. */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeLayerId,
  createProvenanceManifest,
  setProvenance,
  stringifyIfcx,
  type IfcxFile,
} from '@ifc-lite/ifcx';
import { startCollabServer, type CollabServerHandle } from '../src/index.js';
import { FsLayerRegistry } from '../src/layer-registry-fs.js';
import { MemoryLayerRegistry } from '../src/layer-registry.js';

const BIG = '1234567890123456789';
const NEG = '-9007199254740993';

function largeIntegerLayer(value = BIG): IfcxFile {
  const bare: IfcxFile = {
    header: {
      id: '',
      ifcxVersion: 'ifcx_alpha',
      dataVersion: '1',
      author: 'alice',
      timestamp: '2026-12-24T00:00:00Z',
    },
    imports: [],
    schemas: {},
    data: [
      {
        path: 'w',
        attributes: {
          'bsi::ifc::prop::NumberOfStoreys': { type: 'IfcInteger', value },
          'user::Serial': { type: 'IfcInteger', value: NEG },
        },
      },
    ],
  };
  const manifest = createProvenanceManifest({
    author: { kind: 'human', principal: 'alice' },
    intent: 'probe',
    base: null,
    created: '2026-12-24T00:00:00Z',
  });
  const withManifest = setProvenance(bare, manifest);
  return { ...withManifest, header: { ...withManifest.header, id: computeLayerId(withManifest) } };
}

describe('layer registry preserves large integers (#15106)', () => {
  const dirs: string[] = [];
  let handle: CollabServerHandle | undefined;

  const tmpDir = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifc-lite-registry-int-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    await handle?.stop();
    handle = undefined;
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('HTTP POST/GET and FsLayerRegistry keep exact digits across a server restart and reject rounded forgeries', async () => {
    const dir = tmpDir();
    const layer = largeIntegerLayer();
    const wire = stringifyIfcx(layer, false);
    expect(wire).toContain(`"bsi::ifc::prop::NumberOfStoreys":${BIG}`);

    const start = async () => {
      handle = await startCollabServer({
        port: 0,
        layerRegistry: { store: new FsLayerRegistry(dir) },
        authorizeRegistry: null,
      });
      const { port } = handle.httpServer.address() as { port: number };
      return `http://127.0.0.1:${port}/api/v1`;
    };

    let api = await start();
    const pushed = await fetch(`${api}/layers`, { method: 'POST', body: wire });
    expect(pushed.status).toBe(201);

    // Disk file holds the exact bare integer digits.
    const hex = layer.header.id.slice('blake3:'.length);
    const onDisk = fs.readFileSync(path.join(dir, 'layer-registry', 'layers', `${hex}.json`), 'utf8');
    expect(onDisk).toContain(`"bsi::ifc::prop::NumberOfStoreys":${BIG}`);
    expect(onDisk).toContain(`"user::Serial":${NEG}`);
    expect(onDisk).not.toContain('1234567890123456800');

    // A rounded copy claiming the same id fails content-address verification.
    const roundedWire = wire.replace(BIG, '1234567890123456800');
    const forged = await fetch(`${api}/layers`, { method: 'POST', body: roundedWire });
    expect(forged.status).toBe(409);

    // Restart server and pull over HTTP.
    await handle!.stop();
    api = await start();
    const pulled = await fetch(`${api}/layers/${encodeURIComponent(layer.header.id)}`);
    expect(pulled.status).toBe(200);
    const pulledText = await pulled.text();
    expect(pulledText).toContain(`"bsi::ifc::prop::NumberOfStoreys":${BIG}`);
    expect(pulledText).toContain(`"user::Serial":${NEG}`);
    expect(pulledText).not.toContain('1234567890123456800');

    // Direct FsLayerRegistry read preserves exact digits too.
    const reopened = new FsLayerRegistry(dir);
    expect(reopened.loadLayer(layer.header.id).data[0].attributes).toMatchObject({
      'bsi::ifc::prop::NumberOfStoreys': { type: 'IfcInteger', value: BIG },
      'user::Serial': { type: 'IfcInteger', value: NEG },
    });
  });

  it('MemoryLayerRegistry accepts idempotent re-pushes with equivalent exact integer bytes', () => {
    const registry = new MemoryLayerRegistry();
    const layer = largeIntegerLayer(BIG);
    const prefixed = largeIntegerLayer(`+0${BIG}`);
    expect(registry.push(layer)).toBe(layer.header.id);
    expect(registry.push(prefixed)).toBe(layer.header.id);
  });

  it('HTTP and FsLayerRegistry round-trip typed integers on quantity-named and baked paths without ID mismatch (#15106)', async () => {
    const dir = tmpDir();
    const typed = { type: 'IfcInteger', value: BIG };
    const bare: IfcxFile = {
      header: {
        id: '',
        ifcxVersion: 'ifcx_alpha',
        dataVersion: '1',
        author: 'alice',
        timestamp: '2026-12-24T00:00:00Z',
      },
      imports: [],
      schemas: {},
      data: [
        { path: 'q', attributes: { 'bsi::ifc::prop::Count': typed, 'user::Count': typed } },
        { path: 'b', attributes: { 'ifcxparam::baked': {}, 'bsi::ifc::prop::Tag': typed } },
        { path: 'b', attributes: { 'bsi::ifc::prop::NumberOfStoreys': typed } },
      ],
    };
    const manifest = createProvenanceManifest({
      author: { kind: 'human', principal: 'alice' },
      intent: 'typed quantity and baked path',
      base: null,
      created: '2026-12-24T00:00:00Z',
    });
    const withManifest = setProvenance(bare, manifest);
    const layer: IfcxFile = { ...withManifest, header: { ...withManifest.header, id: computeLayerId(withManifest) } };
    const wire = stringifyIfcx(layer, false);

    handle = await startCollabServer({
      port: 0,
      layerRegistry: { store: new FsLayerRegistry(dir) },
      authorizeRegistry: null,
    });
    const { port } = handle.httpServer.address() as { port: number };
    const api = `http://127.0.0.1:${port}/api/v1`;

    const pushed = await fetch(`${api}/layers`, { method: 'POST', body: wire });
    expect(pushed.status).toBe(201);

    const reopened = new FsLayerRegistry(dir);
    const reloaded = reopened.loadLayer(layer.header.id);
    expect(computeLayerId(reloaded)).toBe(layer.header.id);
    expect(reloaded.data[0].attributes).toEqual({ 'bsi::ifc::prop::Count': typed, 'user::Count': typed });
    expect(reloaded.data[1].attributes).toEqual({ 'ifcxparam::baked': {}, 'bsi::ifc::prop::Tag': typed });
    expect(reloaded.data[2].attributes).toEqual({ 'bsi::ifc::prop::NumberOfStoreys': typed });

    const pulled = await fetch(`${api}/layers/${encodeURIComponent(layer.header.id)}`);
    expect(pulled.status).toBe(200);
    const pulledText = await pulled.text();
    expect(pulledText).toContain(`"bsi::ifc::prop::Count":{"type":"IfcInteger","value":"${BIG}"}`);
    expect(pulledText).toContain(`"bsi::ifc::prop::NumberOfStoreys":{"type":"IfcInteger","value":"${BIG}"}`);
  });

  it('HTTP and FsLayerRegistry preserve pre-#15106 numeric typed records on v5a and Count keys without bypassing integrity (#15106)', async () => {
    const dir = tmpDir();
    const ROUND_TRIP = 1234567890123456800;
    const bare: IfcxFile = {
      header: {
        id: '',
        ifcxVersion: 'ifcx_alpha',
        dataVersion: '1',
        author: 'alice',
        timestamp: '2026-12-24T00:00:00Z',
      },
      imports: [],
      schemas: {},
      data: [
        {
          path: 'w',
          attributes: {
            'bsi::ifc::v5a::Pset_A::Tag': { type: 'IfcInteger', value: ROUND_TRIP },
            'bsi::ifc::prop::Count': { type: 'IfcInteger', value: ROUND_TRIP },
            'user::Count': { type: 'IfcInteger', value: ROUND_TRIP },
          },
        },
      ],
    };
    const manifest = createProvenanceManifest({
      author: { kind: 'human', principal: 'alice' },
      intent: 'legacy numeric typed records',
      base: null,
      created: '2026-12-24T00:00:00Z',
    });
    const withManifest = setProvenance(bare, manifest);
    const legacyId = computeLayerId(JSON.parse(JSON.stringify(withManifest)) as IfcxFile);
    const legacyLayer: IfcxFile = { ...withManifest, header: { ...withManifest.header, id: legacyId } };
    const legacyWire = JSON.stringify(legacyLayer);

    handle = await startCollabServer({
      port: 0,
      layerRegistry: { store: new FsLayerRegistry(dir) },
      authorizeRegistry: null,
    });
    const { port } = handle.httpServer.address() as { port: number };
    const api = `http://127.0.0.1:${port}/api/v1`;

    // Push legacy wire JSON over HTTP and verify reload + GET preserve numeric form and blake3 ID.
    const pushed = await fetch(`${api}/layers`, { method: 'POST', body: legacyWire });
    expect(pushed.status).toBe(201);

    const reopened = new FsLayerRegistry(dir);
    const reloaded = reopened.loadLayer(legacyId);
    expect(computeLayerId(reloaded)).toBe(legacyId);
    expect(reloaded.data[0].attributes).toEqual({
      'bsi::ifc::v5a::Pset_A::Tag': { type: 'IfcInteger', value: ROUND_TRIP },
      'bsi::ifc::prop::Count': { type: 'IfcInteger', value: ROUND_TRIP },
      'user::Count': { type: 'IfcInteger', value: ROUND_TRIP },
    });

    const pulled = await fetch(`${api}/layers/${encodeURIComponent(legacyId)}`);
    expect(pulled.status).toBe(200);
    const pulledText = await pulled.text();
    expect(pulledText).toContain(`"bsi::ifc::v5a::Pset_A::Tag":{"type":"IfcInteger","value":${ROUND_TRIP}}`);
    expect(pulledText).toContain(`"bsi::ifc::prop::Count":{"type":"IfcInteger","value":${ROUND_TRIP}}`);

    // A quoted copy claiming the legacy numeric ID must still fail integrity verification (409).
    const forged = await fetch(`${api}/layers`, {
      method: 'POST',
      body: legacyWire.replace(String(ROUND_TRIP), `"${ROUND_TRIP}"`),
    });
    expect(forged.status).toBe(409);

    // Direct storeLayer -> loadLayer for an in-memory numeric typed record also passes integrity.
    const directDir = tmpDir();
    const directStore = new FsLayerRegistry(directDir);
    expect(directStore.storeLayer(structuredClone(legacyLayer))).toBe(legacyId);
    expect(computeLayerId(new FsLayerRegistry(directDir).loadLayer(legacyId))).toBe(legacyId);
  });
});
