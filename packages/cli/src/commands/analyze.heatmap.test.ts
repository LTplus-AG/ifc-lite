/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from 'vitest';
import { analyzeCommand } from './analyze.js';

// Exercise the command and its serialized viewer requests without a live
// viewer or a model fixture large enough to exceed V8's call argument limit.
let size = 0;
let reads = 0;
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
        if (expressId % 3 === 0) return []; // Missing values occupy the middle bucket.
        const value = expressId % 3 === 1 ? 10 : -10;
        return [{ name: 'Qto', quantities: [{ name: 'Elevation', value }] }];
      },
    },
  }),
}));
vi.mock('@ifc-lite/viewer-core/url', () => ({ viewerUrl: () => 'http://localhost:3456/api/command' }));

afterEach(() => vi.restoreAllMocks());

it.each([0, 1, 30, 3000, 30000, 200000])('#15259 colors all %i heatmap matches in input order within each bucket', async count => {
  size = count;
  reads = 0;
  const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  await analyzeCommand(['sample.ifc', '--viewer', '3456', '--type', 'IfcSlab', '--heatmap', 'Elevation']);

  expect(reads).toBe(count);
  const buckets = count < 2 ? [0].slice(0, count) : [19, 0, 10];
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
