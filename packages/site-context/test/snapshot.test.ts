/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { configureCrsLoaders } from '@ifc-lite/geo';
import * as context from '../src/index.js';
import type { ContextSnapshot } from '../src/snapshot-types.js';

/** #13091 W01: a stated ENU metre triangle, not a claim of surveyed source accuracy. */
function snapshot(): ContextSnapshot {
  return {
    frame: { crs: 'EPSG:25832', verticalCrs: 'EPSG:5783', origin: [458875, 5438350, 112], unit: 'metre', axes: 'east-north-up' },
    requiredCapabilities: ['source-provenance', 'usage-policy'],
    sources: [{
      id: 'synthetic', providerId: 'test', datasetId: 'triangle', release: 'control-v1',
      frame: { crs: 'EPSG:25832', verticalCrs: 'EPSG:5783', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
      operation: { kind: 'identity', description: 'Independent local metre offsets in the declared test frame.', accuracyMetres: null },
      rights: { display: 'allow', analysis: 'deny', export: 'unknown', offline: 'deny', cache: 'unknown' },
      provenance: { synthetic: true },
    }],
    layers: [{
      kind: 'buildings', complete: true, issues: [], attribution: [],
      coverage: { status: 'complete', requestedExtent: [458875, 5438350, 458900, 5438375], receivedExtent: [458875, 5438350, 458900, 5438375], reasons: [] },
      features: [{
        id: 'building:1', sourceId: 'synthetic', sourceObjectId: 'original:1', ifcType: 'IfcBuilding', name: 'test triangle',
        origin: [458880, 5438352, 113], attributes: { OriginalName: 'triangle', height: 5 }, provenance: {},
        mesh: { positions: new Float32Array([0, 0, 0, 10, 0, 0, 5, 5, 5]), normals: new Float32Array([0, -0.707, 0.707, 0, -0.707, 0.707, 0, -0.707, 0.707]), indices: new Uint32Array([0, 1, 2]), parts: [{ name: 'roof', firstIndex: 0, indexCount: 3 }] },
      }],
    }],
  };
}

type Json = Record<string, unknown>;
function object(value: unknown): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('test object expected');
  return value as Json;
}
function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('test array expected');
  return value;
}
/** Rewrite actual serialized JSON while preserving the mesh payload and chunk alignment. */
function mutate(bytes: Uint8Array, change: (json: Json, meta: Json) => void): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const json = object(JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))));
  change(json, object(object(object(json.asset).extras).ifcLiteSiteContext));
  const text = new TextEncoder().encode(JSON.stringify(json));
  const length = Math.ceil(text.length / 4) * 4;
  const out = new Uint8Array(20 + length + bytes.length - 20 - jsonLength).fill(32);
  out.set(bytes.subarray(0, 20)); out.set(text, 20); out.set(bytes.subarray(20 + jsonLength), 20 + length);
  const result = new DataView(out.buffer);
  result.setUint32(8, out.length, true); result.setUint32(12, length, true);
  return out;
}

