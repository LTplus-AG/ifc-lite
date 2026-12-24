/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import * as shardWindow from './shard-window-scan.js';
import type { ShardScanColumns } from './shard-window-scan.js';
const { scanShardWindowed } = shardWindow;

const enc = new TextEncoder();

/** `#id=K(...);` records split on `;` outside quotes: enough of the scanner's contract to drive the window logic. */
function modelScan(bytes: Uint8Array, rangeStart: number, rangeEnd: number): ShardScanColumns {
  const text = new TextDecoder().decode(bytes);
  const ids: number[] = [], starts: number[] = [], lengths: number[] = [];
  let at = text.indexOf('#', rangeStart);
  let handoff = -1;
  while (at >= 0) {
    if (at >= rangeEnd) { handoff = at; break; }
    let end = at, quoted = false;
    for (; end < text.length; end++) {
      if (text[end] === "'") quoted = !quoted;
      else if (text[end] === ';' && !quoted) break;
    }
    if (end === text.length) break; // a record the bytes cut: dropped, as a malformed tail
    ids.push(Number(text.slice(at + 1, text.indexOf('=', at))));
    starts.push(at);
    lengths.push(end + 1 - at);
    at = text.indexOf('#', end + 1);
  }
  return { ids: Uint32Array.from(ids), starts: Uint32Array.from(starts), lengths: Uint32Array.from(lengths), classes: new Uint8Array(ids.length), handoff };
}

const plain = (s: ShardScanColumns | null) => s && { ids: [...s.ids], starts: [...s.starts], lengths: [...s.lengths], handoff: s.handoff };

