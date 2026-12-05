/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { drawBatchIndices, LOD1_FIRST_INSTANCE, NORMAL_MODES_FIRST_INSTANCE, partDraw, PartDraw, type LodPart } from './lod-parts.js';

const LOD0 = { label: 'lod0' } as unknown as GPUBuffer;
const LOD1 = { label: 'lod1' } as unknown as GPUBuffer;

function recorder() {
  const calls: string[] = [];
  const pass = {
    setVertexBuffer(_slot: number, buffer: GPUBuffer) { calls.push(`vertices ${(buffer as unknown as { label: string }).label}`); },
    setIndexBuffer(buffer: GPUBuffer, format: GPUIndexFormat) { calls.push(`bind ${(buffer as unknown as { label: string }).label} ${format}`); },
    drawIndexed(count: number, instances = 1, first = 0, _base = 0, firstInstance?: number) {
      calls.push(`draw ${first}+${count}${instances === 1 ? '' : ` x${instances}`}${firstInstance === undefined ? '' : ` @${firstInstance}`}`);
    },
  } as unknown as GPURenderPassEncoder;
  return { calls, pass };
}

/** A LOD1 draw carries its signal as first instance (main.wgsl.ts orients its faces toward the eye). */
const L = ` @${LOD1_FIRST_INSTANCE}`;

const box = (r: number): LodPart['bounds'] => ({ min: [0, 0, 0], max: [r, r, r] });
/** Three parts laid out back to back in both buffers; the middle one has no LOD1. */
const PARTS: LodPart[] = [
  { bounds: box(1), lod0Start: 0, lod0Count: 60, lod1: true, lod1Start: 0, lod1Count: 12 },
  { bounds: box(2), lod0Start: 60, lod0Count: 30, lod1: false, lod1Start: 12, lod1Count: 0 },
  { bounds: box(3), lod0Start: 90, lod0Count: 36, lod1: true, lod1Start: 12, lod1Count: 6 },
];
const RECORDS = { label: 'records' } as unknown as GPUBuffer;
const LOD1_RECORDS = { label: 'lod1-records' } as unknown as GPUBuffer;
const page = { vertexBuffer: RECORDS, indexBuffer: LOD0, indexFormat: 'uint16' as const, lod1IndexBuffer: LOD1, indexCount: 126, lodParts: PARTS };

