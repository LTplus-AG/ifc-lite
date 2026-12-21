/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RenderDegradationMonitor, type RenderDegradationInfo } from './render-degradation.js';

const MAX_DEGRADED_SELF_RETRIES = 3;
const WARNING_INTERVAL_MS = 1000;

/** Session diagnostics and the current run of failed frames have different lifetimes. */
export class RendererFrameFailures {
    private readonly monitor = new RenderDegradationMonitor();
    private readonly listeners = new Set<(info: RenderDegradationInfo) => void>();
    private consecutive = 0;
    // A first failure during the first second of page life must still be logged.
    private lastWarning = -Infinity;
    count = 0;
    lastError = '';

    record(error: unknown): string {
        this.count++;
        this.lastError = error instanceof Error ? error.message : String(error);
        return this.lastError;
    }

    completed(): void {
        this.consecutive = 0;
    }

    subscribe(listener: (info: RenderDegradationInfo) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Both synchronous frame throws and asynchronous scope rejections share this budget. */
    shouldWarn(): boolean {
        const now = performance.now();
        if (now - this.lastWarning <= WARNING_INTERVAL_MS) return false;
        this.lastWarning = now;
        return true;
    }

    degraded(detail: string, origin: RenderDegradationInfo['origin'], host: { requestRender(): void }): void {
        // The host already consumed the dirty flag. Drive a bounded number of retries
        // before relying on interaction or streaming to request another frame.
        if (++this.consecutive <= MAX_DEGRADED_SELF_RETRIES) host.requestRender();

        const info = this.monitor.note(this.consecutive, detail, origin);
        if (!info) return;
        console.warn(
            `[Renderer] ${info.consecutiveDegradedFrames} consecutive frames degraded without one completing — the viewport is not updating.`,
        );
        for (const listener of this.listeners) {
            try {
                listener(info);
            } catch (e) {
                console.error('[Renderer] onPersistentRenderDegradation listener threw:', e);
            }
        }
    }
}
