/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { GpuTessellator } from './gpu-tessellation/gpu-tessellator.js';

/**
 * Lazy opt-in lifecycle holder for `GpuTessellator` on `Renderer`.
 * Keeps the compute tessellation chunk completely unloaded when disabled (default).
 */
export class RendererGpuTessellation {
  private enabled: boolean;
  private instance: GpuTessellator | null = null;
  private pending: Promise<GpuTessellator | null> | null = null;

  constructor(enabled = false) {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.reset();
  }

  reset(): void {
    this.instance = null;
    this.pending = null;
  }

  get(
    canUse: () => boolean,
    getGeneration: () => number,
    getDevice: () => GPUDevice,
  ): Promise<GpuTessellator | null> {
    if (!this.enabled || !canUse()) return Promise.resolve(null);
    if (this.instance) return Promise.resolve(this.instance);
    if (this.pending) return this.pending;
    const gen = getGeneration();
    const load = import('./gpu-tessellation/gpu-tessellator.js')
      .then(({ GpuTessellator: Ctor }) => {
        if (!this.enabled || !canUse() || getGeneration() !== gen) return null;
        return (this.instance ??= new Ctor(getDevice()));
      })
      .finally(() => {
        if (this.pending === load) this.pending = null;
      });
    this.pending = load;
    return load;
  }
}
