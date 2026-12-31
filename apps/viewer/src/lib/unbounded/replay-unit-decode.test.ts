/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ReadSourceBytes } from './duplicate-records.js';
import { EntityBlockIndex, type SerializedEntityBlocks } from './entity-block-index.js';
import { ReplayUnitBudgetError, resolveReplayUnits } from './replay-unit-decode.js';
import { scoutUnitScales } from './scout-unit-scales.js';
import { findStepRecordInBlock, scanStepRecordsBytes, type DecodedStepRecord } from './step-record-decode.js';
import { projectUnitReferences } from './step-unit-decode.js';

const enc = new TextEncoder();
const HEADER = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
const FOOTER = 'ENDSEC;\nEND-ISO-10303-21;\n';
const SCOUT_SEED_TYPES = new Set([
  'IFCUNITASSIGNMENT', 'IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT',
  'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCDERIVEDUNIT', 'IFCMONETARYUNIT', 'IFCCONTEXTDEPENDENTUNIT',
]);

interface BuiltModel {
  bytes: Uint8Array;
  maskedBytes: Uint8Array;
  blocks: SerializedEntityBlocks;
  projectIds: number[];
  scoutSeeds: number[];
  read: ReadSourceBytes;
  blockSizes: number[];
}

/** Build a synthetic IFC buffer with explicit block groupings and exact last-definition masking. */
function buildBlockedModel(blockLines: readonly (readonly string[])[]): BuiltModel {
  const parts: Uint8Array[] = [enc.encode(HEADER)];
  let pos = parts[0]!.byteLength;
  const recs: Array<{ id: number; upperType: string; start: number; end: number; blockIdx: number }> = [];
  const blockBounds: Array<{ minId: number; maxId: number; start: number; end: number }> = [];

  for (let b = 0; b < blockLines.length; b++) {
    const lines = blockLines[b]!;
    if (lines.length === 0) continue;
    let minId = Infinity, maxId = 0;
    const bStart = pos;
    for (const line of lines) {
      const encoded = enc.encode(`${line}\n`);
      const match = /^#(\d+)\s*=\s*([A-Z0-9_]+)/i.exec(line);
      if (!match) throw new Error(`Bad STEP line: ${line.slice(0, 60)}`);
      const id = Number(match[1]), upperType = match[2]!.toUpperCase();
      if (id < minId) minId = id;
      if (id > maxId) maxId = id;
      recs.push({ id, upperType, start: pos, end: pos + encoded.byteLength, blockIdx: b });
      parts.push(encoded);
      pos += encoded.byteLength;
    }
    blockBounds.push({ minId, maxId, start: bStart, end: pos });
  }
  parts.push(enc.encode(FOOTER));
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { bytes.set(p, off); off += p.byteLength; }

  const lastStartById = new Map<number, number>();
  for (const r of recs) lastStartById.set(r.id, r.start);
  const maskedBytes = bytes.slice();
  for (const r of recs) {
    if (lastStartById.get(r.id) !== r.start) maskedBytes.fill(0x20, r.start, r.end);
  }

  const index = new EntityBlockIndex();
  const blockSizes: number[] = [];
  for (const bb of blockBounds) {
    const len = bb.end - bb.start;
    blockSizes.push(len);
    index.appendBatch(
      Uint32Array.of(bb.minId), Uint32Array.of(bb.maxId),
      Uint32Array.of(bb.start >>> 0), Uint32Array.of(Math.floor(bb.start / 2 ** 32)),
      Uint32Array.of(len),
    );
  }
  const projectIds: number[] = [];
  const seenProjects = new Set<number>();
  const scoutSeeds: number[] = [];
  const seenSeeds = new Set<number>();
  for (const r of recs) {
    if (r.upperType === 'IFCPROJECT' && !seenProjects.has(r.id)) {
      seenProjects.add(r.id);
      projectIds.push(r.id);
    }
    if (SCOUT_SEED_TYPES.has(r.upperType) && !seenSeeds.has(r.id)) {
      seenSeeds.add(r.id);
      scoutSeeds.push(r.id);
    }
  }
  return {
    bytes,
    maskedBytes,
    blocks: index.finalize(),
    projectIds,
    scoutSeeds,
    blockSizes,
    read: async (s, e) => maskedBytes.slice(s, e),
  };
}

/** Exact pre-rewrite (`b69faa72959d`) descending lookup, parameterised with test budgets for differential testing. */
async function resolveOldReference(
  projectIds: Iterable<number>,
  scoutSeeds: () => AsyncIterable<number>,
  serialized: SerializedEntityBlocks,
  read: ReadSourceBytes,
  limits: { maxBlockBytes: number; maxReadBytes: number; maxUnitIds: number },
) {
  const blocks = EntityBlockIndex.fromSerialized(serialized);
  const units = new Map<number, DecodedStepRecord>();
  const probes = { remaining: limits.maxUnitIds * 16 };
  let visits = 0;
  let remaining = limits.maxReadBytes;
  let cached: { start: number; bytes: Uint8Array } | undefined;
  async function lookup(id: number): Promise<DecodedStepRecord | null> {
    if (++visits > limits.maxUnitIds) throw new RangeError('IFC replay unit reference budget exceeded');
    const spans = blocks.findSpansForId(id, probes).sort((a, b) => b.start - a.start);
    for (const { start, byteLength } of spans) {
      if (byteLength > limits.maxBlockBytes) throw new RangeError('IFC replay unit block exceeds read budget');
      if (cached?.start !== start) {
        remaining -= byteLength;
        if (remaining < 0) throw new RangeError('IFC replay unit read budget exceeded');
        cached = { start, bytes: await read(start, start + byteLength) };
      }
      const rec = findStepRecordInBlock(cached.bytes, id);
      if (rec) return rec;
    }
    return null;
  }
  let projectAssignment: number | undefined;
  let hasProject = false;
  for (const id of projectIds) {
    const rec = await lookup(id);
    if (rec?.upperType !== 'IFCPROJECT') continue;
    hasProject = true;
    [projectAssignment] = projectUnitReferences(rec);
    units.set(id, rec);
    break;
  }
  const pending = new Set<number>();
  function enqueue(id: number): void {
    pending.add(id);
    if (pending.size > limits.maxUnitIds) throw new RangeError('IFC replay unit reference budget exceeded');
  }
  if (projectAssignment !== undefined) enqueue(projectAssignment);
  else if (!hasProject) for await (const seed of scoutSeeds()) enqueue(seed);
  for (const id of pending) {
    if (units.has(id)) continue;
    const rec = await lookup(id);
    if (!rec || (id === projectAssignment && rec.upperType !== 'IFCUNITASSIGNMENT')) continue;
    units.set(id, rec);
    for (const ref of projectUnitReferences(rec)) enqueue(ref);
  }
  return scoutUnitScales(units, 'indexed');
}

