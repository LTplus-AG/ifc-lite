/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * In-page frame probe shared by both frame-time rigs (#6960).
 *
 * Installed with `page.addInitScript(installFrameProbe, config)` BEFORE the
 * viewer boots. The viewer exposes a pipeline preparation hook to the rig. The probe
 * wraps `requestAnimationFrame` (every rAF callback of one frame is folded
 * into one record keyed by the frame timestamp) and patches the WebGPU
 * prototypes the renderer calls, so a frame record says how much JS ran in
 * that frame's rAF callbacks and how much GPU work it encoded:
 *
 *   presents   `GPUCanvasContext.getCurrentTexture` calls. The viewer's loop
 *              re-arms rAF every frame but renders only when dirty, so a frame
 *              with `presents > 0` is a RENDERED frame and one without is IDLE.
 *   submits    `GPUQueue.submit` calls; `draws` every draw* on a render pass.
 *   writeBytes `GPUQueue.writeBuffer` payload bytes (uploads, uniforms);
 *              a TypedArray's offset and size are scaled from elements (#13726).
 *   uploads    the same writes split by the target buffer's usage, plus
 *              `GPUQueue.writeTexture` payload, call count and the largest
 *              single write (#13694). Diagnostic only: it says which kind of
 *              upload moved when `writeBytes` does.
 *
 * GPU work issued OUTSIDE any rAF callback (streaming uploads from a worker
 * message handler) is attributed to the next frame's `outside*` fields.
 *
 * `workDone: true` also measures `GPUQueue.onSubmittedWorkDone()` latency
 * once per frame that submitted: time from the end of that frame's rAF
 * callbacks to the queue reporting the work finished. That is queue latency
 * plus GPU execution, NOT a GPU timestamp; it is meaningful only on a real
 * GPU and the deterministic (SwiftShader) rig leaves it off.
 *
 * Everything below must stay self-contained: Playwright serialises the
 * function source into the page, so it may not reference module scope.
 */

export interface FrameProbeConfig {
  /** Measure `onSubmittedWorkDone` latency per submitting frame (real GPU only). */
  workDone: boolean;
  /** Diagnostic only. Capturing JS stacks changes the measured workload. */
  traceUploads?: boolean;
}

export interface BufferWrite {
  kind: 'vertex' | 'index' | 'uniform' | 'storage' | 'other';
  bytes: number;
  label: string;
  caller: string;
}

/** Upload bytes by destination (#13694). A buffer with several usages counts once, as the first of vertex, index, uniform, storage. */
export interface UploadBreakdown {
  vertex: number;
  index: number;
  uniform: number;
  storage: number;
  other: number;
  /** `GPUQueue.writeTexture` payload bytes; not part of `writeBytes`. */
  texture: number;
  /** `writeBuffer` plus `writeTexture` calls. */
  writes: number;
  /** Largest single write, bytes. */
  largest: number;
}

/** One rAF frame, as recorded in the page. */
export interface FrameRecord {
  /** rAF timestamp (ms, the page's performance timeline). */
  ts: number;
  /** rAF callbacks run in this frame. */
  callbacks: number;
  /** Wall ms spent inside this frame's rAF callbacks. */
  cbMs: number;
  presents: number;
  submits: number;
  draws: number;
  writeBytes: number;
  /** GPU calls made between the previous frame's callbacks and this frame's. */
  outsideSubmits: number;
  outsideWriteBytes: number;
  /** This frame's uploads, including those made outside rAF since the previous frame. */
  uploads: UploadBreakdown;
  bufferWrites?: BufferWrite[];
  /** `onSubmittedWorkDone` latency (ms) when measured and resolved, else null. */
  workDoneMs: number | null;
}

/** What `globalThis.__ifc_lite_frame_probe__` exposes to the harness. */
export interface FrameProbeHandle {
  /** Drain and return every completed frame record since the last take(). */
  take(): FrameRecord[];
  /** Presentations or GPU work still outside the drained records. */
  hasPendingWork(): boolean;
  /** Whether the page saw a WebGPU device being requested with 'timestamp-query'. */
  timestampQueryRequested(): boolean;
  /** Start a new foreground admission interval after boot/settling (#6975). */
  beginForegroundGuard(): void;
  foreground(): { visibility: string; focused: boolean; interruptions: number };
}

export const FRAME_PROBE_GLOBAL = '__ifc_lite_frame_probe__';

/** Serialized by Playwright. A pending renderer must synchronously yield
 * null so waitForFunction polls again (#13694). Once installed, run exactly
 * one validation and report failure even if a different viewport took over. */
export function prepareFramePipelines(): Promise<{ ready: boolean }> | null {
  const host = globalThis as {
    __ifc_lite_prepare_frame_pipelines__?: () => Promise<boolean>;
    __ifc_lite_render_frame__?: () => unknown;
  };
  const prepare = host.__ifc_lite_prepare_frame_pipelines__;
  // The viewport installs both hooks synchronously. Once it exposes frame
  // stats, missing preparation is a contract failure, not a slow mount.
  if (!prepare) return host.__ifc_lite_render_frame__ ? Promise.resolve({ ready: false }) : null;
  return prepare().then(ready => ({ ready: ready && prepare === host.__ifc_lite_prepare_frame_pipelines__ }));
}

export function installFrameProbe(config: FrameProbeConfig): void {
  type Fn = (...args: unknown[]) => unknown;
  type Counters = { presents: number; submits: number; draws: number; writeBytes: number };
  const host = globalThis as unknown as Record<string, unknown>;
  if (host.__ifc_lite_frame_probe__) return;

  const done: FrameRecord[] = [];
  let current: FrameRecord | null = null;
  let inCallback = false;
  const noUploads = (): UploadBreakdown => ({ vertex: 0, index: 0, uniform: 0, storage: 0, other: 0, texture: 0, writes: 0, largest: 0 });
  const outside = { submits: 0, writeBytes: 0, uploads: noUploads() };
  let pendingWrites: BufferWrite[] = [];
  let workDoneQueue: { onSubmittedWorkDone(): Promise<void> } | null = null;
  let timestampQuery = false;
  let foregroundInterruptions = 0;
  let foregroundGuard = false;
  const interrupted = () => { if (foregroundGuard) foregroundInterruptions++; };
  window.addEventListener('blur', interrupted);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') interrupted();
  });

  const bump = (field: keyof Counters, amount: number) => {
    if (inCallback && current) current[field] += amount;
    else if (field === 'submits' || field === 'writeBytes') outside[field] += amount;
  };

  const upload = (kind: Exclude<keyof UploadBreakdown, 'writes' | 'largest'>, bytes: number) => {
    const uploads = inCallback && current ? current.uploads : outside.uploads;
    uploads[kind] += bytes;
    uploads.writes += 1;
    uploads.largest = Math.max(uploads.largest, bytes);
  };
  // GPUBufferUsage.VERTEX, INDEX, UNIFORM, STORAGE.
  const bufferKind = (buffer: unknown) => {
    const usage = (buffer as { usage?: number } | undefined)?.usage ?? 0;
    return usage & 0x20 ? 'vertex' : usage & 0x10 ? 'index' : usage & 0x40 ? 'uniform' : usage & 0x80 ? 'storage' : 'other';
  };

  const patch = (proto: Record<string, unknown> | undefined, name: string, before: (self: unknown, args: unknown[]) => void) => {
    const original = proto?.[name];
    if (!proto || typeof original !== 'function') return;
    proto[name] = function patched(this: unknown, ...args: unknown[]) {
      before(this, args);
      return (original as Fn).apply(this, args);
    };
  };
  const proto = (name: string) => (host[name] as { prototype?: Record<string, unknown> } | undefined)?.prototype;

  patch(proto('GPUCanvasContext'), 'getCurrentTexture', () => bump('presents', 1));
  patch(proto('GPUQueue'), 'submit', (self) => {
    bump('submits', 1);
    if (config.workDone) workDoneQueue = self as { onSubmittedWorkDone(): Promise<void> };
  });
  patch(proto('GPUQueue'), 'writeBuffer', (_self, args) => {
    const data = args[2] as { byteLength?: number; BYTES_PER_ELEMENT?: number } | undefined;
    // Bytes, not elements: a TypedArray's dataOffset and size count elements (#13726).
    const element = data?.BYTES_PER_ELEMENT ?? 1;
    const bytes = typeof args[4] === 'number' ? args[4] * element
      : Math.max(0, (data?.byteLength ?? 0) - (typeof args[3] === 'number' ? args[3] : 0) * element);
    bump('writeBytes', bytes);
    const kind = bufferKind(args[0]);
    upload(kind, bytes);
    if (config.traceUploads) {
      // Omit the probe and its patch wrapper. Keep callers above shared
      // upload helpers too, even when the production bundle is minified.
      const caller = new Error().stack?.split('\n').slice(3, 8).map(line => line.trim()).join('\n') || '(unknown)';
      const label = (args[0] as { label?: string } | undefined)?.label ?? '';
      const writes = inCallback && current ? current.bufferWrites! : pendingWrites;
      writes.push({ kind, bytes, label, caller });
    }
  });
  // Bytes per texel of the colour formats the viewer can write (as in the
  // renderer's render-target-bytes.ts); any other format counts the bytes passed.
  const texelBytes: Record<string, number> = {
    r8unorm: 1, rg8unorm: 2, rg16float: 4, r32uint: 4, r32float: 4, rgba8unorm: 4, 'rgba8unorm-srgb': 4,
    bgra8unorm: 4, 'bgra8unorm-srgb': 4, rg32uint: 8, rgba16float: 8, rgba32float: 16,
  };
  patch(proto('GPUQueue'), 'writeTexture', (_self, args) => {
    const destination = args[0] as { texture?: { format?: unknown } } | undefined;
    const data = args[1] as { byteLength?: number } | undefined;
    const layout = args[2] as { offset?: number } | undefined;
    // GPUExtent3D: any sequence (an array or a typed array) or a dictionary.
    const extent = args[3] as ArrayLike<number> | { width?: number; height?: number; depthOrArrayLayers?: number } | undefined;
    const [width, height, depth] = extent && 'length' in extent
      ? [extent[0] ?? 0, extent[1] ?? 1, extent[2] ?? 1]
      : [extent?.width ?? 0, extent?.height ?? 1, extent?.depthOrArrayLayers ?? 1];
    // The texels the copy writes, without row padding, and never more than
    // the bytes passed: the source may be a larger shared buffer.
    const available = Math.max(0, (data?.byteLength ?? 0) - (layout?.offset ?? 0));
    const texel = texelBytes[String(destination?.texture?.format)] ?? 0;
    upload('texture', texel ? Math.min(available, width * height * depth * texel) : available);
  });
  for (const draw of ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect']) {
    patch(proto('GPURenderPassEncoder'), draw, () => bump('draws', 1));
  }
  patch(proto('GPUAdapter'), 'requestDevice', (_self, args) => {
    const descriptor = args[0] as { requiredFeatures?: Iterable<string> } | undefined;
    if (descriptor?.requiredFeatures && [...descriptor.requiredFeatures].includes('timestamp-query')) timestampQuery = true;
  });

  const finish = () => {
    if (current) done.push(current);
    current = null;
  };

  const nativeRaf = globalThis.requestAnimationFrame.bind(globalThis);
  globalThis.requestAnimationFrame = (callback: FrameRequestCallback): number => nativeRaf((ts: number) => {
    if (!current || current.ts !== ts) {
      finish();
      current = {
        ts, callbacks: 0, cbMs: 0, presents: 0, submits: 0, draws: 0, writeBytes: 0,
        outsideSubmits: outside.submits, outsideWriteBytes: outside.writeBytes, uploads: outside.uploads, workDoneMs: null,
      };
      if (config.traceUploads) {
        current.bufferWrites = pendingWrites;
        pendingWrites = [];
      }
      outside.uploads = noUploads();
      outside.submits = 0;
      outside.writeBytes = 0;
    }
    const frame = current;
    const submitsBefore = frame.submits;
    const start = performance.now();
    inCallback = true;
    try {
      callback(ts);
    } finally {
      inCallback = false;
      const end = performance.now();
      frame.cbMs += end - start;
      frame.callbacks += 1;
      const queue = workDoneQueue;
      if (config.workDone && queue && frame.submits > submitsBefore && frame.workDoneMs === null) {
        frame.workDoneMs = -1; // pending: one measurement per frame
        queue.onSubmittedWorkDone().then(
          () => { frame.workDoneMs = performance.now() - end; },
          (error: unknown) => { console.warn('[frame-probe] onSubmittedWorkDone rejected:', error); },
        );
      }
    }
  });

  const handle: FrameProbeHandle = {
    take() {
      // The open frame may still receive callbacks; only completed ones drain.
      const out = done.splice(0, done.length);
      for (const frame of out) if (frame.workDoneMs !== null && frame.workDoneMs < 0) frame.workDoneMs = null;
      return out;
    },
    hasPendingWork: () => Boolean(current?.presents || current?.draws || current?.uploads.writes ||
      current?.submits || current?.outsideSubmits || outside.uploads.writes || outside.submits),
    timestampQueryRequested: () => timestampQuery,
    beginForegroundGuard() {
      foregroundInterruptions = document.visibilityState === 'visible' && document.hasFocus() ? 0 : 1;
      foregroundGuard = true;
    },
    foreground: () => ({
      visibility: document.visibilityState, focused: document.hasFocus(), interruptions: foregroundInterruptions,
    }),
  };
  host.__ifc_lite_frame_probe__ = handle;
}

/**
 * The probe as init-script source, for `addInitScript({ content })`. Passing
 * the function itself breaks under tsx (the real-GPU rig): esbuild's
 * keep-names wraps inner functions in a module-scope `__name` helper that
 * does not exist in the page, so the shim below supplies an identity one.
 */
export function frameProbeInitScript(config: FrameProbeConfig): string {
  return `(() => { const __name = (target) => target; (${installFrameProbe.toString()})(${JSON.stringify(config)}); })();`;
}
