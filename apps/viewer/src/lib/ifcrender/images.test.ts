/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { prepareImage } from './images.js';

// An uncompressed RGBA PNG with 24 MiB of pixels plus scanlines and PNG framing.
function galleryImage() {
  function chunk(name: string, data: Buffer<ArrayBuffer>) {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(name, 4);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(data, crc32(head.subarray(4))));
    return [head, new Uint8Array(data.buffer, data.byteOffset, data.byteLength), check];
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(3072);
  header.writeUInt32BE(2048, 4);
  header.set([8, 6], 8);
  const pixels = deflateSync(Buffer.alloc((3072 * 4 + 1) * 2048), { level: 0 });
  return new Blob([
    Buffer.from('89504e470d0a1a0a', 'hex'), ...chunk('IHDR', header),
    ...chunk('IDAT', pixels), ...chunk('IEND', Buffer.alloc(0)),
  ], { type: 'image/png' });
}

it('resizes large viewport, guide and gallery PNGs without raising the external upload limit (#13352)', async () => {
  const blob = galleryImage();
  await assert.rejects(prepareImage(blob, 'reference'), /24 MiB/);
  await assert.rejects(prepareImage(blob, 'result'), /24 MiB/);
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, {
    createImageBitmap: async () => ({ width: 3072, height: 2048, close() {} }),
    OffscreenCanvas: class {
      getContext() { return { fillRect() {}, drawImage() {} }; }
      async convertToBlob({ type }: ImageEncodeOptions) { return new Blob(['pixels'], { type }); }
    },
  });
  try {
    for (const role of ['source', 'guide', 'refinement'] as const) {
      const input = await prepareImage(blob, role);
      assert.deepEqual([input.width, input.height], [2048, 1365]);
      assert.equal(input.blob.type, role === 'guide' ? 'image/png' : 'image/jpeg');
    }
  } finally {
    for (const key of ['createImageBitmap', 'OffscreenCanvas'] as const) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
