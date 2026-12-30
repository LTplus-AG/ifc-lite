/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15106: IFCX layer files keep every digit of integers beyond 2^53. */

import * as http from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDiff } from '@ifc-lite/diff';
import { computeLayerId, type IfcxFile } from '@ifc-lite/ifcx';
import { diffLayerStacks } from '@ifc-lite/merge';
import { layerBakeCommand } from './layer-history.js';
import { publishLayer } from './layer-publish.js';
import { pushToRegistry, registryApiBase } from './layer-push.js';
import { loadLayer, openStore, readIfcxFile, storeLayer } from './layer-store.js';
import { createRef, moveRef } from './ref.js';

const BIG = '1234567890123456789';
const NEIGHBOR = '1234567890123456788';
const NEG = '-9007199254740993';

const rawIfcx = (storeys: string, extras = ''): string =>
  `{"header":{"id":"x","ifcxVersion":"ifcx_alpha","dataVersion":"1","author":"a","timestamp":"2026-12-24T00:00:00Z"},"imports":[],"schemas":{},"data":[{"path":"w","attributes":{"bsi::ifc::prop::NumberOfStoreys":${storeys}${extras}}}]}`;

beforeAll(async () => { await initDiff(); });

describe('IFCX layer files keep every digit of large integers (#15106)', () => {
  const dirs: string[] = [];
  let closeServer: (() => Promise<void>) | undefined;

  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-layer-int-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    await closeServer?.();
    closeServer = undefined;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('publish writes the exact integer digits, verifies integrity on load, and distinguishes adjacent integers', () => {
    const dir = makeDir();
    const store = openStore(join(dir, '.ifc-lite'));
    const inputPath = join(dir, 'a.ifcx');
    const neighborPath = join(dir, 'b.ifcx');
    writeFileSync(
      inputPath,
      rawIfcx(BIG, `,"user::Serial":${NEG},"bsi::ifc::v5a::Pset_A::Tag":{"type":"IfcInteger","value":${BIG}}`),
      'utf-8'
    );
    writeFileSync(neighborPath, rawIfcx(NEIGHBOR), 'utf-8');

    const first = publishLayer(store, {
      delta: readIfcxFile(store, inputPath),
      baseRef: null,
      intent: 'probe',
      principal: 'alice',
      created: '2026-12-24T00:00:00Z',
    });
    const hex = first.layerId.slice('blake3:'.length);
    const storedText = readFileSync(join(store.dir, 'layers', `${hex}.ifcx`), 'utf-8');
    expect(storedText).toContain(`"bsi::ifc::prop::NumberOfStoreys": ${BIG}`);
    expect(storedText).toContain(`"user::Serial": ${NEG}`);
    expect(storedText).toContain(`"value": "${BIG}"`);
    expect(storedText).not.toContain('1234567890123456800');

    const loaded = loadLayer(store, first.layerId);
    expect(loaded.data[0].attributes).toMatchObject({
      'bsi::ifc::prop::NumberOfStoreys': { type: 'IfcInteger', value: BIG },
      'user::Serial': { type: 'IfcInteger', value: NEG },
      'bsi::ifc::v5a::Pset_A::Tag': { type: 'IfcInteger', value: BIG },
    });

    const second = publishLayer(store, {
      delta: readIfcxFile(store, neighborPath),
      baseRef: null,
      intent: 'probe',
      principal: 'alice',
      created: '2026-12-24T00:00:00Z',
    });
    expect(second.layerId).not.toBe(first.layerId);
    const diff = diffLayerStacks([loaded], [loadLayer(store, second.layerId)]);
    expect(diff.modified.map((entry) => entry.path)).toEqual(['w']);
  });

  it('layer push and layer bake emit bare integer digits without rounding', async () => {
    const dir = makeDir();
    const store = openStore(join(dir, '.ifc-lite'));
    const inputPath = join(dir, 'a.ifcx');
    writeFileSync(inputPath, rawIfcx(BIG), 'utf-8');

    const published = publishLayer(store, {
      delta: readIfcxFile(store, inputPath),
      baseRef: null,
      intent: 'probe',
      principal: 'alice',
      created: '2026-12-24T00:00:00Z',
    });
    createRef(store, 'main');
    moveRef(store, 'main', published.layerId);

    const bodies: string[] = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        bodies.push(Buffer.concat(chunks).toString('utf-8'));
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: published.layerId }));
      });
    });
    const base = await new Promise<string>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number };
        resolve(`http://127.0.0.1:${port}`);
      });
    });
    closeServer = () => new Promise((resolve) => server.close(() => resolve()));

    await pushToRegistry(store, published.layerId, { base: registryApiBase(base) }, false);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain(`"bsi::ifc::prop::NumberOfStoreys":${BIG}`);
    expect(bodies[0]).not.toContain('1234567890123456800');

    const bakedPath = join(dir, 'baked.ifcx');
    await layerBakeCommand(['main', '-o', bakedPath, '--store', store.dir]);
    const bakedText = readFileSync(bakedPath, 'utf-8');
    expect(bakedText).toContain(`"bsi::ifc::prop::NumberOfStoreys": ${BIG}`);
    expect(bakedText).not.toContain('1234567890123456800');
  });

  it('publish/store/reload passes integrity checks for typed values on quantity-named and baked paths (#15106)', () => {
    const dir = makeDir();
    const store = openStore(join(dir, '.ifc-lite'));
    const typed = { type: 'IfcInteger', value: BIG };
    const published = publishLayer(store, {
      delta: {
        header: {
          id: 'x',
          ifcxVersion: 'ifcx_alpha',
          dataVersion: '1',
          author: 'a',
          timestamp: '2026-12-24T00:00:00Z',
        },
        imports: [],
        schemas: {},
        data: [
          { path: 'q', attributes: { 'bsi::ifc::prop::Count': typed, 'user::Count': typed } },
          { path: 'b', attributes: { 'ifcxparam::baked': {}, 'bsi::ifc::prop::Tag': typed } },
          { path: 'b', attributes: { 'bsi::ifc::prop::NumberOfStoreys': typed } },
        ],
      },
      baseRef: null,
      intent: 'typed quantity and baked path',
      principal: 'alice',
      created: '2026-12-24T00:00:00Z',
    });

    // Must reload cleanly through loadLayer's blake3 content-address verification.
    const reloaded = loadLayer(store, published.layerId);
    expect(reloaded.data[0].attributes).toEqual({ 'bsi::ifc::prop::Count': typed, 'user::Count': typed });
    expect(reloaded.data[1].attributes).toEqual({ 'ifcxparam::baked': {}, 'bsi::ifc::prop::Tag': typed });
    expect(reloaded.data[2].attributes).toEqual({ 'bsi::ifc::prop::NumberOfStoreys': typed });

    // Bare quantity and bare baked numbers keep double semantics and also reload cleanly.
    const barePath = join(dir, 'bare-special.ifcx');
    writeFileSync(
      barePath,
      `{"header":{"id":"x","ifcxVersion":"ifcx_alpha","dataVersion":"1","author":"a","timestamp":"2026-12-24T00:00:00Z"},"imports":[],"schemas":{},"data":[{"path":"q","attributes":{"bsi::ifc::prop::Count":${BIG}}},{"path":"b","attributes":{"ifcxparam::baked":{},"bsi::ifc::prop::Tag":${BIG}}},{"path":"b","attributes":{"bsi::ifc::prop::NumberOfStoreys":${BIG}}}]}`,
      'utf-8'
    );
    const barePub = publishLayer(store, {
      delta: readIfcxFile(store, barePath),
      baseRef: null,
      intent: 'bare quantity and baked path',
      principal: 'alice',
      created: '2026-12-24T00:00:00Z',
    });
    const bareReloaded = loadLayer(store, barePub.layerId);
    expect(bareReloaded.data[0].attributes?.['bsi::ifc::prop::Count']).toBe(Number(BIG));
    expect(bareReloaded.data[1].attributes?.['bsi::ifc::prop::Tag']).toBe(Number(BIG));
    expect(bareReloaded.data[2].attributes?.['bsi::ifc::prop::NumberOfStoreys']).toBe(Number(BIG));

    // A derived cache sibling carrying ifcxparam::baked must not alter the surviving node's layer ID or break reload.
    const plainStore = openStore(join(makeDir(), '.ifc-lite'));
    const plainPub = publishLayer(plainStore, {
      delta: {
        header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: '2026-12-24T00:00:00Z' },
        imports: [],
        schemas: {},
        data: [{ path: 'p', attributes: { 'bsi::ifc::prop::Tag': typed } }],
      },
      baseRef: null,
      intent: 'derived baked invariance',
      principal: 'alice',
      created: '2026-12-24T00:00:00Z',
    });
    const derivedStore = openStore(join(makeDir(), '.ifc-lite'));
    const derivedPub = publishLayer(derivedStore, {
      delta: {
        header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: '2026-12-24T00:00:00Z' },
        imports: [],
        schemas: {},
        data: [
          { path: 'p', attributes: { 'bsi::ifc::prop::Tag': typed } },
          { path: 'p', attributes: { 'ifclite::derived': true, 'ifcxparam::baked': {} } },
        ],
      },
      baseRef: null,
      intent: 'derived baked invariance',
      principal: 'alice',
      created: '2026-12-24T00:00:00Z',
    });
    expect(derivedPub.layerId).toBe(plainPub.layerId);
    expect(loadLayer(derivedStore, derivedPub.layerId).data[0].attributes).toEqual({ 'bsi::ifc::prop::Tag': typed });
  });

  it('loads pre-#15106 stored layers and new numeric typed records on v5a and Count keys without bypassing integrity (#15106)', () => {
    const dir = makeDir();
    const store = openStore(join(dir, '.ifc-lite'));
    const ROUND_TRIP = 1234567890123456800;

    // 1. Legacy layer file written by JSON.stringify before #15106 with numeric IfcInteger values.
    const legacyBase: IfcxFile = {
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
    const legacyId = computeLayerId(JSON.parse(JSON.stringify(legacyBase)) as IfcxFile);
    const legacyFile: IfcxFile = { ...legacyBase, header: { ...legacyBase.header, id: legacyId } };
    const hex = legacyId.slice('blake3:'.length);
    mkdirSync(join(store.dir, 'layers'), { recursive: true });
    const legacyPath = join(store.dir, 'layers', `${hex}.ifcx`);
    writeFileSync(legacyPath, `${JSON.stringify(legacyFile, null, 2)}\n`, 'utf-8');

    const loadedLegacy = loadLayer(store, legacyId);
    expect(loadedLegacy.data[0].attributes).toEqual({
      'bsi::ifc::v5a::Pset_A::Tag': { type: 'IfcInteger', value: ROUND_TRIP },
      'bsi::ifc::prop::Count': { type: 'IfcInteger', value: ROUND_TRIP },
      'user::Count': { type: 'IfcInteger', value: ROUND_TRIP },
    });

    // 2. New in-memory IfcxFile with numeric typed records round-trips through storeLayer -> loadLayer.
    const freshStore = openStore(join(makeDir(), '.ifc-lite'));
    storeLayer(freshStore, structuredClone(legacyFile));
    const reloadedFresh = loadLayer(freshStore, legacyId);
    expect(reloadedFresh.data[0].attributes).toEqual(loadedLegacy.data[0].attributes);

    // 3. Integrity verification is NOT bypassed: mutating the stored file to quoted string fails loadLayer.
    writeFileSync(
      legacyPath,
      readFileSync(legacyPath, 'utf-8').replace(String(ROUND_TRIP), `"${ROUND_TRIP}"`),
      'utf-8',
    );
    expect(() => loadLayer(store, legacyId)).toThrow(/integrity verification/i);
  });
});
