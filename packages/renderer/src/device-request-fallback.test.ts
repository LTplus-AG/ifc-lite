/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `WebGPUDevice.init()`'s staged `requestDevice()` degradation.
 *
 * Two asks go into the request and they are not equally important:
 * `requiredLimits` raises `maxBufferSize`/`maxStorageBufferBindingSize` to
 * what the adapter advertises, without which a large IFC's vertex buffer
 * exceeds the 256 MiB default and "nothing renders"; `requiredFeatures` asks
 * for `'timestamp-query'`, a purely opt-in diagnostic (issue #2670) that
 * does nothing at all unless a caller constructs a `GpuFrameTimingRecorder`.
 *
 * A single try/catch around both surrenders them together, so a rejection
 * caused by the diagnostic feature would silently cost a user the buffer
 * limits their model needs. These tests pin the staged behaviour in BOTH
 * directions — an adapter that accepts everything must still receive both
 * asks, and an adapter that rejects the feature must still end up with the
 * limits — plus that the bare last-resort request is still reachable.
 *
 * Same hand-stubbed `navigator.gpu` approach as device-adapter-info.test.ts.
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { WebGPUDevice, prewarmAdapterWithTimeout, requestAdapterWithTimeout } from './device.js';

// `configureContext()` reads GPUTextureUsage.RENDER_ATTACHMENT, which node
// does not define. Same stub as device-adapter-info.test.ts.
(globalThis as Record<string, unknown>).GPUTextureUsage ??= { COPY_SRC: 0x01, RENDER_ATTACHMENT: 0x10 };

const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

afterEach(() => {
  if (savedNavigator) {
    Object.defineProperty(globalThis, 'navigator', savedNavigator);
  } else {
    delete (globalThis as { navigator?: unknown }).navigator;
  }
});

const ADAPTER_MAX_BUFFER = 1 << 30;
const ADAPTER_MAX_STORAGE = 1 << 29;

/** A device whose `lost` promise stays pending, carrying `grantedFeatures`. */
function makeFakeDevice(grantedFeatures: readonly string[]): unknown {
  return {
    lost: new Promise(() => { /* never settles */ }),
    limits: { maxTextureDimension2D: 8192 },
    features: new Set(grantedFeatures),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function installNavigator(adapter: unknown): void {
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      gpu: {
        requestAdapter: async () => adapter,
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    },
    configurable: true,
  });
}

function makeCanvas(onConfigure?: (configuration: GPUCanvasConfiguration) => void): HTMLCanvasElement {
  return {
    width: 256,
    height: 256,
    getContext: () => ({ configure: (configuration: GPUCanvasConfiguration) => onConfigure?.(configuration) }),
  } as unknown as HTMLCanvasElement;
}

type Descriptor = { requiredLimits?: Record<string, number>; requiredFeatures?: string[] } | undefined;

interface RecordingAdapter {
  adapter: unknown;
  /** Every descriptor `init()` passed to requestDevice, in call order. */
  calls: Descriptor[];
}

/**
 * An adapter recording each `requestDevice()` descriptor. `decide` returns the
 * feature list to grant, or throws to reject that particular request — which
 * is how a driver's rejection of one specific ask is modelled.
 */
function makeRecordingAdapter(
  advertisedFeatures: readonly string[],
  decide: (descriptor: Descriptor) => readonly string[],
): RecordingAdapter {
  const calls: Descriptor[] = [];
  const adapter = {
    info: { vendor: 'testvendor', architecture: 'testarch' },
    features: new Set(advertisedFeatures),
    limits: {
      maxBufferSize: ADAPTER_MAX_BUFFER,
      maxStorageBufferBindingSize: ADAPTER_MAX_STORAGE,
    },
    requestDevice: async (descriptor?: Descriptor) => {
      calls.push(descriptor);
      return makeFakeDevice(decide(descriptor));
    },
  };
  return { adapter, calls };
}

/** Runs `fn` with console.warn captured, returning the lines it emitted. */
async function withCapturedWarnings(fn: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const realWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    lines.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
  };
  try {
    await fn();
  } finally {
    console.warn = realWarn;
  }
  return lines;
}

