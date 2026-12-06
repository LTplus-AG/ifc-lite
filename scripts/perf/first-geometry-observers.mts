/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Browser-side observers and console parsers for `first-geometry-bench.mts`.
 *
 * Installed via `page.addInitScript` so the benchmark captures WebGPU adapter,
 * device, pipeline compilation, presented frames, ResourceTiming for the WASM
 * binary (past the default 250-entry buffer cap), and main-thread long tasks
 * without modifying production code.
 */

import type { Page } from '@playwright/test';

export interface GpuInitRecord {
  adapterCalls: Array<{ start: number; end: number }>;
  deviceCalls: Array<{ start: number; end: number }>;
  pipelineCalls: Array<{ start: number; end: number; label?: string }>;
  hasGpuCanvasContext: boolean;
}

export interface PageExtras {
  pickAt: number | null;
  presentTimes: number[];
  gpuInit: GpuInitRecord | null;
  longTasks: Array<{ start: number; duration: number }>;
  wasmResource: {
    name: string;
    fetchStart: number;
    responseEnd: number;
    duration: number;
    transferSize: number;
    encodedBodySize: number;
    decodedBodySize: number;
  } | null;
}

export const PAGE_OBSERVERS_INIT = () => {
  try { performance.setResourceTimingBufferSize(2500); } catch { /* ignore */ }
  const g = globalThis as unknown as {
    __fgGpu?: GpuInitRecord & { presentTimes: number[] };
    __fgLongTasks?: Array<{ start: number; duration: number }>;
    GPUCanvasContext?: { prototype?: { getCurrentTexture?: () => unknown } };
    GPUAdapter?: { prototype?: { requestDevice?: (...args: unknown[]) => Promise<unknown> } };
    GPUDevice?: {
      prototype?: {
        createRenderPipeline?: (...args: unknown[]) => unknown;
        createRenderPipelineAsync?: (...args: unknown[]) => Promise<unknown>;
      };
    };
  };
  const gpuStats = {
    adapterCalls: [] as Array<{ start: number; end: number }>,
    deviceCalls: [] as Array<{ start: number; end: number }>,
    pipelineCalls: [] as Array<{ start: number; end: number; label?: string }>,
    hasGpuCanvasContext: typeof g.GPUCanvasContext?.prototype?.getCurrentTexture === 'function',
    presentTimes: [] as number[],
  };
  g.__fgGpu = gpuStats;
  g.__fgLongTasks = [];

  try {
    if (typeof PerformanceObserver === 'function') {
      const obs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (g.__fgLongTasks && g.__fgLongTasks.length < 500) {
            g.__fgLongTasks.push({ start: entry.startTime, duration: entry.duration });
          }
        }
      });
      obs.observe({ entryTypes: ['longtask'] });
    }
  } catch { /* longtask observer unsupported */ }

  const ctxProto = g.GPUCanvasContext?.prototype;
  if (ctxProto && typeof ctxProto.getCurrentTexture === 'function') {
    const origGetCurrentTexture = ctxProto.getCurrentTexture;
    ctxProto.getCurrentTexture = function () {
      if (gpuStats.presentTimes.length < 50000) gpuStats.presentTimes.push(performance.now());
      return origGetCurrentTexture.call(this);
    };
  }

  const navGpu = (navigator as Navigator & { gpu?: { requestAdapter?: (...args: unknown[]) => Promise<unknown> } }).gpu;
  if (navGpu && typeof navGpu.requestAdapter === 'function') {
    const origAdapter = navGpu.requestAdapter.bind(navGpu);
    navGpu.requestAdapter = (...args: unknown[]) => {
      const start = performance.now();
      return origAdapter(...args).then((adapter) => {
        gpuStats.adapterCalls.push({ start, end: performance.now() });
        return adapter;
      });
    };
  }

  const adapterProto = g.GPUAdapter?.prototype;
  if (adapterProto && typeof adapterProto.requestDevice === 'function') {
    const origDevice = adapterProto.requestDevice;
    adapterProto.requestDevice = function (...args: unknown[]) {
      const start = performance.now();
      return origDevice.apply(this, args).then((device) => {
        gpuStats.deviceCalls.push({ start, end: performance.now() });
        return device;
      });
    };
  }

  const deviceProto = g.GPUDevice?.prototype;
  if (deviceProto && typeof deviceProto.createRenderPipeline === 'function') {
    const origPipe = deviceProto.createRenderPipeline;
    deviceProto.createRenderPipeline = function (...args: unknown[]) {
      const start = performance.now();
      const res = origPipe.apply(this, args);
      const desc = args[0] as { label?: unknown } | null;
      gpuStats.pipelineCalls.push({ start, end: performance.now(), label: typeof desc?.label === 'string' ? desc.label : undefined });
      return res;
    };
  }
  if (deviceProto && typeof deviceProto.createRenderPipelineAsync === 'function') {
    const origPipeAsync = deviceProto.createRenderPipelineAsync;
    deviceProto.createRenderPipelineAsync = function (...args: unknown[]) {
      const start = performance.now();
      const desc = args[0] as { label?: unknown } | null;
      const label = typeof desc?.label === 'string' ? desc.label : undefined;
      return origPipeAsync.apply(this, args).then((res) => {
        gpuStats.pipelineCalls.push({ start, end: performance.now(), label });
        return res;
      });
    };
  }
};

