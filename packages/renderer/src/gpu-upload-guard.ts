/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ONE guard every GPU upload path outside `render()`'s own containment
 * routes through (issue #4885).
 *
 * `render()` and `renderFrame()` already survive a lost or dying device: a
 * pre-check skips the frame, and `containFrameThrow` catches whatever a
 * mid-frame call throws. Every upload call site that runs OUTSIDE that loop —
 * `addMeshes`, `loadGeometry`, `addMesh`, `ensureMeshResources`,
 * `createMeshFromData`, and the viewer's `setAuthoringOverlayMeshes` — has none of
 * that. Before this module, a `device.createBuffer()` on a lost-but-not-yet-
 * `isInitialized()==false` device (see `getGPUDevice()`'s doc: a loss never
 * calls `destroy()`, so the zombie device stays "initialized") threw straight
 * into whatever called it: a React event handler, a store action, a streaming
 * loop. That is how 23 `out_of_memory` events landed for one Edge user in two
 * days — every one of them fallout from a device that had already died.
 */

/**
 * Is this throw the GPU device telling us it is gone?
 *
 * The discriminator is the exception TYPE, not its message, because WebGPU
 * draws exactly that line:
 *  - a call on a dead / invalid-state device throws a `DOMException`
 *    (`InvalidStateError` in Safari 26.5 — the whole of issue #2229);
 *  - host memory pressure on a HEALTHY device throws a plain `RangeError` —
 *    today from the CPU side of an upload (typed-array allocation while
 *    merging geometry: "Array buffer allocation failed"). Until #5429 the
 *    upload's own `createBuffer({ mappedAtCreation: true })` was a second
 *    source ("createBuffer failed, size (…) is too large … when
 *    mappedAtCreation == true", at sizes as small as 672 B); static geometry
 *    now uploads through `gpu-static-upload.ts`'s `createStaticGpuBuffer`,
 *    which never maps at creation and so cannot raise it.
 *
 * Treating the second as a device loss is a false positive that costs the
 * whole session — see `runGuardedGpuUpload`'s doc for how a caught RangeError
 * is instead checked against `isDeviceLost()`, not this classifier, to tell
 * loss fallout from real memory pressure. The one healthy-device
 * `DOMException` an upload could raise — `writeBuffer`'s `OperationError` for
 * a byte count that is not a multiple of 4 — is ruled out by construction:
 * `createStaticGpuBuffer` pads every payload.
 *
 * Shared by `index.ts`'s frame-level `containFrameThrow` (the ONE throw class
 * that latches mid-frame) and this module's `runGuardedGpuUpload` (the same
 * throw class latching from a call OUTSIDE the frame, #4885) — a single
 * classifier, so the two paths cannot drift on what counts as a loss signal.
 *
 * `typeof` guarded because non-DOM hosts (Node before 17, some workers) have
 * no `DOMException` global; there, no throw can be a WebGPU device signal.
 */
export function isDeviceLossThrow(error: unknown): boolean {
    return typeof DOMException !== 'undefined' && error instanceof DOMException;
}

/** Safe one-line reason from an arbitrary thrown value; never throws (e.g. `Object.create(null)`). */
export function describeGpuUploadError(error: unknown): string {
    try {
        if (error instanceof Error) return typeof error.message === 'string' ? error.message.trim() : '';
        if (typeof error === 'string') return error.trim();
        if (typeof error === 'number' || typeof error === 'boolean' || typeof error === 'bigint' || typeof error === 'symbol') {
            return String(error).trim();
        }
        if (error && typeof error === 'object') {
            const message = (error as { message?: unknown }).message;
            if (typeof message === 'string' && message.trim()) return message.trim();
            const text = String(error).trim();
            return text === '[object Object]' ? '' : text;
        }
        return '';
    } catch {
        // swallow-ok: arbitrary thrown values (e.g. Object.create(null) or throwing toString) must never break upload error handling
        return '';
    }
}

/** The outcome of one guarded upload call. */
export type GpuUploadOutcome<T> =
    | { ok: true; value: T }
    /** The device was already known lost; `run()` was never called. */
    | { ok: false; reason: 'device-lost' }
    /**
     * `run()` threw. `deviceLostAtTime` is `isDeviceLost()` re-checked
     * AFTER the throw — the loss can latch (the async `device.lost`
     * promise resolving, or a synchronous Safari throw) in the window
     * between this call's own pre-check and the failing GPU call, so a
     * caller that only trusted the pre-check would misreport that race as
     * host memory pressure.
     */
    | { ok: false; reason: 'error'; error: unknown; deviceLostAtTime: boolean };

/**
 * Run one GPU upload, gated on device loss.
 *
 * Pre-checks `isDeviceLost()` so a call site never even reaches a zombie
 * device (the common case in production: the loss already latched, and
 * something kept uploading anyway). Post-checks it in the catch so the
 * narrower race above — the loss landing mid-call — still reports correctly.
 * Never throws: the failure comes back as data, for the caller to log,
 * report to telemetry, or ignore, but never to let escape into a React tree
 * or a streaming loop that has no idea a GPU call could fail this way.
 *
 * `onLossDetected` closes the gap `render()`'s own containment does not cover
 * here: Safari's SYNCHRONOUS `DOMException` (issue #2229) reaches this catch
 * without ever having gone through `handleDeviceLost` — nothing upstream of
 * `run()` calls it, unlike the async `device.lost` promise, which the
 * `WebGPUDevice` wrapper already forwards on its own. Without this callback
 * `isDeviceLost()` would answer `false` forever after such a throw and every
 * later call on this path would keep trying the same dead device. Called
 * BEFORE the post-check below, so `deviceLostAtTime` reflects it.
 */
export function runGuardedGpuUpload<T>(
    isDeviceLost: () => boolean,
    run: () => T,
    onLossDetected?: (error: unknown) => void,
): GpuUploadOutcome<T> {
    if (isDeviceLost()) {
        return { ok: false, reason: 'device-lost' };
    }
    try {
        return { ok: true, value: run() };
    } catch (error) {
        if (isDeviceLossThrow(error)) onLossDetected?.(error);
        return { ok: false, reason: 'error', error, deviceLostAtTime: isDeviceLost() };
    }
}
