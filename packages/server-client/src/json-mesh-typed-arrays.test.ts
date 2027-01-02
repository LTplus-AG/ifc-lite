/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * JSON `parse`, `parseStream`, and `getCached` must hand out the typed arrays
 * `MeshData` already declares. Number arrays make `byteLength` undefined and
 * `indices.subarray` throw, which is what `splitMeshForStreaming` uses.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { IfcServerClient } from './client.js';
import type { MeshData, ParseResponse, StreamEvent } from './types.js';

const POSITIONS = [0, 0, 0, 1, 0, 0, 0, 1, 0];
const NORMALS = [0, 0, 1, 0, 0, 1, 0, 0, 1];
const INDICES = [0, 1, 2];

function jsonMesh(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    express_id: 42,
    ifc_type: 'IfcWall',
    positions: [...POSITIONS],
    normals: [...NORMALS],
    indices: [...INDICES],
    color: [0.5, 0.5, 0.5, 1],
    ...overrides,
  };
}

function parseBody(meshes: unknown[]): Record<string, unknown> {
  return {
    cache_key: `${'0'.repeat(64)}-default`,
    meshes,
    metadata: {},
    stats: { total_meshes: meshes.length },
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function frame(event: unknown): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function client(): IfcServerClient {
  return new IfcServerClient({ baseUrl: 'https://example.invalid' });
}

function stubFetch(response: Response | (() => Response)): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => (typeof response === 'function' ? response() : response)),
  );
}

function assertTypedMesh(mesh: MeshData): void {
  expect(mesh.positions).toBeInstanceOf(Float32Array);
  expect(mesh.normals).toBeInstanceOf(Float32Array);
  expect(mesh.indices).toBeInstanceOf(Uint32Array);
  expect(Array.from(mesh.positions)).toEqual(POSITIONS);
  expect(Array.from(mesh.normals)).toEqual(NORMALS);
  expect(Array.from(mesh.indices)).toEqual(INDICES);
}

/** The operations `splitMeshForStreaming` performs on a mesh it is about to cut. */
function assertStreamingUse(mesh: MeshData): void {
  expect(mesh.positions.byteLength).toBe(POSITIONS.length * 4);
  expect(mesh.normals.byteLength).toBe(NORMALS.length * 4);
  expect(Array.from(mesh.indices.subarray(0, 3))).toEqual(INDICES);
}

async function drain(gen: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('JSON mesh typed arrays', () => {
  it('parse() converts number arrays to typed arrays with the same values', async () => {
    stubFetch(jsonResponse(parseBody([jsonMesh()])));
    const result = await client().parse(new ArrayBuffer(4));
    expect(result.meshes).toHaveLength(1);
    assertTypedMesh(result.meshes[0]!);
    assertStreamingUse(result.meshes[0]!);
    expect(Array.isArray(result.meshes[0]!.color)).toBe(true);
  });

  it('parseStream() converts batch meshes to typed arrays with the same values', async () => {
    stubFetch(
      sseResponse([
        frame({ type: 'start', total_estimate: 1 }),
        frame({ type: 'batch', batch_number: 0, meshes: [jsonMesh()] }),
        frame({ type: 'complete', stats: { total_time_ms: 1 }, metadata: {} }),
      ]),
    );

    const events = await drain(client().parseStream(new ArrayBuffer(4)));
    const batch = events.find((e) => e.type === 'batch');
    expect(batch?.type).toBe('batch');
    if (batch?.type !== 'batch') throw new Error('expected a batch event');
    assertTypedMesh(batch.meshes[0]!);
    assertStreamingUse(batch.meshes[0]!);
  });

  it('getCached() converts number arrays to typed arrays with the same values', async () => {
    stubFetch(jsonResponse(parseBody([jsonMesh()])));
    const result = await client().getCached(`${'0'.repeat(64)}-default`);
    expect(result).not.toBeNull();
    assertTypedMesh(result!.meshes[0]!);
    assertStreamingUse(result!.meshes[0]!);
  });

  it('keeps the same typed-array objects when a mesh already has them', async () => {
    const positions = new Float32Array(POSITIONS);
    const normals = new Float32Array(NORMALS);
    const indices = new Uint32Array(INDICES);
    const mesh = {
      express_id: 42,
      ifc_type: 'IfcWall',
      positions,
      normals,
      indices,
      color: [0.5, 0.5, 0.5, 1] as [number, number, number, number],
    };
    const body = parseBody([mesh]) as unknown as ParseResponse;

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        ({
          ok: true,
          status: 200,
          json: async () => body,
        }) as unknown as Response,
      ),
    );

    const parsed = await client().parse(new ArrayBuffer(4));
    expect(parsed.meshes[0]!.positions).toBe(positions);
    expect(parsed.meshes[0]!.normals).toBe(normals);
    expect(parsed.meshes[0]!.indices).toBe(indices);

    const cached = await client().getCached(`${'0'.repeat(64)}-default`);
    expect(cached!.meshes[0]!.positions).toBe(positions);
    expect(cached!.meshes[0]!.normals).toBe(normals);
    expect(cached!.meshes[0]!.indices).toBe(indices);
  });

  it('leaves a missing or non-list buffer as it arrived', async () => {
    stubFetch(
      jsonResponse(
        parseBody([
          jsonMesh({ positions: undefined, normals: 'bad', indices: null }),
        ]),
      ),
    );
    const result = await client().parse(new ArrayBuffer(4));
    const mesh = result.meshes[0] as unknown as Record<string, unknown>;
    expect(mesh.positions).toBeUndefined();
    expect(mesh.normals).toBe('bad');
    expect(mesh.indices).toBeNull();
  });
});
