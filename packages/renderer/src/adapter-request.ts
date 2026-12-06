/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bound on `requestAdapter()`. A conformant browser settles it with an adapter
 * or null, but a broken driver, a remote session or a GPU-less headless browser
 * can leave it pending forever, so nothing downstream could show an error
 * (#9076). Past the bound the request rejects with "GPU adapter request timed out".
 */
export const ADAPTER_REQUEST_TIMEOUT_MS = 10_000;

/** One-shot unused adapters stashed by pre-init capability probes (e.g. `useWebGPU`). */
const prewarmedAdapters = new WeakMap<GPU, GPUAdapter>();

interface PrewarmedDeviceEntry {
  adapter: GPUAdapter;
  promise: Promise<GPUDevice | null>;
  lost: boolean;
}

/** One-shot pre-requested GPUDevice stashed after the boot capability probe succeeds. */
const prewarmedDevices = new WeakMap<GPU, PrewarmedDeviceEntry>();

async function requestFreshAdapter(gpu: GPU, options?: GPURequestAdapterOptions): Promise<GPUAdapter | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('GPU adapter request timed out')), ADAPTER_REQUEST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([gpu.requestAdapter(options), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Request a `GPUDevice` from `adapter` using the renderer's 3-stage degradation:
 * full (raised limits + optional `timestamp-query`) -> limits only -> default.
 */
export async function requestDeviceForAdapter(adapter: GPUAdapter, logWarnings = true): Promise<GPUDevice> {
  const limits = adapter.limits;
  const requiredLimits: Record<string, number> = {};
  if (limits?.maxBufferSize) requiredLimits.maxBufferSize = limits.maxBufferSize;
  if (limits?.maxStorageBufferBindingSize) requiredLimits.maxStorageBufferBindingSize = limits.maxStorageBufferBindingSize;

  const requiredFeatures: GPUFeatureName[] = [];
  if (adapter.features?.has('timestamp-query')) requiredFeatures.push('timestamp-query');

  let device: GPUDevice | null = null;
  try {
    device = await adapter.requestDevice({ requiredLimits, requiredFeatures });
  } catch (e) {
    if (logWarnings && requiredFeatures.length > 0) {
      console.warn(
        '[WebGPU] requestDevice() rejected the request carrying requiredFeatures; ' +
          'retrying with the buffer limits alone (GPU timestamp queries unavailable):',
        e,
      );
    }
  }
  if (!device && requiredFeatures.length > 0) {
    try {
      device = await adapter.requestDevice({ requiredLimits });
    } catch (e) {
      if (logWarnings) console.warn('[WebGPU] requestDevice() also rejected the limits-only request:', e);
    }
  }
  if (!device) {
    if (logWarnings) {
      console.warn(
        '[WebGPU] falling back to a default device with no required limits — ' +
          'a large model may exceed the default maxBufferSize and fail to render.',
      );
    }
    device = await adapter.requestDevice();
  }
  return device;
}

function prewarmDeviceForAdapter(gpu: GPU, adapter: GPUAdapter): void {
  if (prewarmedDevices.has(gpu) || typeof adapter.requestDevice !== 'function') return;
  const entry: PrewarmedDeviceEntry = { adapter, promise: Promise.resolve(null), lost: false };
  entry.promise = requestDeviceForAdapter(adapter, false).then(
    (device) => {
      const lostPromise = (device as GPUDevice & { lost?: Promise<unknown> }).lost;
      if (lostPromise) {
        void lostPromise.then(() => {
          entry.lost = true;
          if (prewarmedDevices.get(gpu) === entry) prewarmedDevices.delete(gpu);
        });
      }
      return device;
    },
    () => {
      entry.lost = true;
      if (prewarmedDevices.get(gpu) === entry) prewarmedDevices.delete(gpu);
      return null;
    },
  );
  prewarmedDevices.set(gpu, entry);
}

/** `gpu.requestAdapter()`, rejecting once {@link ADAPTER_REQUEST_TIMEOUT_MS} passes unsettled. */
export async function requestAdapterWithTimeout(gpu: GPU, options?: GPURequestAdapterOptions): Promise<GPUAdapter | null> {
  const adapter = await requestFreshAdapter(gpu, options);
  if (adapter && options === undefined && !prewarmedAdapters.has(gpu)) {
    prewarmedAdapters.set(gpu, adapter);
    prewarmDeviceForAdapter(gpu, adapter);
  }
  return adapter;
}

/** Internal `WebGPUDevice.init()` entry: consumes one prewarmed adapter+device pair if available. */
export async function acquirePrewarmedDevice(gpu: GPU): Promise<{ adapter: GPUAdapter; device: GPUDevice } | null> {
  const entry = prewarmedDevices.get(gpu);
  if (!entry) return null;
  prewarmedDevices.delete(gpu);
  if (prewarmedAdapters.get(gpu) === entry.adapter) prewarmedAdapters.delete(gpu);
  const device = await entry.promise;
  if (!device || entry.lost) return null;
  return { adapter: entry.adapter, device };
}

/** Internal `WebGPUDevice.init()` entry: consumes one prewarmed probe adapter if available. */
export async function acquireAdapterWithTimeout(gpu: GPU, options?: GPURequestAdapterOptions): Promise<GPUAdapter | null> {
  if (options === undefined) {
    const stashed = prewarmedAdapters.get(gpu);
    if (stashed) {
      prewarmedAdapters.delete(gpu);
      return stashed;
    }
  }
  return requestFreshAdapter(gpu, options);
}
