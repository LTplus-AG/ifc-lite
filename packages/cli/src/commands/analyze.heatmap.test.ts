/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from 'vitest';
import { analyzeCommand } from './analyze.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

// Exercise the command and its serialized viewer requests without a live
// viewer or a model fixture large enough to exceed V8's call argument limit.
let size = 0;
let reads = 0;
let customQuantities: ((expressId: number) => Array<{ name: string; quantities: Array<{ name: string; value: number }> }>) | null = null;
vi.mock('../loader.js', () => ({
  createStreamingContext: async () => ({
    bim: {
      query: () => ({
        byType: () => ({
          toArray: () => Array.from({ length: size }, (_, i) => ({ ref: { expressId: i + 1 } })),
        }),
      }),
      quantities({ expressId }: { expressId: number }) {
        reads++;
        if (customQuantities) return customQuantities(expressId);
        if (expressId % 3 === 0) return []; // Missing values are skipped instead of painted as 0.
        const value = expressId % 3 === 1 ? 10 : -10;
        return [{ name: 'Qto', quantities: [{ name: 'Elevation', value }] }];
      },
    },
  }),
}));
vi.mock('@ifc-lite/viewer-core/url', () => ({ viewerUrl: () => 'http://localhost:3456/api/command' }));

afterEach(() => {
  customQuantities = null;
  vi.restoreAllMocks();
});

it.each([0, 1, 30, 3000, 30000, 200000])('#15259 colors measured heatmap matches in input order within each bucket and skips missing values (%i)', async count => {
  size = count;
  reads = 0;
  const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  await analyzeCommand(['sample.ifc', '--viewer', '3456', '--type', 'IfcSlab', '--heatmap', 'Elevation']);

  expect(reads).toBe(count);
  const buckets = count < 2 ? [0].slice(0, count) : [19, 0];
  expect(send).toHaveBeenCalledTimes(buckets.length);
  for (const [i, bucket] of buckets.entries()) {
    const command = JSON.parse(String(send.mock.calls[i][1]?.body));
    const t = (bucket + 0.5) / 20;
    expect(command.action).toBe('colorizeEntities');
    expect(command.color).toEqual([t, 0, 1 - t, 1]);
    const ids: number[] = command.ids;
    expect(ids).toHaveLength(Math.ceil((count - i) / 3));
    expect(ids.every((id, index) => id === i + 1 + 3 * index)).toBe(true);
  }
});

it('skips omitted ($) quantities in --heatmap without stretching min to 0, while keeping explicit 0.', async () => {
  const missingQty = { name: 'Elevation', value: 0 };
  Object.defineProperty(missingQty, MISSING_MEASUREMENT_SYMBOL, { value: true, enumerable: false, configurable: true });

  size = 4;
  customQuantities = (id) => {
    if (id === 1) return [{ name: 'Qto', quantities: [{ name: 'Elevation', value: 10 }] }];
    if (id === 2) return [{ name: 'Qto', quantities: [{ name: 'Elevation', value: 20 }] }];
    if (id === 3) return [{ name: 'Qto', quantities: [missingQty] }];
    return [];
  };
  const sendMissing = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  await analyzeCommand(['sample.ifc', '--viewer', '3456', '--type', 'IfcSlab', '--heatmap', 'Elevation']);

  // Only #1 (min=10 -> bucket 0) and #2 (max=20 -> bucket 19) are colorized; #3 ($) and #4 (absent) are skipped.
  expect(sendMissing).toHaveBeenCalledTimes(2);
  const cmd1 = JSON.parse(String(sendMissing.mock.calls[0][1]?.body));
  const cmd2 = JSON.parse(String(sendMissing.mock.calls[1][1]?.body));
  expect(cmd1.ids).toEqual([1]);
  expect(cmd1.color).toEqual([(0.5) / 20, 0, 1 - (0.5) / 20, 1]);
  expect(cmd2.ids).toEqual([2]);
  expect(cmd2.color).toEqual([(19.5) / 20, 0, 1 - (19.5) / 20, 1]);

  vi.restoreAllMocks();
  size = 3;
  customQuantities = (id) => {
    if (id === 1) return [{ name: 'Qto', quantities: [{ name: 'Elevation', value: 10 }] }];
    if (id === 2) return [{ name: 'Qto', quantities: [{ name: 'Elevation', value: 20 }] }];
    return [{ name: 'Qto', quantities: [{ name: 'Elevation', value: 0 }] }];
  };
  const sendZero = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  await analyzeCommand(['sample.ifc', '--viewer', '3456', '--type', 'IfcSlab', '--heatmap', 'Elevation']);

  // Explicit 0. stretches min to 0: #1 (10 -> bucket 10), #2 (20 -> bucket 19), #3 (0 -> bucket 0).
  expect(sendZero).toHaveBeenCalledTimes(3);
  expect(JSON.parse(String(sendZero.mock.calls[2][1]?.body)).ids).toEqual([3]);
});
