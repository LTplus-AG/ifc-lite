/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Shader variants and environment updates are synchronous. Both HDR entry
// points await this module before constructing their first pipeline. Only
// stateless code is shared across devices and recovery generations.
let runtime: typeof import('./raster-hdr.js') | undefined;

export async function loadRasterRuntime() {
  const module = await import('./raster-hdr.js');
  runtime = module;
  return module;
}

export function rasterRuntime() {
  if (!runtime) throw new Error('HDR pipeline constructed before loading its runtime');
  return runtime;
}
