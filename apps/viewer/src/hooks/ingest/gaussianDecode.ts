// SPDX-License-Identifier: MPL-2.0
import { createChunkDataPool, MemoryReadFileSystem, readPly, readSplat, type ChunkSource } from '@playcanvas/splat-transform';
import { inspectGaussianDecodeAdmission } from './gaussianAdmission.js';
import { GaussianFailure, gaussianReplyError } from './gaussianFailure.js';
import { gaussianDecodedChannels, validateGaussianDecoded, type GaussianDecoded } from './gaussianDecoded.js';
import { GAUSSIAN_STREAM_ROWS } from './gaussianDecodeSession.js';
import { openGaussianDecodeStream } from './gaussianDecodeStream.js';
import { GAUSSIAN_LAYERS, materializeGaussianLayers } from './gaussianMaterialize.js';
import { rebaseGaussianPositions } from './gaussianPositionRebase.js';

/** Worker-only upstream decoder. This does not grant admission to the renderer. */
export async function decodeGaussianFile(file: File): Promise<GaussianDecoded> {
  const admission = await inspectGaussianDecodeAdmission(file, await file.slice(0, 4096).arrayBuffer());
  if (admission.kind !== 'capture') {
    throw admission.kind === 'invalid' ? gaussianReplyError({ ok: false, ...admission }) : new GaussianFailure('notCapture');
  }
  if (admission.format === 'gltf-splat') return decodeGltfSplatFile(file);
  const fs = new MemoryReadFileSystem();
  const bytes = new Uint8Array(await file.arrayBuffer());
  fs.set('capture', bytes);
  const input = await fs.createSource('capture');
  // Upstream allocates record scratch outside the pool's retained-byte cap.
  // Include every scalar (even unmaterialized extras) and never reserve absent rows.
  const scratchBytes = 16 * 1024 * 1024;
  const chunkSize = Math.min(65_536, admission.count, Math.floor(scratchBytes / admission.recordStride));
  const pool = createChunkDataPool({ chunkSize, maxPooledBytes: scratchBytes });
  let source: ChunkSource | undefined;
  try {
    source = await (admission.format === 'splat' ? readSplat(input, pool) : readPly(input, pool));
    const meta = source.meta;
    if (meta.numGaussians !== admission.count || meta.shBands !== admission.shDegree
      || meta.numLods !== 1 || meta.model !== 'default'
      || !GAUSSIAN_LAYERS.every(layer => meta.availableLayers.has(layer))) {
      throw new Error('Unsupported or inconsistent decoded Gaussian schema.');
    }
    // Only admitted Gaussian layers allocate output; unrelated PLY extras are
    // never materialized. Position locals are rebased before f32 narrowing.
    const table = await materializeGaussianLayers(source, pool);
    const position = rebaseGaussianPositions(bytes, admission.format, table.numRows, admission.recordStride, table.columns);
    return validateGaussianDecoded(table.numRows, meta.shBands, table.columns, position);
  } finally {
    try {
      if (source) await source.close();
      else await input.close();
    } finally { pool.destroy(); }
  }
}

/** A glTF capture has no upstream reader: gather the streaming decoder's validated, rebased windows. */
async function decodeGltfSplatFile(file: File): Promise<GaussianDecoded> {
  const stream = await openGaussianDecodeStream(file, GAUSSIAN_STREAM_ROWS);
  try {
    const { count, shDegree, decodeOrigin, centerBounds, sourceTransform } = stream.summary;
    const columns = gaussianDecodedChannels(count, shDegree).map(name => ({ name, data: new Float32Array(count) }));
    for (let start = 0; start < count; start += GAUSSIAN_STREAM_ROWS) {
      const rows = await stream.rows(start, Math.min(GAUSSIAN_STREAM_ROWS, count - start));
      for (const column of columns) column.data.set(rows[column.name], start);
      stream.recycle(rows);
    }
    return { ...validateGaussianDecoded(count, shDegree, columns, { origin: decodeOrigin, bounds: centerBounds }), sourceTransform };
  } finally {
    await stream.close();
  }
}