/** Ground-truth oracle: full scan of masked bytes choosing the earliest surviving IFCPROJECT by byte offset. */
function oracleUnits(model: BuiltModel) {
  const all = new Map<number, DecodedStepRecord>();
  let earliestProject: { rec: DecodedStepRecord; offset: number } | undefined;
  scanStepRecordsBytes(model.maskedBytes, {
    onRecord(rec) {
      all.set(rec.expressId, rec);
      if (rec.upperType === 'IFCPROJECT' && (!earliestProject || rec.localOffset < earliestProject.offset)) {
        earliestProject = { rec, offset: rec.localOffset };
      }
    },
  });
  const units = new Map<number, DecodedStepRecord>();
  const pending = new Set<number>();
  let projectAssignment: number | undefined;
  if (earliestProject) {
    units.set(earliestProject.rec.expressId, earliestProject.rec);
    [projectAssignment] = projectUnitReferences(earliestProject.rec);
    if (projectAssignment !== undefined) pending.add(projectAssignment);
  } else {
    for (const seed of model.scoutSeeds) pending.add(seed);
  }
  for (const id of pending) {
    if (units.has(id)) continue;
    const rec = all.get(id);
    if (!rec || (id === projectAssignment && rec.upperType !== 'IFCUNITASSIGNMENT')) continue;
    units.set(id, rec);
    for (const ref of projectUnitReferences(rec)) pending.add(ref);
  }
  return scoutUnitScales(units, 'indexed');
}

async function* yieldIds(ids: readonly number[]) {
  for (const id of ids) yield id;
}

/** Build a virtual byte-reader model with huge filler blocks without allocating 66+ MiB of strings. */
function buildVirtualBudgetModel(specs: ReadonlyArray<{ minId: number; maxId: number; byteLength: number; lines?: readonly string[] }>) {
  const index = new EntityBlockIndex();
  const blockData = new Map<number, Uint8Array>();
  let offset = 0;
  for (const spec of specs) {
    const start = offset;
    if (spec.lines) {
      const encoded = enc.encode(`${spec.lines.join('\n')}\n`);
      const buf = new Uint8Array(Math.max(spec.byteLength, encoded.byteLength));
      buf.fill(0x20);
      buf.set(encoded, 0);
      blockData.set(start, buf);
      const len = buf.byteLength;
      index.appendBatch(
        Uint32Array.of(spec.minId), Uint32Array.of(spec.maxId),
        Uint32Array.of(start >>> 0), Uint32Array.of(Math.floor(start / 2 ** 32)),
        Uint32Array.of(len),
      );
      offset += len;
    } else {
      index.appendBatch(
        Uint32Array.of(spec.minId), Uint32Array.of(spec.maxId),
        Uint32Array.of(start >>> 0), Uint32Array.of(Math.floor(start / 2 ** 32)),
        Uint32Array.of(spec.byteLength),
      );
      offset += spec.byteLength;
    }
  }
  const empty3M = new Uint8Array(3 * 1024 * 1024).fill(0x20);
  const read: ReadSourceBytes = async (start, end) => {
    const existing = blockData.get(start);
    if (existing) return existing.subarray(0, end - start);
    const len = end - start;
    return len <= empty3M.byteLength ? empty3M.subarray(0, len) : new Uint8Array(len).fill(0x20);
  };
  return { blocks: index.finalize(), read };
}

