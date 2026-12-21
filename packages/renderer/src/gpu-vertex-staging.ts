// SPDX-License-Identifier: MPL-2.0

/**
 * Each staging payload contains four independent u32 lanes. Encode opaque
 * bits, including any trailing delta/patch words of a mixed f32 batch.
 * Header: output word count, destination word offset, then four pairs of
 * (dictionary start, entry count). Each dictionary precedes its bit stream.
 */
export function packVertexWords(src: Uint32Array, offset: number): Uint32Array<ArrayBuffer> | null {
  const n = src.length;
  // Skip tiny dispatches. Bound scratch space and guarantee a single 1D dispatch.
  if (n < 256 || n > 524288) return null;
  const rows = Math.ceil(n / 4);
  const out = new Uint32Array(n);
  const indices = new Uint32Array(rows);
  const slots = new Uint32Array(2 << (32 - Math.clz32(rows - 1)));
  const shift = Math.clz32(slots.length - 1);
  out[0] = n;
  out[1] = offset;
  let cursor = 10;
  for (let lane = 0; lane < 4; lane++) {
    if (lane) slots.fill(0);
    const start = cursor;
    const count = Math.ceil((n - lane) / 4);
    for (let i = 0; i < count; i++) {
      const word = src[i * 4 + lane]!;
      let slot = Math.imul(word ^ (word >>> 16), 0x9e3779b1) >>> shift;
      // Store absolute offsets so zero always denotes a free slot. Bound
      // probing even for deliberately colliding file-supplied words.
      let probes = 0;
      while (slots[slot] && out[slots[slot]!] !== word) {
        if (++probes === 64) return null;
        slot = (slot + 1) & (slots.length - 1);
      }
      if (!slots[slot]) {
        if (cursor >= n) return null;
        slots[slot] = cursor;
        out[cursor++] = word;
      }
      indices[i] = slots[slot]! - start;
    }
    const size = cursor - start;
    out[2 + lane * 2] = start;
    out[3 + lane * 2] = size;
    if (size === 1) continue;
    const bits = 32 - Math.clz32(size - 1);
    const words = Math.ceil(count * bits / 32);
    if (cursor + words >= n) return null;
    let pending = 0, used = 0;
    for (let i = 0; i < count; i++) {
      const index = indices[i]!;
      pending |= index << used;
      used += bits;
      if (used >= 32) {
        out[cursor++] = pending;
        used -= 32;
        pending = index >>> (bits - used);
      }
    }
    if (used) out[cursor++] = pending;
  }
  return cursor <= n * 0.9 ? out.subarray(0, cursor) : null;
}

const decode = `
@group(0) @binding(0) var<storage, read> src: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;

@compute @workgroup_size(64)
fn unpack(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= src[0]) { return; }
  let header = 2u + (i & 3u) * 2u;
  let base = src[header];
  let count = src[header + 1u];
  var index = 0u;
  if (count > 1u) {
    let width = 32u - countLeadingZeros(count - 1u);
    let bit = (i >> 2u) * width;
    let word = base + count + (bit >> 5u);
    let shift = bit & 31u;
    var value = src[word] >> shift;
    if (shift + width > 32u) {
      value |= src[word + 1u] << (32u - shift);
    }
    index = value & ((1u << width) - 1u);
  }
  dst[src[1] + i] = src[base + index];
}
`;

const pipelines = new WeakMap<GPUDevice, GPUComputePipeline>();

export interface DictionaryUpload {
  replay?: (encoder: GPUCommandEncoder, target: GPUBuffer) => void;
  input?: GPUBuffer;
}

/** Record before vertex expansion in the same encoder, after any pool growth copy. */
export function stageVertexWords(
  device: GPUDevice, encoder: GPUCommandEncoder, dst: GPUBuffer,
  byteOffset: number, data: ArrayBuffer, transient: GPUBuffer[], upload?: DictionaryUpload,
): void {
  const packed = packVertexWords(new Uint32Array(data), byteOffset / 4);
  if (!packed) {
    device.queue.writeBuffer(dst, byteOffset, data);
    return;
  }
  let pipeline = pipelines.get(device);
  if (!pipeline) {
    const module = device.createShaderModule({ label: 'vertex-unpack-wgsl', code: decode });
    pipeline = device.createComputePipeline({
      label: 'vertex-unpack', layout: 'auto', compute: { module, entryPoint: 'unpack' },
    });
    pipelines.set(device, pipeline);
  }
  const input = device.createBuffer({
    label: 'vert-packed-words', size: packed.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  if (upload) upload.input = input;
  else transient.push(input);
  device.queue.writeBuffer(input, 0, packed);
  const decoder = pipeline;
  const workgroups = Math.ceil(data.byteLength / 256);
  const unpack = (encoder: GPUCommandEncoder, dst: GPUBuffer): void => {
    const group = device.createBindGroup({
      layout: decoder.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: input } }, { binding: 1, resource: { buffer: dst } }],
    });
    const pass = encoder.beginComputePass({ label: 'vertex-unpack' });
    pass.setPipeline(decoder);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(workgroups);
    pass.end();
  };
  if (upload) upload.replay = unpack;
  unpack(encoder, dst);
}