describe('scanShardWindowed', () => {
  const file = enc.encode(`#1=A('x');\n#2=B('${'y'.repeat(300)}');\n#3=C();\n#4=D('a;b');\n#5=E();\n`);

  it('matches the whole-file scan for every range and margin, growing the window past a long record', () => {
    for (let from = 0; from < file.length; from += 7) {
      for (const to of [from + 5, from + 40, file.length]) {
        const end = Math.min(to, file.length);
        const whole = plain(modelScan(file, from, end));
        for (const margin of [1, 16, 1 << 20]) {
          const windows: number[] = [];
          const got = scanShardWindowed(file, from, end, (w, s, e) => { windows.push(w.length); return modelScan(w, s, e); }, margin);
          expect(plain(got), `range ${from}..${end} margin ${margin}`).toEqual(whole);
          expect(Math.max(...windows)).toBeLessThanOrEqual(file.length);
        }
      }
    }
  });

  it('refuses an EOF window whose scan reports a malformed record, and keeps a clean EOF window', () => {
    const scans: number[] = [];
    const tagged = (w: Uint8Array, s: number, e: number) => {
      scans.push(w.length);
      return { ...modelScan(w, s, e), malformedStarts: Uint32Array.of(s) };
    };
    expect(scanShardWindowed(file, 0, file.length, tagged, 1 << 20)).toBeNull();
    expect(scans, 'EOF refuses at once: a larger margin cannot change the scan').toHaveLength(1);
    expect(plain(scanShardWindowed(file, 0, file.length, modelScan, 1 << 20))).toEqual(plain(modelScan(file, 0, file.length)));
  });

  it('copies only its range and margin when the handoff falls inside the window', () => {
    const sizes: number[] = [];
    const from = file.indexOf(0x23, 1); // `#2`: its shard starts one byte before it
    scanShardWindowed(file, from, from + 5, (w, s, e) => { sizes.push(w.length); return modelScan(w, s, e); }, 320);
    expect(sizes).toEqual([1 + 5 + 320]);
    expect(from + 5 + 320).toBeLessThan(file.length);
  });

  it('rejects a window whose tail is not whitespace before the handoff', () => {
    // A scanner that skipped a record the window cut and resumed at a later `#` reports a handoff
    // with that record's bytes before it: the window must grow rather than trust it.
    const calls: number[] = [];
    const skipping = (w: Uint8Array, s: number, e: number): ShardScanColumns => {
      calls.push(w.length);
      const r = modelScan(w, s, e);
      if (calls.length === 1) return { ...r, ids: r.ids.slice(0, 1), starts: r.starts.slice(0, 1), lengths: r.lengths.slice(0, 1) };
      return r;
    };
    const third = new TextDecoder().decode(file).indexOf('#3');
    const got = scanShardWindowed(file, 0, 30, skipping, third - 30 + 8); // the first window holds `#3`, not the end
    expect(calls[0]).toBeLessThan(file.length);
    expect(calls.length).toBe(2);
    expect(plain(got)).toEqual(plain(modelScan(file, 0, 30)));
  });

  it('accepts a closed comment between the last record and the handoff without growing the window', () => {
    const commented = enc.encode(`#1=A();\n/* exported */\n#2=B();\n${'#9=Z();\n'.repeat(40)}`);
    const sizes: number[] = [];
    const got = scanShardWindowed(commented, 0, 3, (w, s, e) => { sizes.push(w.length); return modelScan(w, s, e); }, 40);
    expect(sizes).toEqual([3 + 40]);
    expect(plain(got)).toEqual(plain(modelScan(commented, 0, 3)));
  });

  it('gives up past the largest margin instead of copying the file, for a shard inside one huge record', () => {
    // No record starts in the range: nothing can show that the window did not cut the record the shard is in.
    const huge = enc.encode(`#1=A('${'x'.repeat(4000)}');\n#2=B();\n${'#9=Z();\n'.repeat(400)}`);
    const sizes: number[] = [];
    const got = scanShardWindowed(huge, 100, 200, (w, s, e) => { sizes.push(w.length); return modelScan(w, s, e); }, 16, 1024);
    expect(got).toBeNull();
    expect(sizes).toEqual([1 + 100 + 16, 1 + 100 + 128, 1 + 100 + 1024]);
    expect(Math.max(...sizes)).toBeLessThan(huge.length);
  });

  it('isWindowScanComplete validates zero-record ranges and mergeSubWindowShards remaps type tables', () => {
    const ws = enc.encode('   /* comment */  #9=A();');
    const emptyShard: ShardScanColumns = {
      ids: new Uint32Array(0),
      starts: new Uint32Array(0),
      lengths: new Uint32Array(0),
      classes: new Uint8Array(0),
      handoff: ws.indexOf(0x23),
      oversizedIdStarts: new Uint32Array(0),
    };
    expect(shardWindow.isWindowScanComplete).toBeDefined();
    expect(shardWindow.isWindowScanComplete(ws, emptyShard, 0)).toBe(true);
    expect(shardWindow.isWindowScanComplete(ws, { ...emptyShard, handoff: 2 }, 5)).toBe(false);

    expect(shardWindow.mergeSubWindowShards).toBeDefined();
    const merged = shardWindow.mergeSubWindowShards([
      {
        ids: Uint32Array.from([1]),
        starts: Uint32Array.from([0]),
        lengths: Uint32Array.from([10]),
        classes: Uint8Array.from([1]),
        handoff: 10,
        oversizedIdStarts: Uint32Array.from([5]),
        typeIndices: Uint16Array.from([0]),
        typeStrings: ['IFCWALL'],
      },
      {
        ids: Uint32Array.from([2, 3]),
        starts: Uint32Array.from([10, 20]),
        lengths: Uint32Array.from([10, 10]),
        classes: Uint8Array.from([1, 2]),
        handoff: -1,
        oversizedIdStarts: Uint32Array.from([15]),
        typeIndices: Uint16Array.from([0, 1]),
        typeStrings: ['IFCSLAB', 'IFCWALL'],
      },
    ], -1);
    expect([...merged.ids]).toEqual([1, 2, 3]);
    expect([...(merged.oversizedIdStarts ?? [])]).toEqual([5, 15]);
    expect(Array.from(merged.typeIndices!, (i) => merged.typeStrings![i])).toEqual(['IFCWALL', 'IFCSLAB', 'IFCWALL']);
  });
});

