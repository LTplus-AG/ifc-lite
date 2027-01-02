/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  for (let bit = 0; bit < 8; bit++) index = (index >>> 1) ^ ((index & 1) ? 0xedb88320 : 0);
  return index;
});

/** Compute IEEE 802.3 CRC-32 for stored (method 0) ZIP member verification. */
export function crc32Bytes(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export interface DeflatedMember { compressed: Uint8Array; size: number; checksum: number }

/** Unpacks one deflated ZIP member piece by piece, and stops where it is not as long or not the one its archive declares. */
export async function* inflateMember({ compressed, size, checksum }: DeflatedMember, label: string, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  let offset = 0;
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      signal.throwIfAborted();
      if (offset === compressed.length) return controller.close();
      const chunk = compressed.slice(offset, offset + 16 * 1024);
      offset += chunk.length;
      controller.enqueue(chunk);
    },
  });
  const reader = input.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const cancel = () => { void reader.cancel().catch(() => { /* swallow-ok: the read loop throws the abort reason */ }); };
  signal.addEventListener('abort', cancel, { once: true });
  let expanded = 0;
  let crc = 0xffffffff;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      expanded += value.length;
      if (expanded > size) throw new Error(`${label} ZIP exceeded declared expanded size`);
      for (const byte of value) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
      yield value;
    }
    signal.throwIfAborted();
    if (expanded !== size || ((crc ^ 0xffffffff) >>> 0) !== checksum) throw new Error(`${label} ZIP member failed integrity check`);
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => { /* swallow-ok: cleanup only; an error from the read itself is already on its way */ });
    reader.releaseLock();
  }
}
