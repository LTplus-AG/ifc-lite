/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Until submit validation resolves, another batch cannot assume a pool's
// prefix was copied. Each growth at least doubles capacity, so this chain
// is bounded by the ratio between the maximum and initial pool sizes.
const prefixes = new WeakMap<GPUBuffer, { source: GPUBuffer; bytes: number }>();

export function retainPrefix(source: GPUBuffer, target: GPUBuffer, bytes: number, retired: Array<() => void>): void {
  prefixes.set(target, { source, bytes });
  retired.push(() => {
    prefixes.delete(target);
    source.destroy();
  });
}

export function copyPendingPrefixes(encoder: GPUCommandEncoder, pool: GPUBuffer): void {
  const copies: Array<{ source: GPUBuffer; target: GPUBuffer; bytes: number }> = [];
  let target = pool;
  for (let link = prefixes.get(target); link; link = prefixes.get(target)) {
    copies.push({ ...link, target });
    target = link.source;
  }
  for (let i = copies.length - 1; i >= 0; i--) {
    const { source, target, bytes } = copies[i]!;
    if (bytes) encoder.copyBufferToBuffer(source, 0, target, 0, bytes);
  }
}
