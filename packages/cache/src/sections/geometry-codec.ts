/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Hard safety cap on a single decompressed geometry chunk record (256 MiB). */
export const MAX_UNCOMPRESSED_CHUNK_BYTES = 256 * 1024 * 1024;

async function pipeThrough(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  // Copy into an owned ArrayBuffer for Blob, including inputs with shared backing.
  const standalone = new Uint8Array(data);
  const out = await new Response(new Blob([standalone]).stream().pipeThrough(stream)).arrayBuffer();
  return new Uint8Array(out);
}

export const deflateRaw = (data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> =>
  pipeThrough(data, new CompressionStream('deflate-raw'));

export const inflateRaw = async (
  data: Uint8Array,
  maxBytes?: number,
): Promise<Uint8Array<ArrayBuffer>> => {
  if (maxBytes === undefined) {
    return pipeThrough(data, new DecompressionStream('deflate-raw'));
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new Error(`Invalid cache: invalid inflate byte limit ${maxBytes}`);
  }
  const standalone = new Uint8Array(data);
  const decompressed = new Blob([standalone]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = decompressed.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`Invalid cache: inflated chunk exceeds limit of ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
};

/** Same codec and strictly-smaller selection on either side of the worker boundary. */
export async function chooseStoredGeometryChunk(raw: Uint8Array<ArrayBuffer>) {
  const compressed = await deflateRaw(raw);
  return compressed.byteLength < raw.byteLength
    ? { bytes: compressed, compressed: true }
    : { bytes: raw, compressed: false };
}