describe('WebGPUDevice requestDevice staging — an adapter that accepts everything', () => {
  it('configures the presented canvas texture as a bounded-readback source', async () => {
    const { adapter } = makeRecordingAdapter([], () => []);
    installNavigator(adapter);
    const configurations: GPUCanvasConfiguration[] = [];

    const device = new WebGPUDevice();
    await device.init(makeCanvas((configuration) => configurations.push(configuration)));

    assert.equal(configurations.length, 1);
    assert.equal(
      configurations[0]!.usage,
      GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      'color capture must reuse the presented texture instead of allocating a viewport-sized witness',
    );
  });

  it('asks for the raised buffer limits AND the timestamp-query feature in one request', async () => {
    const { adapter, calls } = makeRecordingAdapter(['timestamp-query'], (d) => d?.requiredFeatures ?? []);
    installNavigator(adapter);

    const device = new WebGPUDevice();
    await device.init(makeCanvas());

    assert.equal(calls.length, 1, 'a fully-accepted request must not be retried');
    // Both asks, together: dropping either on the happy path would be the
    // regression this staging exists to make impossible.
    assert.deepEqual(calls[0]?.requiredLimits, {
      maxBufferSize: ADAPTER_MAX_BUFFER,
      maxStorageBufferBindingSize: ADAPTER_MAX_STORAGE,
    });
    assert.deepEqual(calls[0]?.requiredFeatures, ['timestamp-query']);
    assert.equal(device.hasTimestampQueryFeature(), true, 'the granted feature must be reported');
  });

  it('does not request timestamp-query at all when the adapter does not advertise it', async () => {
    // Asking for a feature the adapter lacks makes requestDevice() reject
    // outright — so the feature must never appear in the request.
    const { adapter, calls } = makeRecordingAdapter([], (d) => d?.requiredFeatures ?? []);
    installNavigator(adapter);

    const device = new WebGPUDevice();
    await device.init(makeCanvas());

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.requiredFeatures, [], 'an unadvertised feature must not be requested');
    assert.equal(device.hasTimestampQueryFeature(), false);
    // The limits are still asked for — the feature's absence must not cost them.
    assert.equal(calls[0]?.requiredLimits?.maxBufferSize, ADAPTER_MAX_BUFFER);
  });
});

describe('WebGPUDevice requestDevice staging — an adapter that rejects the feature', () => {
  it('retries with the limits ALONE and keeps them, rather than dropping to a bare device', async () => {
    // The defect this pins: a driver that advertises 'timestamp-query' but
    // rejects a device request carrying it. Surrendering both asks at once
    // would give this user a 256 MiB-capped device — no render for a large
    // model — in exchange for a diagnostic they never opted into.
    const { adapter, calls } = makeRecordingAdapter(['timestamp-query'], (d) => {
      if ((d?.requiredFeatures?.length ?? 0) > 0) throw new Error('feature rejected by driver');
      return [];
    });
    installNavigator(adapter);

    const device = new WebGPUDevice();
    const warnings = await withCapturedWarnings(() => device.init(makeCanvas()));

    assert.equal(device.isInitialized(), true, 'init must still succeed');
    assert.equal(calls.length, 2, 'exactly one retry: full request, then limits-only');
    // The retry must carry the limits and NOT be a bare request.
    assert.deepEqual(calls[1]?.requiredLimits, {
      maxBufferSize: ADAPTER_MAX_BUFFER,
      maxStorageBufferBindingSize: ADAPTER_MAX_STORAGE,
    });
    assert.equal(
      calls[1]?.requiredFeatures,
      undefined,
      'the retry must drop the optional feature, not carry it again',
    );
    assert.equal(device.hasTimestampQueryFeature(), false, 'no feature was granted on the retry');
    assert.ok(
      warnings.some((w) => w.includes('requiredFeatures')),
      'the dropped feature must be logged, not silently swallowed',
    );
    assert.ok(
      !warnings.some((w) => w.includes('maxBufferSize')),
      'the limits survived, so the limits-lost warning must NOT be emitted',
    );
  });
});

