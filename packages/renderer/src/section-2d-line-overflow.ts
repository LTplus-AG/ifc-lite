/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { SECTION_2D_UNIFORM_BYTES } from './shaders/section-2d-overlay.wgsl.js';

interface OverflowResources {
  device: GPUDevice;
  bindGroupLayout?: GPUBindGroupLayout;
  uniformStride: number;
}

export interface OverflowUniformState {
  device: GPUDevice;
  bindGroupLayout: GPUBindGroupLayout;
  stride: number;
  capacity: number;
  buffer: GPUBuffer;
  bindGroup: GPUBindGroup;
}

/**
 * Owns extra uniform slots for one line channel once it fills the shared buffer.
 * Only publish a new allocation after both its buffer and binding are ready.
 */
export class SectionLineOverflow {
  private current: OverflowUniformState | null = null;

  clear(): void {
    this.current?.buffer.destroy();
    this.current = null;
  }

  ensure(
    resources: OverflowResources,
    neededSlots: number,
  ): OverflowUniformState | null {
    const layout = resources.bindGroupLayout;
    if (!layout) return null;
    const current = this.current;
    if (
      current
      && current.device === resources.device
      && current.bindGroupLayout === layout
      && current.stride === resources.uniformStride
      && current.capacity >= neededSlots
    ) {
      return current;
    }
    this.clear();
    const capacity = Math.max(neededSlots, 1);
    const buffer = resources.device.createBuffer({
      size: resources.uniformStride * capacity,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    try {
      const bindGroup = resources.device.createBindGroup({
        layout,
        entries: [
          {
            binding: 0,
            resource: { buffer, offset: 0, size: SECTION_2D_UNIFORM_BYTES },
          },
        ],
      });
      this.current = {
        device: resources.device,
        bindGroupLayout: layout,
        stride: resources.uniformStride,
        capacity,
        buffer,
        bindGroup,
      };
      return this.current;
    } catch (error) {
      buffer.destroy();
      throw error;
    }
  }
}
