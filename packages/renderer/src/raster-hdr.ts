/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LightingEnvironment } from './environment.js';

export { RasterResolve } from './raster-resolve.js';
export { shadeHdrSurface } from './shaders/daylight.wgsl.js';

export function uploadFinishes(device: GPUDevice, pairs?: Uint32Array) {
  const count = (pairs?.length ?? 0) / 2;
  const height = Math.ceil((count + 1) / 256);
  const data = new Uint32Array(height * 512);
  data[0] = count;
  if (pairs) data.set(pairs, 2);
  const texture = device.createTexture({
    label: 'Daylight finishes', format: 'rg32uint', size: [256, height],
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  if (pairs?.length) device.queue.writeTexture({ texture }, data, { bytesPerRow: 2048 }, [256, height]);
  return texture;
}

export function uploadDaylight(device: GPUDevice, volume?: LightingEnvironment['daylightVolume']) {
  if (volume?.finishes && (volume.finishes.length % 2 || volume.finishes.length > 80000)) {
    throw new RangeError('Expected up to 40000 daylight finish pairs');
  }
  if (volume && (volume.light.length !== 96 ** 3 * 4 || volume.origin.length !== 3 ||
    !volume.origin.every(Number.isFinite) || !(volume.size > 0 && Number.isFinite(volume.size)))) {
    throw new RangeError('Invalid daylight volume extent or data');
  }
  const side = volume ? 96 : 1;
  const texture = device.createTexture({
    label: 'Daylight volume', dimension: '3d', format: 'rgba8unorm', size: [side, side, side],
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  if (volume) device.queue.writeTexture({ texture }, volume.light.buffer,
    { offset: volume.light.byteOffset, bytesPerRow: side * 4, rowsPerImage: side }, [side, side, side]);
  return texture;
}

export function uploadProbe(device: GPUDevice, levels?: readonly Uint16Array[]): GPUTexture {
  if (levels && (levels.length !== 7 || levels.some((level, i) =>
    level.length !== (256 >> i) * (128 >> i) * 4))) {
    throw new RangeError('Expected seven RGBA16F environment levels from 256×128 to 4×2');
  }
  const texture = device.createTexture({
    label: 'Specular environment', format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    size: levels ? [256, 128] : [1, 1], mipLevelCount: levels?.length ?? 1,
  });
  levels?.forEach((data, mipLevel) => {
    const width = 256 >> mipLevel;
    device.queue.writeTexture({ texture, mipLevel }, data.buffer,
      { offset: data.byteOffset, bytesPerRow: width * 8 }, [width, 128 >> mipLevel]);
  });
  return texture;
}