describe('WebGPUDevice requestDevice staging — the bare last-resort request', () => {
  it('is still reached when even the limits-only request is rejected', async () => {
    // The pre-existing reason this fallback exists: drivers that reject
    // requiredLimits they nominally advertise. Splitting the fallback must
    // not make the bare request unreachable.
    const { adapter, calls } = makeRecordingAdapter(['timestamp-query'], (d) => {
      if (d !== undefined) throw new Error('any descriptor rejected by driver');
      return [];
    });
    installNavigator(adapter);

    const device = new WebGPUDevice();
    const warnings = await withCapturedWarnings(() => device.init(makeCanvas()));

    assert.equal(device.isInitialized(), true, 'init must still succeed on a default device');
    assert.equal(calls.length, 3, 'full request, limits-only retry, then bare');
    assert.equal(calls[2], undefined, 'the last resort must be a bare requestDevice() with no descriptor');
    assert.ok(
      warnings.some((w) => w.includes('maxBufferSize')),
      'losing the raised limits is the damaging degradation and must be logged',
    );
  });

  it('skips the limits-only retry when no feature was requested — the pre-feature behaviour', async () => {
    // With requiredFeatures empty, a limits-only retry would be byte-identical
    // to the request that just failed. This adapter advertises no feature, so
    // a rejection must go straight to the bare request: two calls, not three.
    const { adapter, calls } = makeRecordingAdapter([], (d) => {
      if (d !== undefined) throw new Error('limits rejected by driver');
      return [];
    });
    installNavigator(adapter);

    const device = new WebGPUDevice();
    await withCapturedWarnings(() => device.init(makeCanvas()));

    assert.equal(device.isInitialized(), true);
    assert.equal(calls.length, 2, 'no pointless identical retry when no feature was asked for');
    assert.equal(calls[1], undefined, 'the second call is the bare last resort');
  });
});

describe('WebGPUDevice.hasTimestampQueryFeature', () => {
  it('reports what the DEVICE granted, not what the adapter advertised', async () => {
    // An adapter can advertise the feature while the granted device does not
    // carry it (the limits-only retry, or a driver granting less than asked).
    // The getter must reflect the device, or a caller would create a query set
    // the device cannot support.
    const { adapter } = makeRecordingAdapter(['timestamp-query'], () => []);
    installNavigator(adapter);

    const device = new WebGPUDevice();
    await device.init(makeCanvas());

    assert.equal(
      device.hasTimestampQueryFeature(),
      false,
      'an advertised-but-not-granted feature must read as absent',
    );
  });

  it('is false before init() has run', async () => {
    assert.equal(new WebGPUDevice().hasTimestampQueryFeature(), false);
  });
});

