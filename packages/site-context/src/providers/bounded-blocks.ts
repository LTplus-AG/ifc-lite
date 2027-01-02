/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Pool } from 'geotiff';

/** geotiff inflates a block whole, whatever it unpacks to. This refuses one that unpacks to more than it declares. */
export async function boundedBlocks(blockBytes: number, label: string): Promise<Pool> {
  const { Pool } = await import('geotiff');
  return new class extends Pool {
    constructor() { super(0); }
    override bindParameters(...parameters: Parameters<InstanceType<typeof Pool>['bindParameters']>) {
      const decoder = super.bindParameters(...parameters);
      return { decode: async (block: ArrayBufferLike) => {
        const reader = new Blob([new Uint8Array(block).slice()]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
        for (let size = 0; ;) {
          const { done, value } = await reader.read();
          if (done) return decoder.decode(block);
          size += value.byteLength;
          if (size <= blockBytes) continue;
          await reader.cancel();
          throw new RangeError(`${label} block unpacks to more than its declared size`);
        }
      } };
    }
  }();
}
