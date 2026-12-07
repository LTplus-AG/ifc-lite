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

interface PrewarmedDeviceEntry {
  adapter: GPUAdapter;
  promise: Promise<GPUDevice | null>;
  lost: boolean;
  warnings: unknown[][];
}

/** One-shot pre-requested GPUDevice stashed after the viewer's opt-in boot probe succeeds. */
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
export async function requestDeviceForAdapter(
  adapter: GPUAdapter,
  onWarn: (...args: unknown[]) => void = (...args) => console.warn(...args),
): Promise<GPUDevice> {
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
    if (requiredFeatures.length > 0) {
      onWarn(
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
      onWarn('[WebGPU] requestDevice() also rejected the limits-only request:', e);
    }
  }
  if (!device) {
    onWarn(
      '[WebGPU] falling back to a default device with no required limits — ' +
        'a large model may exceed the default maxBufferSize and fail to render.',
    );
    device = await adapter.requestDevice();
  }
  return device;
}

function prewarmDeviceForAdapter(gpu: GPU, adapter: GPUAdapter): void {
  if (prewarmedDevices.has(gpu) || typeof adapter.requestDevice !== 'function') return;
  const entry: PrewarmedDeviceEntry = { adapter, promise: Promise.resolve(null), lost: false, warnings: [] };
  entry.promise = requestDeviceForAdapter(adapter, (...args) => { entry.warnings.push(args); }).then(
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

/** `gpu.requestAdapter()`, rejecting once {@link ADAPTER_REQUEST_TIMEOUT_MS} passes unsettled. Pure: does not consume the adapter. */
export async function requestAdapterWithTimeout(gpu: GPU, options?: GPURequestAdapterOptions): Promise<GPUAdapter | null> {
  return requestFreshAdapter(gpu, options);
}

/**
 * Opt-in boot capability probe (used by the viewer's `useWebGPU`): requests an
 * adapter and immediately starts a single one-shot `requestDevice()` so
 * `WebGPUDevice.init()` can claim the ready device on first mount. Because
 * `requestDevice()` consumes the adapter, it is never stashed separately.
 */
export async function prewarmAdapterWithTimeout(gpu: GPU): Promise<GPUAdapter | null> {
  const adapter = await requestFreshAdapter(gpu);
  if (adapter) prewarmDeviceForAdapter(gpu, adapter);
  return adapter;
}

/** Internal `WebGPUDevice.init()` entry: synchronously claims a prewarmed adapter+device entry if present. */
export function takePrewarmedDevice(gpu: GPU): Promise<{ adapter: GPUAdapter; device: GPUDevice } | null> | null {
  const entry = prewarmedDevices.get(gpu);
  if (!entry) return null;
  prewarmedDevices.delete(gpu);
  return entry.promise.then((device) => {
    if (!device || entry.lost) return null;
    for (const args of entry.warnings) console.warn(...args);
    return { adapter: entry.adapter, device };
  });
}

/** Internal `WebGPUDevice.init()` entry: requests a fresh unexpired adapter under the timeout bound. */
export async function acquireAdapterWithTimeout(gpu: GPU, options?: GPURequestAdapterOptions): Promise<GPUAdapter | null> {
  return requestFreshAdapter(gpu, options);
}