describe('WebGPUDevice loss lifetime (#4885)', () => {
  for (const intentional of [false, true]) {
    it(`#7655 ${intentional ? 'owned teardown stays quiet' : 'browser destruction of the current device notifies recovery'}`, async () => {
      const loss = deferred<{ message: string; reason: string }>();
      let destroyCalls = 0;
      installNavigator({
        features: new Set<string>(), limits: {},
        requestDevice: async () => ({
          lost: loss.promise, features: new Set<string>(),
          destroy: () => { destroyCalls++; loss.resolve({ message: 'Device was destroyed.', reason: 'destroyed' }); },
        }),
      });
      const device = new WebGPUDevice();
      const notifications: Array<{ message: string; reason: string }> = [];
      device.onDeviceLost(info => notifications.push(info));
      await device.init(makeCanvas());
      const warnings = await withCapturedWarnings(async () => {
        if (intentional) device.destroy();
        else loss.resolve({ message: 'Device was destroyed.', reason: 'destroyed' });
        await Promise.resolve();
      });
      assert.equal(destroyCalls, intentional ? 1 : 0);
      assert.deepEqual(notifications, intentional ? [] : [{ message: 'Device was destroyed.', reason: 'destroyed' }]);
      assert.equal(warnings.some(line => line.includes('Device lost:')), !intentional);
    });
  }

  it('ignores a delayed loss settlement from the GPUDevice replaced by destroy()+init()', async () => {
    const firstLoss = deferred<{ message: string; reason?: string }>();
    const secondLoss = deferred<{ message: string; reason?: string }>();
    const fakeDevices = [firstLoss, secondLoss].map((loss) => ({
      lost: loss.promise,
      limits: { maxTextureDimension2D: 8192 },
      features: new Set<string>(),
      destroy: () => { /* settlement timing is controlled by the test */ },
    }));
    let nextDevice = 0;
    installNavigator({
      info: { vendor: 'testvendor', architecture: 'testarch' },
      features: new Set<string>(),
      limits: {},
      requestDevice: async () => fakeDevices[nextDevice++],
    });

    const device = new WebGPUDevice();
    const losses: string[] = [];
    device.onDeviceLost((info) => losses.push(info.message));
    await device.init(makeCanvas());
    device.destroy();
    await device.init(makeCanvas());

    firstLoss.resolve({ message: 'old device failed late', reason: 'unknown' });
    await Promise.resolve();
    assert.deepEqual(losses, [], 'the superseded device notified the replacement lifetime');

    const warnings = await withCapturedWarnings(async () => {
      secondLoss.resolve({ message: 'replacement failed', reason: 'unknown' });
      await Promise.resolve();
    });
    assert.deepEqual(losses, ['replacement failed'], 'the active device loss must still notify');
    assert.ok(warnings.some((line) => line.includes('replacement failed')));
  });
});