describe('replay unit search (#14979)', () => {
  it('settles the fallback after the index confirms there is no project (#15458)', async () => {
    for (const [unit, expected] of [['', 1], ['#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);', 0.001]] as const) {
      const model = buildBlockedModel([['#1=IFCCARTESIANPOINT((0.,0.,0.));', ...(unit ? [unit] : [])]]);
      const units = await resolveReplayUnits(model.projectIds, () => yieldIds(model.scoutSeeds), model.blocks, model.read);
      assert.equal(units.lengthUnitPending, undefined);
      assert.equal(units.lengthUnitRefused, false);
      assert.equal(units.lengthScale, expected);
      assert.equal(units.planeAngleToRadians, Math.PI / 180);
    }
  });

  it('settles a missing sibling before millimetres only after indexed lookup without a project (#15458)', async () => {
    const sampled = ['#1=IFCUNITASSIGNMENT((#999,#2));', '#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'];
    const lookup = (middle: string[]) => {
      const model = buildBlockedModel([sampled, middle]);
      return resolveReplayUnits(model.projectIds, () => yieldIds([1, 2]), model.blocks, model.read);
    };

    const absent = await lookup([]);
    assert.equal(absent.lengthScale, 0.001);
    assert.equal(absent.lengthUnitPending, undefined);
    assert.equal(absent.lengthUnitRefused, false);

    // The same scout must defer to an earlier unit found outside both windows.
    const metres = await lookup(['#999=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);']);
    assert.equal(metres.lengthScale, 1);
    assert.equal(metres.lengthUnitPending, undefined);
    assert.equal(metres.lengthUnitRefused, false);

    // An unread block could still contain the first unit. Exhausting the budget cannot settle the miss.
    const unread = buildBlockedModel([sampled, ['#999=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);' + ' '.repeat(128)]]);
    await assert.rejects(
      resolveReplayUnits(unread.projectIds, () => yieldIds([1, 2]), unread.blocks, unread.read, { maxBlockBytes: 128 }),
      ReplayUnitBudgetError,
    );

    // A missing dependency of the selected unit keeps its scale provisional.
    for (const name of ['CUBIT', 'US SURVEY FOOT']) {
      const gap = await lookup([`#999=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'${name}',#1000);`]);
      assert.equal(gap.lengthUnitPending, true, name);
    }
  });

  it('skips later oversized non-project redefinition for both projectIds orders (case a)', async () => {
    const model = buildVirtualBudgetModel([
      {
        minId: 20, maxId: 22, byteLength: 256,
        lines: [
          "#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#21);",
          '#21=IFCUNITASSIGNMENT((#22));',
          '#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
        ],
      },
      { minId: 10, maxId: 10, byteLength: 128, lines: [] }, // shadowed #10=IFCPROJECT(old)
      { minId: 10, maxId: 10, byteLength: 5 * 1024 * 1024 }, // >4 MiB #10=IFCCARTESIANPOINTLIST3D
    ]);
    for (const order of [[10, 20], [20, 10]]) {
      const units = await resolveReplayUnits(order, () => yieldIds([]), model.blocks, model.read);
      assert.equal(units.lengthScale, 0.001, `order ${order.join(',')}`);
    }
  });

  it('ignores an earlier oversized masked project definition (case b, L5)', async () => {
    const model = buildVirtualBudgetModel([
      { minId: 10, maxId: 10, byteLength: 5 * 1024 * 1024 }, // masked >4 MiB #10 point list
      {
        minId: 10, maxId: 22, byteLength: 256,
        lines: [
          "#10=IFCPROJECT('0000000000000000000010',$,'MM',$,$,$,$,$,#21);",
          '#21=IFCUNITASSIGNMENT((#22));',
          '#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
        ],
      },
    ]);
    const units = await resolveReplayUnits([10], () => yieldIds([]), model.blocks, model.read);
    assert.equal(units.lengthScale, 0.001);
  });

  it('ignores an earlier oversized block that only spans an unreplaced project ID (case c, ASTRA 3)', async () => {
    const model = buildVirtualBudgetModel([
      { minId: 10, maxId: 30, byteLength: 5 * 1024 * 1024 }, // >4 MiB [#10, #30] spanning #20
      {
        minId: 20, maxId: 21, byteLength: 256,
        lines: [
          "#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#21);",
          '#21=IFCUNITASSIGNMENT((#22));',
        ],
      },
      { minId: 22, maxId: 30, byteLength: 128, lines: ['#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'] },
    ]);
    const units = await resolveReplayUnits([20], () => yieldIds([]), model.blocks, model.read);
    assert.equal(units.lengthScale, 0.001);
  });

  it('refuses when an earlier oversized block could hold an earlier surviving project (case d)', async () => {
    const model = buildVirtualBudgetModel([
      { minId: 10, maxId: 10, byteLength: 5 * 1024 * 1024 }, // unsettled >4 MiB #10
      {
        minId: 20, maxId: 22, byteLength: 256,
        lines: [
          "#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#21);",
          '#21=IFCUNITASSIGNMENT((#22));',
          '#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
        ],
      },
    ]);
    await assert.rejects(
      resolveReplayUnits([10, 20], () => yieldIds([]), model.blocks, model.read),
      ReplayUnitBudgetError,
    );
  });

  it('resolves early project and early units ahead of 22 x 3 MiB trailing bracketing blocks (case e, L5)', async () => {
    const specs: Parameters<typeof buildVirtualBudgetModel>[0] = [
      { minId: 20, maxId: 20, byteLength: 128, lines: ["#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#100);"] },
      {
        minId: 100, maxId: 101, byteLength: 256,
        lines: ['#100=IFCUNITASSIGNMENT((#101));', '#101=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'],
      },
      ...Array.from({ length: 22 }, () => ({ minId: 10, maxId: 200, byteLength: 3 * 1024 * 1024 })),
    ];
    const model = buildVirtualBudgetModel(specs);
    let scanned = 0;
    const units = await resolveReplayUnits([20], () => yieldIds([]), model.blocks, model.read, { onScan: b => { scanned += b; } });
    assert.equal(units.lengthScale, 0.001);
    assert.ok(scanned < 1024 * 1024, `expected <1 MiB scanned, got ${scanned}`);
  });

  it('resolves early units with late project across 11 x 3 MiB blocks without double-reading (ASTRA 2 #1)', async () => {
    const specs: Parameters<typeof buildVirtualBudgetModel>[0] = [
      {
        minId: 21, maxId: 100, byteLength: 256,
        lines: ['#21=IFCUNITASSIGNMENT((#100));', '#100=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'],
      },
      ...Array.from({ length: 11 }, () => ({ minId: 10, maxId: 30, byteLength: 3 * 1024 * 1024 })),
      { minId: 20, maxId: 20, byteLength: 128, lines: ["#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#21);"] },
    ];
    const model = buildVirtualBudgetModel(specs);
    let scanned = 0;
    const units = await resolveReplayUnits([20], () => yieldIds([]), model.blocks, model.read, { onScan: b => { scanned += b; } });
    assert.equal(units.lengthScale, 0.001);
    assert.ok(scanned <= 34 * 1024 * 1024, `expected <=34 MiB scanned, got ${scanned}`);
  });

  it('batches 1,024 earlier project IDs per block instead of rescanning per ID (ASTRA 2 #2)', async () => {
    const oldProjectIds = Array.from({ length: 1024 }, (_, i) => 1001 + i);
    const tailReplacements = [
      ...oldProjectIds.map(id => `#${id}=IFCPERSON($,'P',$,$,$,$,$,$);`),
      "#2025=IFCPROJECT('0000000000000000002025',$,'MM',$,$,$,$,$,#2026);",
      '#2026=IFCUNITASSIGNMENT((#2027));',
      '#2027=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    ];
    const specs: Parameters<typeof buildVirtualBudgetModel>[0] = [
      { minId: 1001, maxId: 2024, byteLength: 64 * 1024, lines: [] }, // shadowed earlier projects
      ...Array.from({ length: 12 }, () => ({ minId: 10, maxId: 3000, byteLength: 3 * 1024 * 1024 })),
      { minId: 1001, maxId: 2027, byteLength: 64 * 1024, lines: tailReplacements },
    ];
    const model = buildVirtualBudgetModel(specs);
    let scanned = 0;
    const units = await resolveReplayUnits(
      [...oldProjectIds, 2025], () => yieldIds([]), model.blocks, model.read,
      { onScan: b => { scanned += b; } },
    );
    assert.equal(units.lengthScale, 0.001);
    assert.ok(scanned <= 10 * 1024 * 1024, `expected <=10 MiB scanned, got ${scanned}`);
  });

  it('batches project block lookup instead of burning >65,536 probes on 1,024 high project IDs x 65 blocks (ASTRA 2 #1b)', async () => {
    const highProjectIds = Array.from({ length: 1024 }, (_, i) => 1001 + i);
    const tailPeople = highProjectIds.map(id => `#${id}=IFCPERSON($,'P',$,$,$,$,$,$);`);
    const specs: Parameters<typeof buildVirtualBudgetModel>[0] = [
      {
        minId: 20, maxId: 22, byteLength: 256,
        lines: [
          "#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#21);",
          '#21=IFCUNITASSIGNMENT((#22));',
          '#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
        ],
      },
      // 65 small blocks bracketing only #1001..2024: per-ID probing would spend 1,024 x 65 = 66,560 > 65,536 probes.
      ...Array.from({ length: 65 }, () => ({ minId: 1001, maxId: 2024, byteLength: 256 })),
      { minId: 1001, maxId: 2024, byteLength: 64 * 1024, lines: tailPeople },
    ];
    const model = buildVirtualBudgetModel(specs);
    let scanCalls = 0;
    const units = await resolveReplayUnits(
      [20, ...highProjectIds], () => yieldIds([]), model.blocks, model.read,
      { onScan: () => { scanCalls++; } },
    );
    assert.equal(units.lengthScale, 0.001);
    assert.equal(scanCalls, 1, 'finds #20 in Block 0 without reading any of the 65 high-ID blocks');
  });

  it('scans once when 4,095 unrelated IFCSIUNITs overflow cachedUnits inside the project block (ASTRA 3 a)', async () => {
    const lines: string[] = ["#1=IFCPROJECT('0000000000000000000001',$,'MM',$,$,$,$,$,#4097);"];
    for (let id = 2; id <= 4096; id++) lines.push(`#${id}=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);`);
    lines.push('#4097=IFCUNITASSIGNMENT((#4098));');
    lines.push('#4098=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);');
    const model = buildBlockedModel([lines]);
    assert.ok(model.blockSizes[0]! < 256 * 1024, 'block fits under 256 KiB');
    let scanCalls = 0, bytesScanned = 0;
    const units = await resolveReplayUnits(model.projectIds, () => yieldIds([]), model.blocks, model.read, {
      onScan: b => { scanCalls++; bytesScanned += b; },
    });
    assert.equal(units.lengthScale, 0.001);
    assert.equal(scanCalls, 1, 'block must be read and scanned exactly once');
    assert.equal(bytesScanned, model.blockSizes[0]);
  });

  it('does not re-read an overflowed block for missing IDs in later blocks (ASTRA 2 #3)', async () => {
    const firstBlock: string[] = ["#1=IFCPROJECT('0000000000000000000001',$,'MM',$,$,$,$,$,#4097);"];
    for (let id = 2; id <= 4096; id++) firstBlock.push(`#${id}=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);`);
    firstBlock.push('#4099=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);'); // overflows cachedUnits and spans #4097 & #4098
    const model = buildBlockedModel([
      firstBlock,
      ['#4097=IFCUNITASSIGNMENT((#4098));'],
      ['#4098=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'],
    ]);
    let scanCalls = 0, bytesScanned = 0;
    const units = await resolveReplayUnits(model.projectIds, () => yieldIds([]), model.blocks, model.read, {
      onScan: b => { scanCalls++; bytesScanned += b; },
    });
    assert.equal(units.lengthScale, 0.001);
    assert.equal(scanCalls, 3, 'Block 0, Block 1, Block 2 each scanned once (no triple-read of overflowed Block 0)');
    assert.equal(bytesScanned, model.blockSizes[0]! + model.blockSizes[1]! + model.blockSizes[2]!);
  });

  it('resolves early project with late units behind 22 x 3 MiB filler blocks (ASTRA 3 b)', async () => {
    const specs: Parameters<typeof buildVirtualBudgetModel>[0] = [
      { minId: 20, maxId: 20, byteLength: 128, lines: ["#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#100);"] },
      ...Array.from({ length: 22 }, () => ({ minId: 10, maxId: 200, byteLength: 3 * 1024 * 1024 })),
      {
        minId: 100, maxId: 101, byteLength: 256,
        lines: ['#100=IFCUNITASSIGNMENT((#101));', '#101=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'],
      },
    ];
    const model = buildVirtualBudgetModel(specs);
    let scanned = 0;
    const units = await resolveReplayUnits([20], () => yieldIds([]), model.blocks, model.read, { onScan: b => { scanned += b; } });
    assert.equal(units.lengthScale, 0.001);
    assert.ok(scanned <= 10 * 1024 * 1024, `expected <=10 MiB scanned, got ${scanned}`);
  });

  it('keeps full 64 MiB descending reach for units ~51 MiB before the tail (ARMY LEAD change)', async () => {
    const specs: Parameters<typeof buildVirtualBudgetModel>[0] = [
      { minId: 20, maxId: 20, byteLength: 128, lines: ["#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#100);"] },
      ...Array.from({ length: 5 }, () => ({ minId: 10, maxId: 200, byteLength: 3 * 1024 * 1024 })),
      {
        minId: 100, maxId: 101, byteLength: 256,
        lines: ['#100=IFCUNITASSIGNMENT((#101));', '#101=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'],
      },
      ...Array.from({ length: 17 }, () => ({ minId: 10, maxId: 200, byteLength: 3 * 1024 * 1024 })),
    ];
    const model = buildVirtualBudgetModel(specs);
    const units = await resolveReplayUnits([20], () => yieldIds([]), model.blocks, model.read);
    assert.equal(units.lengthScale, 0.001);
  });

  it('handles masked oversized unit assignment replaced by non-unit in same block and across blocks (ASTRA 3 c)', async () => {
    // Same-block: #20 -> #21 and surviving #21=IFCPERSON in one readable block behind masked >4 MiB #21.
    const sameBlock = buildVirtualBudgetModel([
      { minId: 21, maxId: 21, byteLength: 5 * 1024 * 1024 },
      {
        minId: 20, maxId: 21, byteLength: 256,
        lines: [
          "#20=IFCPROJECT('0000000000000000000020',$,'P',$,$,$,$,$,#21);",
          "#21=IFCPERSON($,'NotAnAssignment',$,$,$,$,$,$);",
        ],
      },
    ]);
    let sameScans = 0;
    const sameRes = await resolveReplayUnits([20], () => yieldIds([]), sameBlock.blocks, sameBlock.read, { onScan: () => { sameScans++; } });
    assert.equal(sameRes.lengthScale, 1);
    assert.equal(sameScans, 1);

    // Cross-block (>512 non-unit records in an already-scanned block):
    // surviving #21=IFCPERSON sits in Block 0 (scanned during Phase 1 for shadowed #10),
    // masked >4 MiB #21 in Block 1, surviving #20 -> #21 in Block 2.
    const saturatedLines = [
      "#21=IFCPERSON($,'NotAnAssignment',$,$,$,$,$,$);",
      ...Array.from({ length: 520 }, (_, i) => `#${1000 + i}=IFCCARTESIANPOINT((${i}.,0.,0.));`),
    ];
    const crossBlock = buildVirtualBudgetModel([
      { minId: 10, maxId: 2000, byteLength: 32 * 1024, lines: saturatedLines },
      { minId: 21, maxId: 21, byteLength: 5 * 1024 * 1024 },
      {
        minId: 10, maxId: 20, byteLength: 256,
        lines: [
          "#10=IFCPERSON($,'OldProj',$,$,$,$,$,$);",
          "#20=IFCPROJECT('0000000000000000000020',$,'P',$,$,$,$,$,#21);",
        ],
      },
    ]);
    const crossRes = await resolveReplayUnits([10, 20], () => yieldIds([]), crossBlock.blocks, crossBlock.read);
    assert.equal(crossRes.lengthScale, 1);

    // Condition 2: if main budget runs out when re-reading the scanned block for cross-block non-unit #21, refuse clearly.
    await assert.rejects(
      resolveReplayUnits([10, 20], () => yieldIds([]), crossBlock.blocks, crossBlock.read, {
        maxReadBytes: 1024, // Block 0 (32 KiB) exceeds remaining main budget during Pass 2B re-read
        nearReadBytes: 0,
      }),
      { name: 'ReplayUnitBudgetError', message: 'IFC replay unit read budget exceeded' },
    );

    // ASTRA 2 #2: tail block with >512 non-units including surviving #21=IFCPERSON scanned in Pass 1B must be
    // checked in its natural tail/nearest position before exhausting 64 MiB across 24 x 3 MiB earlier blocks.
    const tailHeavyModel = buildVirtualBudgetModel([
      ...Array.from({ length: 24 }, () => ({ minId: 21, maxId: 29, byteLength: 3 * 1024 * 1024 })), // 72 MiB [21,29]
      ...Array.from({ length: 3 }, () => ({ minId: 10, maxId: 20, byteLength: 3 * 1024 * 1024 })), // 9 MiB [10,20]
      { minId: 20, maxId: 20, byteLength: 256, lines: ["#20=IFCPROJECT('0000000000000000000020',$,'P',$,$,$,$,$,#21);"] },
      { minId: 19, maxId: 2000, byteLength: 32 * 1024, lines: saturatedLines },
    ]);
    let tailScanned = 0;
    const tailRes = await resolveReplayUnits([20], () => yieldIds([]), tailHeavyModel.blocks, tailHeavyModel.read, {
      onScan: b => { tailScanned += b; },
    });
    assert.equal(tailRes.lengthScale, 1);
    assert.ok(tailScanned < 10 * 1024 * 1024, `expected <10 MiB scanned without reading 72 MiB prefix, got ${tailScanned}`);
  });

  it('does not re-read a 2.5 MiB head on 2^27-aliased non-unit IDs (ASTRA 2 round 2 #1)', async () => {
    const headLines = [
      "#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#100);",
      "#134217828=IFCPERSON($,'Alias100',$,$,$,$,$,$);", // 100 + 2^27
      "#134217829=IFCPERSON($,'Alias101',$,$,$,$,$,$);", // 101 + 2^27
      ...Array.from({ length: 518 }, (_, i) => `#${1000 + i}=IFCCARTESIANPOINT((${i}.,0.,0.));`),
    ];
    const model = buildVirtualBudgetModel([
      { minId: 20, maxId: 134217829, byteLength: Math.floor(2.5 * 1024 * 1024), lines: headLines },
      { minId: 100, maxId: 100, byteLength: 256, lines: ['#100=IFCUNITASSIGNMENT((#101));'] },
      { minId: 101, maxId: 101, byteLength: 1024 * 1024, lines: ['#101=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'] },
      ...Array.from({ length: 24 }, () => ({ minId: 90, maxId: 110, byteLength: 3 * 1024 * 1024 })),
    ]);
    let scanned = 0;
    const units = await resolveReplayUnits([20], () => yieldIds([]), model.blocks, model.read, {
      onScan: b => { scanned += b; },
    });
    assert.equal(units.lengthScale, 0.001);
    assert.ok(scanned < 4 * 1024 * 1024, `head must not be re-read on 2^27 alias, scanned=${scanned}`);

    // Also verify proven-miss retention even when exact-presence storage cap is 0 bytes.
    let zeroCapScanned = 0;
    const zeroCap = await resolveReplayUnits([20], () => yieldIds([]), model.blocks, model.read, {
      onScan: b => { zeroCapScanned += b; },
      maxPresenceBytes: 0,
    });
    assert.equal(zeroCap.lengthScale, 0.001);
    assert.ok(zeroCapScanned < 7 * 1024 * 1024, `proven misses prevent double head re-read, scanned=${zeroCapScanned}`);
  });

  it('bounds probe work and avoids per-block Set rebuilds on 4,093 masked project IDs across 40,000 blocks (ASTRA 2 round 2 #2)', async () => {
    const maskedIds = Array.from({ length: 4093 }, (_, i) => 1001 + i);
    const liveId = 5094;
    const tailLines = [
      ...maskedIds.map(id => `#${id}=IFCPERSON($,'P',$,$,$,$,$,$);`),
      `#${liveId}=IFCPROJECT('0000000000000000005094',$,'MM',$,$,$,$,$,#5095);`,
      '#5095=IFCUNITASSIGNMENT((#5096));',
      '#5096=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    ];
    const specs: Parameters<typeof buildVirtualBudgetModel>[0] = [
      ...Array.from({ length: 40_000 }, () => ({ minId: 1, maxId: 1_000_000, byteLength: 128 })),
      { minId: 1001, maxId: 5096, byteLength: 256 * 1024, lines: tailLines },
    ];
    const model = buildVirtualBudgetModel(specs);
    let scanned = 0;
    let stats: { probes: number; blockedRebuilds: number; waveInspections: number } | undefined;
    const units = await resolveReplayUnits([...maskedIds, liveId], () => yieldIds([]), model.blocks, model.read, {
      onScan: b => { scanned += b; },
      onStats: s => { stats = s; },
    });
    assert.equal(units.lengthScale, 0.001);
    assert.equal(scanned, 40_000 * 128 + 256 * 1024);
    assert.ok(stats && stats.probes <= 65_536 && stats.blockedRebuilds === 0);

    // Exceeding the 65,536 probe budget across actual index visits must refuse cleanly without scanning 2^21 entries.
    const tooMany = buildVirtualBudgetModel([
      ...Array.from({ length: 70_000 }, () => ({ minId: 1, maxId: 1_000_000, byteLength: 64 })),
      { minId: 1001, maxId: 5096, byteLength: 256 * 1024, lines: tailLines },
    ]);
    await assert.rejects(
      resolveReplayUnits([...maskedIds, liveId], () => yieldIds([]), tooMany.blocks, tooMany.read),
      ReplayUnitBudgetError,
    );

    // Miss probes across waves must be charged against the shared probe budget (not only hit counts).
    // 120 distinct-minId groups of [1 hit [10+g,1000] + 7 misses [10+g,150]] yield ~121 hits/wave but ~1,200 real
    // index probes/wave: under maxUnitIds=100 (1,600 probes), Phase 1 + Phase 2 exceed 1,600 real probes while total hits < 400.
    const missHeavy = buildVirtualBudgetModel([
      { minId: 1, maxId: 1000, byteLength: 256, lines: ["#200=IFCPROJECT('0000000000000000000200',$,'MM',$,$,$,$,$,#201);"] },
      ...Array.from({ length: 120 * 8 }, (_, idx) => {
        const minId = 10 + Math.floor(idx / 8);
        return idx % 8 === 0
          ? { minId, maxId: 1000, byteLength: 64 }
          : { minId, maxId: 150, byteLength: 64 };
      }),
      { minId: 201, maxId: 201, byteLength: 256, lines: ['#201=IFCUNITASSIGNMENT((#202));'] },
      { minId: 202, maxId: 202, byteLength: 256, lines: ['#202=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'] },
    ]);
    await assert.rejects(
      resolveReplayUnits([200], () => yieldIds([]), missHeavy.blocks, missHeavy.read, { maxUnitIds: 100 }),
      ReplayUnitBudgetError,
    );
  });

  it('resolves early project in block 0 without materializing 300 [19,23] brackets or 70,000 high-ID tail blocks (ASTRA 2 R3 #1, ASTRA 1 R4 #1)', async () => {
    const highIds = Array.from({ length: 1024 }, (_, i) => 1001 + i);
    const model = buildVirtualBudgetModel([
      {
        minId: 20, maxId: 22, byteLength: 256,
        lines: [
          "#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#21);",
          '#21=IFCUNITASSIGNMENT((#22));',
          '#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
        ],
      },
      ...Array.from({ length: 300 }, () => ({ minId: 19, maxId: 23, byteLength: 64 })),
      ...Array.from({ length: 70_000 }, () => ({ minId: 1001, maxId: 2024, byteLength: 64 })),
    ]);
    for (const order of [[20, ...highIds], [1001, 20, ...highIds.slice(1)]]) {
      let scanned = 0;
      let stats: { probes: number; blockedRebuilds: number; waveInspections: number } | undefined;
      const units = await resolveReplayUnits(order, () => yieldIds([]), model.blocks, model.read, {
        onScan: b => { scanned += b; },
        onStats: s => { stats = s; },
      });
      assert.equal(units.lengthScale, 0.001);
      assert.equal(scanned, 256);
      assert.ok(stats && stats.probes < 100, `expected <100 probes via best-first start search, got ${stats?.probes}`);
    }
  });

  it('decodes all unresolved project replacements in a shared trailing block after multiple oversized masked projects (ASTRA 1 R4 #2, L5)', async () => {
    const model = buildVirtualBudgetModel([
      { minId: 10, maxId: 10, byteLength: 5 * 1024 * 1024 },
      { minId: 20, maxId: 20, byteLength: 5 * 1024 * 1024 },
      {
        minId: 9, maxId: 32, byteLength: 256,
        lines: [
          '#9=IFCCARTESIANPOINT((0.,0.,0.));',
          "#30=IFCPROJECT('0000000000000000000030',$,'MM',$,$,$,$,$,#31);",
          '#31=IFCUNITASSIGNMENT((#32));',
          '#32=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
        ],
      },
      {
        minId: 10, maxId: 20, byteLength: 256,
        lines: [
          "#10=IFCPERSON($,'R10',$,$,$,$,$,$);",
          "#20=IFCPERSON($,'R20',$,$,$,$,$,$);",
        ],
      },
    ]);
    let scanned = 0;
    const units = await resolveReplayUnits([10, 20, 30], () => yieldIds([]), model.blocks, model.read, {
      onScan: b => { scanned += b; },
    });
    assert.equal(units.lengthScale, 0.001);
    assert.equal(scanned, 512);
  });

  it('prunes heap subtrees live against resolved IDs in Pass 1B and narrowed blocked IDs in Pass 1A (ASTRA 1 R5)', async () => {
    // Pass 1B variant: 33 x 256 KiB [19,23] misses exhaust 8 MiB near budget before #20, then 70k [1000,1002] misses + live #1001.
    const pass1BModel = buildVirtualBudgetModel([
      ...Array.from({ length: 33 }, () => ({ minId: 19, maxId: 23, byteLength: 256 * 1024 })),
      {
        minId: 20, maxId: 22, byteLength: 256,
        lines: [
          "#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#21);",
          '#21=IFCUNITASSIGNMENT((#22));',
          '#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
        ],
      },
      ...Array.from({ length: 70_000 }, () => ({ minId: 1000, maxId: 1002, byteLength: 64 })),
      { minId: 1001, maxId: 1001, byteLength: 256, lines: ["#1001=IFCPROJECT('0000000000000000001001',$,'M',$,$,$,$,$,#1002);"] },
    ]);
    let stats1B: { probes: number; blockedRebuilds: number; waveInspections: number } | undefined;
    const res1B = await resolveReplayUnits([20, 1001], () => yieldIds([]), pass1BModel.blocks, pass1BModel.read, {
      onStats: s => { stats1B = s; },
    });
    assert.equal(res1B.lengthScale, 0.001);
    assert.ok(stats1B && stats1B.probes < 500, `Pass 1B must prune 70k [1000,1002] misses after resolving #1001, got ${stats1B?.probes}`);

    // Pass 1A variant: masked 5 MiB #10, live #20 with units, 70k [1000,1002] blocks + later #1001, final #10 project.
    const pass1AModel = buildVirtualBudgetModel([
      { minId: 10, maxId: 10, byteLength: 5 * 1024 * 1024 },
      {
        minId: 20, maxId: 22, byteLength: 256,
        lines: [
          "#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#21);",
          '#21=IFCUNITASSIGNMENT((#22));',
          '#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
        ],
      },
      ...Array.from({ length: 70_000 }, () => ({ minId: 1000, maxId: 1002, byteLength: 64 })),
      { minId: 1001, maxId: 1001, byteLength: 256, lines: ["#1001=IFCPROJECT('0000000000000000001001',$,'M',$,$,$,$,$,#1002);"] },
      { minId: 10, maxId: 10, byteLength: 256, lines: ["#10=IFCPROJECT('0000000000000000000010',$,'M',$,$,$,$,$,#11);"] },
    ]);
    for (const order of [[10, 20, 1001], [1001, 20, 10]] as const) {
      let scanned1A = 0;
      let stats1A: { probes: number; blockedRebuilds: number; waveInspections: number } | undefined;
      const res1A = await resolveReplayUnits(order, () => yieldIds([]), pass1AModel.blocks, pass1AModel.read, {
        onScan: b => { scanned1A += b; },
        onStats: s => { stats1A = s; },
      });
      assert.equal(res1A.lengthScale, 0.001, `order=${order.join(',')}`);
      assert.equal(scanned1A, 512, `order=${order.join(',')}`);
      assert.ok(stats1A && stats1A.probes < 500, `Pass 1A (${order.join(',')}) must narrow to blocked #10 and skip 70k tail, got ${stats1A?.probes}`);
    }
  });

  it('does not spend descending budget on an early masked project ID before reading a live second project (L5)', async () => {
    const model = buildVirtualBudgetModel([
      { minId: 100, maxId: 100, byteLength: 256 }, // masked old #100=IFCPROJECT
      {
        minId: 20, maxId: 22, byteLength: 256,
        lines: [
          "#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#21);",
          '#21=IFCUNITASSIGNMENT((#22));',
          '#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
        ],
      },
      ...Array.from({ length: 25 }, (_, i) => (
        i === 2
          ? { minId: 90, maxId: 110, byteLength: 3 * 1024 * 1024, lines: ["#100=IFCWALL('1',$,'W',$,$,$,$,$,$);"] }
          : { minId: 90, maxId: 110, byteLength: 3 * 1024 * 1024 }
      )),
    ]);
    for (const order of [[100, 20], [20, 100]] as const) {
      let scanned = 0;
      const units = await resolveReplayUnits(order, () => yieldIds([]), model.blocks, model.read, {
        onScan: b => { scanned += b; },
      });
      assert.equal(units.lengthScale, 0.001, `order=${order.join(',')}`);
      assert.equal(scanned, 512, `order=${order.join(',')} must read only b0+b1 (512 B), scanned=${scanned}`);
    }
  });

  it('skips blockedBeforeProject rebuilds in descending Pass 1B with leading oversized ranges (ASTRA 2 R3 #2)', async () => {
    const projectIds = Array.from({ length: 400 }, (_, i) => 1001 + i);
    const model = buildVirtualBudgetModel([
      ...Array.from({ length: 4_000 }, () => ({ minId: 1, maxId: 10_000, byteLength: 5 * 1024 * 1024 })),
      ...projectIds.map(id => ({
        minId: id, maxId: id, byteLength: 256,
        lines: [`#${id}=IFCPROJECT('000000000000000000${String(id).padStart(4, '0')}',$,'MM',$,$,$,$,$,#9000);`],
      })),
      {
        minId: 9000, maxId: 9001, byteLength: 256,
        lines: ['#9000=IFCUNITASSIGNMENT((#9001));', '#9001=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'],
      },
    ]);
    let scanned = 0;
    let stats: { probes: number; blockedRebuilds: number; waveInspections: number } | undefined;
    const units = await resolveReplayUnits(projectIds, () => yieldIds([]), model.blocks, model.read, {
      nearReadBytes: 0,
      onScan: b => { scanned += b; },
      onStats: s => { stats = s; },
    });
    assert.equal(units.lengthScale, 0.001);
    assert.equal(scanned, (400 + 1) * 256);
    assert.equal(stats?.blockedRebuilds, 0);
  });

  it('consumes only newly found wave records across 40,000 empty scout-seed reads (ASTRA 2 R3 #3)', async () => {
    const seeds = Array.from({ length: 4094 }, (_, i) => 1001 + i);
    const model = buildVirtualBudgetModel([
      ...Array.from({ length: 40_000 }, () => ({ minId: 1, maxId: 1_000_000, byteLength: 128 })),
      { minId: 5094, maxId: 5094, byteLength: 256, lines: ['#5094=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'] },
    ]);
    let scanned = 0;
    let stats: { probes: number; blockedRebuilds: number; waveInspections: number } | undefined;
    const units = await resolveReplayUnits([], () => yieldIds(seeds), model.blocks, model.read, {
      onScan: b => { scanned += b; },
      onStats: s => { stats = s; },
    });
    assert.equal(units.lengthScale, 0.001);
    assert.equal(scanned, 40_000 * 128 + 256);
    assert.equal(stats?.waveInspections, 1);
  });

  it('refuses cleanly instead of guessing metres when >64 MiB separates a mid-file project from both ends', async () => {
    const specs: Parameters<typeof buildVirtualBudgetModel>[0] = [
      ...Array.from({ length: 4 }, () => ({ minId: 10, maxId: 30, byteLength: 3 * 1024 * 1024 })), // 12 MiB (> 8 MiB near)
      {
        minId: 20, maxId: 22, byteLength: 256,
        lines: [
          "#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#21);",
          '#21=IFCUNITASSIGNMENT((#22));',
          '#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
        ],
      },
      ...Array.from({ length: 22 }, () => ({ minId: 10, maxId: 30, byteLength: 3 * 1024 * 1024 })), // 66 MiB (> 64 MiB main)
    ];
    const model = buildVirtualBudgetModel(specs);
    await assert.rejects(
      resolveReplayUnits([20], () => yieldIds([]), model.blocks, model.read),
      { name: 'ReplayUnitBudgetError', message: 'IFC replay unit read budget exceeded' },
    );
  });

  it('dominates the old b69faa72959d lookup across 500 seeded random models with small budgets (Condition 1)', async () => {
    let seed = 0x14979_2026;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const randInt = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    const unitSpecs = [
      { tag: 'mm', line: (id: number) => `#${id}=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);` },
      { tag: 'cm', line: (id: number) => `#${id}=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);` },
      { tag: 'm', line: (id: number) => `#${id}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);` },
      { tag: 'dam', line: (id: number) => `#${id}=IFCSIUNIT(*,.LENGTHUNIT.,.DECA.,.METRE.);` },
    ];

    const limits = { maxBlockBytes: 900, maxReadBytes: 2600, nearReadBytes: 500, maxCachedUnits: 8, maxUnitIds: 128 };
    let bothMatched = 0, oldWrongNewRight = 0, oldRefusedNewRight = 0, bothRefused = 0, cacheOverflows = 0;

    for (let trial = 0; trial < 500; trial++) {
      const numBlocks = randInt(4, 14);
      const blocks: string[][] = Array.from({ length: numBlocks }, () => []);
      const hasProject = rand() < 0.85;
      const numProjects = hasProject ? (rand() < 0.45 ? 1 : randInt(2, 3)) : 0;

      let nextId = 40;
      for (let p = 0; p < numProjects; p++) {
        const projId = 10 + p * 10;
        const assignId = nextId++;
        const unitId = nextId++;
        const spec = unitSpecs[randInt(0, unitSpecs.length - 1)]!;
        const projBlock = randInt(0, numBlocks - 1);
        const unitBlock = rand() < 0.4 ? projBlock : randInt(0, numBlocks - 1);
        blocks[projBlock]!.push(`#${projId}=IFCPROJECT('00000000000000000000${projId}',$,'P${p}',$,$,$,$,$,#${assignId});`);
        // Optional duplicate redefinition (as project or as non-unit)
        if (rand() < 0.5 && projBlock < numBlocks - 1) {
          const redefBlock = randInt(projBlock + 1, numBlocks - 1);
          if (rand() < 0.6) {
            const assignId2 = nextId++, unitId2 = nextId++;
            const spec2 = unitSpecs[randInt(0, unitSpecs.length - 1)]!;
            blocks[redefBlock]!.push(`#${projId}=IFCPROJECT('00000000000000000000${projId}',$,'P${p}b',$,$,$,$,$,#${assignId2});`);
            const ub2 = rand() < 0.5 ? redefBlock : randInt(0, numBlocks - 1);
            blocks[ub2]!.push(`#${assignId2}=IFCUNITASSIGNMENT((#${unitId2}));`);
            blocks[ub2]!.push(spec2.line(unitId2));
          } else {
            blocks[redefBlock]!.push(`#${projId}=IFCPERSON($,'Replaced',$,$,$,$,$,$);`);
          }
        }
        // Optional non-unit replacement of assignment or unit, or multi-hop conversion unit chain
        if (rand() < 0.2 && unitBlock < numBlocks - 1) {
          blocks[unitBlock]!.push(`#${assignId}=IFCUNITASSIGNMENT((#${unitId}));`);
          blocks[unitBlock]!.push(spec.line(unitId));
          blocks[randInt(unitBlock + 1, numBlocks - 1)]!.push(`#${assignId}=IFCPERSON($,'ReplacedAssign',$,$,$,$,$,$);`);
        } else if (rand() < 0.25) {
          const measureId = nextId++, baseSiId = nextId++;
          blocks[unitBlock]!.push(`#${assignId}=IFCUNITASSIGNMENT((#${unitId}));`);
          blocks[randInt(0, numBlocks - 1)]!.push(`#${unitId}=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'FOOT',#${measureId});`);
          blocks[randInt(0, numBlocks - 1)]!.push(`#${measureId}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(304.8),#${baseSiId});`);
          blocks[randInt(0, numBlocks - 1)]!.push(`#${baseSiId}=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`);
        } else {
          blocks[unitBlock]!.push(`#${assignId}=IFCUNITASSIGNMENT((#${unitId}));`);
          const leafBlock = rand() < 0.5 ? unitBlock : randInt(0, numBlocks - 1);
          blocks[leafBlock]!.push(spec.line(unitId));
        }
      }
      if (!hasProject) {
        const uBlock = randInt(0, numBlocks - 1);
        const spec = unitSpecs[randInt(0, unitSpecs.length - 1)]!;
        blocks[uBlock]!.push(spec.line(50));
      }

      // Inject cache-overflow flood of unrelated IFCSIUNITs in a random block.
      if (rand() < 0.45) {
        cacheOverflows++;
        const floodBlock = randInt(0, numBlocks - 1);
        for (let k = 0; k < 12; k++) {
          blocks[floodBlock]!.push(`#${300 + k}=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);`);
        }
      }

      // Inject bracketing filler blocks (some oversized > maxBlockBytes, some medium to stress maxReadBytes).
      const addOversized = rand() < 0.45;
      for (let b = 0; b < numBlocks; b++) {
        if (blocks[b]!.length === 0 || rand() < 0.55) {
          const padLen = addOversized && rand() < 0.2 ? 950 : randInt(80, 340);
          blocks[b]!.push(`#5=IFCTEXTLITERAL('${'X'.repeat(padLen)}',$,$);`);
          blocks[b]!.push(`#500=IFCCARTESIANPOINT((${b}.,0.,0.));`);
        }
      }

      const model = buildBlockedModel(blocks);
      const truth = oracleUnits(model);
      let oldRes: Awaited<ReturnType<typeof resolveOldReference>> | undefined;
      let oldErr: unknown;
      try {
        oldRes = await resolveOldReference(model.projectIds, () => yieldIds(model.scoutSeeds), model.blocks, model.read, limits);
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        oldErr = e;
      }

      let newRes: Awaited<ReturnType<typeof resolveReplayUnits>> | undefined;
      let newErr: unknown;
      try {
        newRes = await resolveReplayUnits(model.projectIds, () => yieldIds(model.scoutSeeds), model.blocks, model.read, limits);
      } catch (e) {
        if (!(e instanceof ReplayUnitBudgetError)) throw e;
        newErr = e;
      }

      if (newRes) {
        assert.equal(newRes.lengthScale, truth.lengthScale, `trial ${trial}: new returned wrong scale`);
        assert.equal(newRes.lengthUnitRefused, truth.lengthUnitRefused, `trial ${trial}: new returned wrong refusal`);
      }

      const oldWasRight = oldRes !== undefined
        && oldRes.lengthScale === truth.lengthScale
        && oldRes.lengthUnitRefused === truth.lengthUnitRefused;

      if (oldWasRight) {
        assert.ok(newRes !== undefined, `trial ${trial}: old succeeded accurately (${oldRes!.lengthScale}) but new threw ${String(newErr)}`);
        assert.equal(newRes.lengthScale, oldRes!.lengthScale, `trial ${trial}: new disagreed with accurate old`);
        bothMatched++;
      } else if (oldRes !== undefined && newRes !== undefined) {
        oldWrongNewRight++;
      } else if (oldErr !== undefined && newRes !== undefined) {
        oldRefusedNewRight++;
      } else if (oldErr !== undefined && newErr !== undefined) {
        bothRefused++;
      }
    }

    assert.ok(bothMatched > 50, `expected >50 matched cases, got ${bothMatched}`);
    assert.ok(oldRefusedNewRight > 15, `expected >15 cases where old refused and new succeeded, got ${oldRefusedNewRight}`);
    assert.ok(oldWrongNewRight > 5, `expected >5 cases where old was wrong and new was right, got ${oldWrongNewRight}`);
    assert.ok(bothRefused > 5, `expected >5 genuinely over-budget/oversized cases, got ${bothRefused}`);
    assert.ok(cacheOverflows > 50, `expected >50 cache overflow trials, got ${cacheOverflows}`);
  });

  it('gives Phase 2 a fresh near allowance across waves after Phase 1 exhausts its own', async () => {
    const mib = 1024 * 1024;
    const model = buildVirtualBudgetModel([
      // Phase 1 spends its entire 8 MiB near allowance reading two 3 MiB fillers + 2 MiB project block.
      { minId: 10, maxId: 20, byteLength: 3 * mib },
      { minId: 10, maxId: 20, byteLength: 3 * mib },
      {
        minId: 20, maxId: 20, byteLength: 2 * mib,
        lines: ["#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#100);"],
      },
      // Phase 2 needs two waves (assignment #100 in 2 MiB block, then unit #200 in 2 MiB block = 4 MiB <= 8 MiB).
      { minId: 100, maxId: 100, byteLength: 2 * mib, lines: ['#100=IFCUNITASSIGNMENT((#200));'] },
      { minId: 200, maxId: 200, byteLength: 2 * mib, lines: ['#200=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'] },
      // Trailing blocks exceed main budget (64 MiB), so Pass 2B fallback would throw if Phase 2 lost its near allowance.
      ...Array.from({ length: 22 }, () => ({ minId: 100, maxId: 200, byteLength: 3 * mib })),
    ]);
    let scanned = 0;
    const units = await resolveReplayUnits([20], () => yieldIds([]), model.blocks, model.read, {
      onScan: b => { scanned += b; },
    });
    assert.equal(units.lengthScale, 0.001);
    assert.equal(scanned, 12 * mib);
  });
});