describe('lod-parts', () => {
  it('decides a part as the draw loop decides a bucket batch: cull, then LOD1 when it has one', () => {
    assert.equal(partDraw(PARTS[0], 2, 4, 48), PartDraw.Skip);
    assert.equal(partDraw(PARTS[0], 20, 4, 48), PartDraw.Lod1);
    assert.equal(partDraw(PARTS[1], 20, 4, 48), PartDraw.Lod0, 'no LOD1 range: full detail');
    assert.equal(partDraw(PARTS[0], 60, 4, 48), PartDraw.Lod0);
    assert.equal(partDraw(PARTS[0], 2, 0, 0), PartDraw.Lod0, 'both thresholds off');
  });

  it('draws consecutive parts that chose the same buffer with one call', () => {
    const near = recorder();
    assert.equal(drawBatchIndices(near.pass, page, false, () => PartDraw.Lod0), 2);
    assert.deepEqual(near.calls, ['bind lod0 uint16', 'draw 0+126']);

    const mixed = recorder();
    const choice = [PartDraw.Lod1, PartDraw.Lod0, PartDraw.Lod1];
    assert.equal(drawBatchIndices(mixed.pass, page, false, (part) => choice[PARTS.indexOf(part)]), 3 * 2 + 1);
    assert.deepEqual(mixed.calls, ['bind lod1 uint16', `draw 0+12${L}`, 'bind lod0 uint16', 'draw 60+30', 'bind lod1 uint16', `draw 12+6${L}`]);

    const far = recorder();
    assert.equal(drawBatchIndices(far.pass, page, false, (part) => (part === PARTS[1] ? PartDraw.Skip : PartDraw.Lod1)), 2 + 1);
    assert.deepEqual(far.calls, ['bind lod1 uint16', `draw 0+18${L}`], 'the culled middle part has no LOD1 indices between its neighbours');

    const culled = recorder();
    assert.equal(drawBatchIndices(culled.pass, page, false, () => PartDraw.Skip), 0);
    assert.deepEqual(culled.calls, []);
  });

  it('draws nothing for a part whose LOD1 range is empty (every triangle collapsed), not its full detail (#11606)', () => {
    const empty: LodPart = { bounds: box(1), lod0Start: 0, lod0Count: 60, lod1: true, lod1Start: 0, lod1Count: 0 };
    assert.equal(partDraw(empty, 20, 4, 48), PartDraw.Lod1);
    const pass = recorder();
    assert.equal(drawBatchIndices(pass.pass, { vertexBuffer: RECORDS, indexBuffer: LOD0, indexFormat: 'uint16', indexCount: 60, lodParts: [empty] }, false, () => PartDraw.Lod1), 1,
      'no draw call, drawn at LOD1 (not culled)');
    assert.deepEqual(pass.calls, [], 'no LOD1 buffer to bind, and nothing drawn');
  });

  it('binds the LOD1 records for LOD1 runs and the page records back for the next LOD0 run (#11606)', () => {
    const own = recorder();
    const choice = [PartDraw.Lod1, PartDraw.Lod0, PartDraw.Lod1];
    drawBatchIndices(own.pass, { ...page, lod1VertexBuffer: LOD1_RECORDS }, false, (part) => choice[PARTS.indexOf(part)]);
    assert.deepEqual(own.calls, ['vertices lod1-records', 'bind lod1 uint16', `draw 0+12${L}`, 'vertices records', 'bind lod0 uint16', 'draw 60+30',
      'vertices lod1-records', 'bind lod1 uint16', `draw 12+6${L}`]);
  });

  it('draws a batch without parts as before: its LOD1 range in u32, or every index in its own format', () => {
    const lod1 = recorder();
    assert.equal(drawBatchIndices(lod1.pass, { vertexBuffer: RECORDS, indexBuffer: LOD0, lod1IndexBuffer: LOD1, lod1IndexCount: 9, indexCount: 30 }, true, () => PartDraw.Skip), 3);
    assert.deepEqual(lod1.calls, ['bind lod1 uint32', `draw 0+9${L}`]);
    const full = recorder();
    assert.equal(drawBatchIndices(full.pass, { vertexBuffer: RECORDS, indexBuffer: LOD0, indexFormat: 'uint16', indexCount: 30 }, false, () => PartDraw.Skip), 2);
    assert.deepEqual(full.calls, ['bind lod0 uint16', 'draw 0+30']);
  });

  it('signals orientation modes on full-detail draws of a page whose records carry them, never on LOD1 or other batches', () => {
    const modes = recorder();
    const choice = [PartDraw.Lod1, PartDraw.Lod0, PartDraw.Lod1];
    drawBatchIndices(modes.pass, { ...page, normalModes: true }, false, (part) => choice[PARTS.indexOf(part)]);
    assert.deepEqual(modes.calls, ['bind lod1 uint16', `draw 0+12${L}`, 'bind lod0 uint16', `draw 60+30 @${NORMAL_MODES_FIRST_INSTANCE}`, 'bind lod1 uint16', `draw 12+6${L}`]);
    const whole = recorder();
    drawBatchIndices(whole.pass, { vertexBuffer: RECORDS, indexBuffer: LOD0, indexFormat: 'uint16', indexCount: 30, normalModes: true }, false, () => PartDraw.Skip);
    assert.deepEqual(whole.calls, ['bind lod0 uint16', `draw 0+30 @${NORMAL_MODES_FIRST_INSTANCE}`]);
    const plain = recorder();
    drawBatchIndices(plain.pass, page, false, () => PartDraw.Lod0);
    assert.deepEqual(plain.calls, ['bind lod0 uint16', 'draw 0+126'], 'a page without modes draws exactly as before');
  });
});