describe('WebGPUDevice adapter request bound (#9076)', () => {
  it('rejects init() instead of hanging when requestAdapter() never settles', async (t) => {
    Object.defineProperty(globalThis, 'navigator', {
      value: { gpu: { requestAdapter: () => new Promise(() => { /* a broken driver: never settles */ }) } },
      configurable: true,
    });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = Symbol('pending');
    const init = new WebGPUDevice().init(makeCanvas()).then(() => 'resolved', (error: unknown) => error);
    t.mock.timers.tick(10_000);
    const outcome = await Promise.race([init, new Promise<typeof pending>((done) => setImmediate(() => done(pending)))]);
    assert.notEqual(outcome, pending, 'init() must settle once the adapter request times out');
    assert.ok(outcome instanceof Error, 'init() must reject, so callers can show the no-GPU error');
    assert.match(outcome.message, /adapter request timed out/);
  });

  it('prewarmAdapterWithTimeout claims prewarmed device once and falls back to fresh adapter after loss', async () => {
    let adapterCalls = 0;
    let deviceCalls = 0;
    const lostFirst = deferred<{ message: string; reason?: string }>();
    const gpu = {
      getPreferredCanvasFormat: () => 'bgra8unorm',
      requestAdapter: async () => {
        const id = ++adapterCalls;
        return {
          info: { vendor: `v${id}`, architecture: 'a' },
          features: new Set<string>(),
          limits: {},
          requestDevice: async () => {
            const devId = ++deviceCalls;
            return {
              lost: devId === 1 ? lostFirst.promise : new Promise(() => {}),
              limits: { maxTextureDimension2D: 8192 },
              features: new Set<string>(),
              destroy: () => {},
            };
          },
        };
      },
    } as unknown as GPU;
    Object.defineProperty(globalThis, 'navigator', { value: { gpu }, configurable: true });

    // Pure requestAdapterWithTimeout must not call requestDevice().
    const pure = await requestAdapterWithTimeout(gpu);
    assert.ok(pure);
    assert.equal(adapterCalls, 1);
    assert.equal(deviceCalls, 0);

    // Opt-in prewarm requests adapter + device once, then WebGPUDevice.init() claims it with 0 extra calls.
    const prewarmed = await prewarmAdapterWithTimeout(gpu);
    assert.ok(prewarmed);
    await Promise.resolve();
    assert.equal(adapterCalls, 2);
    assert.equal(deviceCalls, 1);

    // Simulate device loss before claim: init() must NOT reuse the expired adapter; it must request a fresh adapter.
    lostFirst.resolve({ message: 'prewarm lost', reason: 'unknown' });
    await Promise.resolve();
    await Promise.resolve();
    const wgpu = new WebGPUDevice();
    await wgpu.init(makeCanvas());
    assert.equal(adapterCalls, 3, 'fresh adapter requested after prewarmed device was lost');
    assert.equal(deviceCalls, 2);
  });

  it('WebGPUDevice.init() adopts a live prewarmed device directly without re-requesting adapter or device', async () => {
    let adapterCalls = 0;
    let deviceCalls = 0;
    let configuredWith: unknown = null;
    const prewarmedDevice = {
      lost: new Promise(() => {}),
      limits: { maxTextureDimension2D: 8192 },
      features: new Set<string>(),
      destroy: () => {},
    };
    const gpu = {
      getPreferredCanvasFormat: () => 'bgra8unorm',
      requestAdapter: async () => {
        adapterCalls++;
        return {
          info: { vendor: 'prewarm-vendor', architecture: 'prewarm-arch' },
          features: new Set<string>(),
          limits: {},
          requestDevice: async () => {
            deviceCalls++;
            return prewarmedDevice;
          },
        };
      },
    } as unknown as GPU;
    Object.defineProperty(globalThis, 'navigator', { value: { gpu }, configurable: true });

    const prewarmed = await prewarmAdapterWithTimeout(gpu);
    assert.ok(prewarmed);
    await Promise.resolve();
    assert.equal(adapterCalls, 1);
    assert.equal(deviceCalls, 1);

    const canvas = {
      getContext: () => ({ configure: (cfg: { device: unknown }) => { configuredWith = cfg.device; } }),
    } as unknown as HTMLCanvasElement;
    const wgpu = new WebGPUDevice();
    await wgpu.init(canvas);
    assert.equal(configuredWith, prewarmedDevice, 'canvas configure must receive the exact prewarmed GPUDevice');
    assert.equal(adapterCalls, 1, 'live prewarm adoption must not request another adapter');
    assert.equal(deviceCalls, 1, 'live prewarm adoption must not request another device');
  });

  it('replays staged requestDevice degradation warnings when WebGPUDevice.init() adopts a prewarmed default device', async () => {
    const { adapter, calls } = makeRecordingAdapter(['timestamp-query'], (d) => {
      if (d !== undefined) throw new Error('any descriptor rejected by driver');
      return [];
    });
    installNavigator(adapter);

    const prewarmWarnings = await withCapturedWarnings(async () => {
      const prewarmed = await prewarmAdapterWithTimeout(navigator.gpu);
      assert.ok(prewarmed);
      // Let all 3 staged fallback retries settle inside the prewarm promise.
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    assert.equal(prewarmWarnings.length, 0, 'prewarm probe itself stays quiet until the device is adopted');
    assert.equal(calls.length, 3, 'prewarm ran the full 3-stage fallback');

    const device = new WebGPUDevice();
    const adoptWarnings = await withCapturedWarnings(() => device.init(makeCanvas()));
    assert.equal(device.isInitialized(), true);
    assert.equal(calls.length, 3, 'adoption reuses the prewarmed device with no extra requestDevice calls');
    assert.ok(adoptWarnings.some((w) => w.includes('requiredFeatures')), 'replays the dropped-feature warning');
    assert.ok(adoptWarnings.some((w) => w.includes('maxBufferSize')), 'replays the default-device maxBufferSize warning');
  });
});
