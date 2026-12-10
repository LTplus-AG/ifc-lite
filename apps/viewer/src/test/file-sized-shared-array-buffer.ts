/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Record file-sized SAB allocations without reserving hundreds of MiB.
 * Preserve small buffers, including esbuild’s eight-byte Atomics handshake
 * buffer (#13110).
 */
export async function withFileSizedSharedArrayBuffer<T>(
  sizes: number[],
  replacementSize: number,
  body: () => Promise<T>,
): Promise<T> {
  const real = globalThis.SharedArrayBuffer;
  globalThis.SharedArrayBuffer = new Proxy(real, {
    construct(target, args: [number]) {
      const [byteLength] = args;
      if (byteLength < 1024 * 1024) return Reflect.construct(target, args);
      sizes.push(byteLength);
      return new target(replacementSize);
    },
  });
  try {
    return await body();
  } finally {
    globalThis.SharedArrayBuffer = real;
  }
}