export async function armPickObserver(page: Page): Promise<number> {
  return page.evaluate(() => {
    const g = globalThis as unknown as {
      __fgPickAt?: number | null;
      __IFC_LITE_LOAD_TRACE__?: { loads?: () => Array<{ loadId: string }> };
    };
    g.__fgPickAt = null;
    const input = document.getElementById('file-input-open') ?? document.querySelector('input[type="file"]');
    input?.addEventListener('change', () => {
      g.__fgPickAt ??= performance.now();
    }, { capture: true, once: true });
    return g.__IFC_LITE_LOAD_TRACE__?.loads?.().length ?? 0;
  });
}

export async function readPageExtras(page: Page): Promise<PageExtras> {
  return page.evaluate(() => {
    const g = globalThis as unknown as {
      __fgPickAt?: number | null;
      __benchFrameTimes?: number[];
      __fgGpu?: GpuInitRecord & { presentTimes: number[] };
      __fgLongTasks?: Array<{ start: number; duration: number }>;
    };
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const wasm = resources.find((r) => /ifc-lite_bg[^/]*\.wasm/i.test(r.name)) ?? null;
    const presentTimes = Array.isArray(g.__fgGpu?.presentTimes) && g.__fgGpu.presentTimes.length > 0
      ? [...g.__fgGpu.presentTimes]
      : (Array.isArray(g.__benchFrameTimes) ? [...g.__benchFrameTimes] : []);
    return {
      pickAt: g.__fgPickAt ?? null,
      presentTimes,
      gpuInit: g.__fgGpu
        ? {
            adapterCalls: [...g.__fgGpu.adapterCalls],
            deviceCalls: [...g.__fgGpu.deviceCalls],
            pipelineCalls: [...g.__fgGpu.pipelineCalls],
            hasGpuCanvasContext: g.__fgGpu.hasGpuCanvasContext,
          }
        : null,
      longTasks: Array.isArray(g.__fgLongTasks) ? [...g.__fgLongTasks] : [],
      wasmResource: wasm
        ? {
            name: wasm.name,
            fetchStart: wasm.fetchStart,
            responseEnd: wasm.responseEnd,
            duration: wasm.duration,
            transferSize: wasm.transferSize,
            encodedBodySize: wasm.encodedBodySize,
            decodedBodySize: wasm.decodedBodySize,
          }
        : null,
    };
  });
}

export function parseBatchCounts(logs: readonly string[]) {
  const joined = logs.join('\n');
  const firstBatchMatches = [...joined.matchAll(/\[useIfc\] (?:Native )?Batch #1: (\d+) meshes|\[stream\] worker\[\d+\] first batch @ [^\n]*?\((\d+) meshes\)/g)];
  const streamMatches = [...joined.matchAll(/\[useIfc\] Geometry streaming complete: (\d+) batches, (\d+) meshes/g)];
  const firstBatch = firstBatchMatches[0];
  const lastStream = streamMatches.at(-1);
  return {
    firstBatchMeshes: firstBatch ? Number(firstBatch[1] ?? firstBatch[2]) : null,
    totalBatches: lastStream ? Number(lastStream[1]) : null,
    totalMeshes: lastStream ? Number(lastStream[2]) : null,
  };
}
