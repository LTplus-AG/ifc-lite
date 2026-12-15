/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as config from './gpuTessellationConfig.js';
const { isGpuTessellationEnabled } = config;

const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const origGlobal = (globalThis as Record<string, unknown>).__IFC_LITE_GPU_TESSELLATION;

function setNavigatorGpu(hasGpu: boolean): void {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: hasGpu ? { gpu: {} } : {},
  });
}

afterEach(() => {
  config.setGpuTessellationHostDisabled?.(false);
  if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
  else delete (globalThis as Record<string, unknown>).navigator;
  if (origGlobal === undefined) delete (globalThis as Record<string, unknown>).__IFC_LITE_GPU_TESSELLATION;
  else (globalThis as Record<string, unknown>).__IFC_LITE_GPU_TESSELLATION = origGlobal;
});

describe('isGpuTessellationEnabled', () => {
  it('returns false when WebGPU is absent even if global flag is enabled', () => {
    setNavigatorGpu(false);
    (globalThis as Record<string, unknown>).__IFC_LITE_GPU_TESSELLATION = 1;
    assert.equal(isGpuTessellationEnabled(), false);
  });

  it('honors explicit global on/off overrides when WebGPU is present', () => {
    setNavigatorGpu(true);
    delete (globalThis as Record<string, unknown>).__IFC_LITE_GPU_TESSELLATION;
    assert.equal(isGpuTessellationEnabled(), false);

    (globalThis as Record<string, unknown>).__IFC_LITE_GPU_TESSELLATION = 1;
    assert.equal(isGpuTessellationEnabled(), true);

    (globalThis as Record<string, unknown>).__IFC_LITE_GPU_TESSELLATION = 0;
    assert.equal(isGpuTessellationEnabled(), false);
  });

  it('accepts a class list and lets the host override the local enable', () => {
    setNavigatorGpu(true);
    (globalThis as Record<string, unknown>).__IFC_LITE_GPU_TESSELLATION = 'swept-disk, analytic-extrusion';
    assert.equal(isGpuTessellationEnabled(), true);
    assert.deepEqual(config.getGpuTessellationClasses(), ['analytic-extrusion', 'swept-disk']);
    assert.equal(config.getGpuTessellationAdmission(), 0b100101);
    config.setGpuTessellationHostDisabled(true);
    assert.equal(isGpuTessellationEnabled(), false);
    assert.equal(config.getGpuTessellationAdmission(), false);
  });
});