// Real wasm, never a mock. Skips when the runtime is not built (`bash scripts/build-wasm.sh`).
const WASM = fileURLToPath(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const FIXTURES = [
  fileURLToPath(new URL('../../../apps/viewer/public/_fixtures/', import.meta.url)),
  fileURLToPath(new URL('../../../rust/processing/tests/fixtures/', import.meta.url)),
];

describe.skipIf(!existsSync(WASM))('scanShardWindowed over the real wasm scanner', () => {
  let scan: (bytes: Uint8Array, start: number, end: number) => ShardScanColumns;
  beforeAll(async () => {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(WASM) });
    const api = new wasm.IfcAPI() as unknown as { scanEntityIndexShard: typeof scan };
    scan = (bytes, start, end) => api.scanEntityIndexShard(bytes, start, end);
  });

  const files = FIXTURES.filter(existsSync).flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('.ifc')).map((f) => dir + f));

  it('gives every shard the whole-file scan\'s columns, classes and handoff', () => {
    expect(files.length).toBeGreaterThan(5);
    for (const path of files) {
      const bytes = new Uint8Array(readFileSync(path));
      for (const shards of [2, 3, 8]) {
        for (let i = 0; i < shards; i++) {
          const from = Math.floor((i * bytes.length) / shards);
          const to = i + 1 === shards ? bytes.length : Math.floor(((i + 1) * bytes.length) / shards);
          const whole = scan(bytes, from, to);
          for (const margin of [64, 1 << 20]) {
            const got = scanShardWindowed(bytes, from, to, scan, margin);
            const label = `${path} shard ${i}/${shards} margin ${margin}`;
            expect(plain(got), label).toEqual(plain(whole));
            expect([...(got?.classes ?? [])], label).toEqual([...whole.classes]);
            expect([...(got?.oversizedIdStarts ?? [])], label).toEqual([...(whole.oversizedIdStarts ?? [])]);
          }
        }
      }
    }
  });
});

describe('isWindowScanComplete', () => {
  it('refuses a window whose scan dropped a cut record, even when string text it re-hunted passes the gap check', () => {
    const text = "#1=A();\n#2=B('#3=C();\n#5=E();',(";
    const window = enc.encode(text);
    const s3 = text.indexOf('#3='), s5 = text.indexOf('#5=');
    const shard: ShardScanColumns = {
      ids: Uint32Array.of(1, 3), starts: Uint32Array.of(0, s3), lengths: Uint32Array.of(7, 7),
      classes: new Uint8Array(2), handoff: s5,
    };
    expect(shardWindow.isWindowScanComplete(window, shard, 0), 'the gap check alone is fooled').toBe(true);
    shard.malformedStarts = Uint32Array.of(text.indexOf('#2='));
    expect(shardWindow.isWindowScanComplete(window, shard, 0)).toBe(false);
  });

  it('carries malformed starts through rebasing and sub-window merging', () => {
    const part = (id: number, start: number, malformed: number[]): ShardScanColumns => ({
      ids: Uint32Array.of(id), starts: Uint32Array.of(start), lengths: Uint32Array.of(4), classes: new Uint8Array(1),
      handoff: start + 4, malformedStarts: Uint32Array.from(malformed),
    });
    const rebased = shardWindow.rebaseShardColumns(part(1, 0, [2]), 100);
    expect([...rebased.malformedStarts!]).toEqual([102]);
    const merged = shardWindow.mergeSubWindowShards([part(1, 0, [1]), part(2, 4, []), part(3, 8, [9, 10])], 12);
    expect([...merged.malformedStarts!]).toEqual([1, 9, 10]);
    const silent = { ...part(2, 4, []), malformedStarts: undefined }; // an older engine does not say
    expect(shardWindow.mergeSubWindowShards([part(1, 0, []), silent], 8).malformedStarts).toBeUndefined();
  });
});