describe('#13091 generic snapshot contract', () => {
  it('preserves projected coordinates, explicit denials/unknowns, coverage, identities and mesh parts', async () => {
    const doc = snapshot();
    const bytes = await context.encodeContextSnapshotGlb(doc);
    const back = await context.decodeContextSnapshotGlb(bytes);
    expect(back).toEqual(doc);
    const feature = back.layers[0].features[0];
    expect(feature.origin.map((n, i) => n + feature.mesh!.positions[6 + i])).toEqual([458885, 5438357, 118]);
    expect(() => context.decodeSiteContextGlb(bytes)).toThrow(/format version 2/);
  });

  it('decodes exact geometry from Node Buffer and unaligned pooled views', async () => {
    const bytes = await context.encodeContextSnapshotGlb(snapshot());
    const buffer = Buffer.alloc(bytes.length + 7, 255); buffer.set(bytes, 3);
    for (const input of [Buffer.from(bytes), buffer.subarray(3, 3 + bytes.length)]) {
      expect(await context.decodeContextSnapshotGlb(input)).toEqual(snapshot());
    }
  });

  it('keeps query coverage independent of failed geometry', async () => {
    const doc = snapshot(); doc.layers[0].complete = false;
    doc.layers[0].issues.push({ code: 'geometry-refused', severity: 'warning', message: 'An admitted object could not be meshed.' });
    const back = await context.decodeContextSnapshotGlb(await context.encodeContextSnapshotGlb(doc));
    expect(back.layers[0].coverage.status).toBe('complete'); expect(back.layers[0].complete).toBe(false);
  });

  it('owns decoded payloads before awaiting offline projection resolution', async () => {
    const bytes = await context.encodeContextSnapshotGlb(snapshot());
    const pending = context.decodeContextSnapshotGlb(bytes);
    bytes.fill(0);
    expect(await pending).toEqual(snapshot());
  });

  it('preserves original frames and explicit unconverted-height assumptions', async () => {
    const doc = snapshot();
    doc.sources[0].frame = { crs: 'EPSG:2056', verticalCrs: 'EPSG:5728', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] };
    doc.sources[0].operation = { kind: 'assumed', description: 'Context preview; heights have not been converted.', accuracyMetres: null };
    expect(await context.decodeContextSnapshotGlb(await context.encodeContextSnapshotGlb(doc))).toEqual(doc);
    doc.sources[0].operation.accuracyMetres = 0;
    await expect(context.encodeContextSnapshotGlb(doc)).rejects.toThrow(/accuracy/);
  });

  it.each(['EPSG:4326', 'EPSG:2227', 'EPSG:99999999'])('refuses unresolved, geographic or non-metre target %s without host loaders', async (crs) => {
    let requests = 0;
    configureCrsLoaders({ epsgDefinition: async () => { requests++; throw new Error('must stay offline'); } });
    try {
      const doc = snapshot(); doc.frame.crs = crs; doc.sources[0].operation.kind = 'unknown';
      await expect(context.encodeContextSnapshotGlb(doc)).rejects.toThrow(/projected CRS in metres/);
      expect(requests).toBe(0);
    } finally { configureCrsLoaders({}); }
  });

  it('refuses a target frame changed across asynchronous CRS validation', async () => {
    const doc = snapshot();
    const result = context.encodeContextSnapshotGlb(doc);
    doc.frame.crs = 'EPSG:4326'; doc.sources[0].operation.kind = 'unknown';
    await expect(result).rejects.toThrow(/changed during/);
  });

  it('bounds cyclic, non-JSON and expanded repeated metadata before serialization', async () => {
    const doc = snapshot();
    Reflect.set(doc.sources[0].provenance, 'self', doc.sources[0].provenance);
    await expect(context.encodeContextSnapshotGlb(doc)).rejects.toThrow(/cycle/);
    doc.sources[0].provenance = {};
    Reflect.set(doc.sources[0], 'toJSON', () => ({ rights: 'forged' }));
    await expect(context.encodeContextSnapshotGlb(doc)).rejects.toThrow(/JSON values/);
    Reflect.deleteProperty(doc.sources[0], 'toJSON');
    doc.sources[0].provenance = { repeated: Array(30).fill('x'.repeat(100_000)) };
    await expect(context.encodeContextSnapshotGlb(doc)).rejects.toThrow(/budget/);
  });

  const corruptions: Array<[string, (json: Json, meta: Json) => void]> = [
    ['unknown required capability', (_j, m) => { m.requiredCapabilities = ['imaginary-decoder']; }],
    ['invalid rights', (_j, m) => { object(array(m.sources)[0]).rights = { display: true }; }],
    ['missing source', (_j, m) => { m.sources = []; }],
    ['malformed frame unit', (_j, m) => { object(m.frame).unit = 'foot'; }],
    ['malformed vertical CRS', (_j, m) => { object(m.frame).verticalCrs = 'DHHN'; }],
    ['uncovered complete query', (_j, m) => { object(object(array(m.layers)[0]).coverage).receivedExtent = [0, 0, 1, 1]; }],
    ['masquerading transformed root', (j) => { const nodes = array(j.nodes); const root = object(nodes[0]); root.translation = [5, 1, -2]; root.extras = object(nodes[2]).extras; }],
    ['repeated node ownership', (j) => { object(array(j.nodes)[1]).children = [2, 2]; }],
    ['morph targets', (j) => { object(array(object(array(j.meshes)[0]).primitives)[0]).targets = [{}]; }],
    ['unrepresented vertex attribute', (j) => { object(object(array(object(array(j.meshes)[0]).primitives)[0]).attributes).COLOR_0 = 0; }],
    ['node deformation', (j) => { object(array(j.nodes)[2]).weights = [1]; }],
    ['animations', (j) => { j.animations = []; }],
    ['strided accessor', (j) => { object(array(j.bufferViews)[0]).byteStride = 12; }],
    ['offset accessor', (j) => { object(array(j.accessors)[0]).byteOffset = 4; }],
  ];
  it.each(corruptions)('rejects serialized %s before returning a document', async (_name, change) => {
    const bytes = await context.encodeContextSnapshotGlb(snapshot());
    await expect(context.decodeContextSnapshotGlb(mutate(bytes, change))).rejects.toBeInstanceOf(context.SiteContextFormatError);
  });

  it('rejects declared geometry expansion before copying accessor payloads', async () => {
    const bytes = await context.encodeContextSnapshotGlb(snapshot());
    const expanded = mutate(bytes, (j) => { object(array(j.accessors)[0]).count = 100_000_000; });
    await expect(context.decodeContextSnapshotGlb(expanded)).rejects.toThrow(/decoded geometry budget/);
  });

  it('refuses invalid UTF-8 instead of replacing source metadata', async () => {
    const bytes = await context.encodeContextSnapshotGlb(snapshot());
    const offset = Buffer.from(bytes).indexOf('test triangle');
    expect(offset).toBeGreaterThan(20);
    bytes[offset] = 255;
    await expect(context.decodeContextSnapshotGlb(bytes)).rejects.toThrow(/invalid GLB JSON/);
  });
});
