/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer } from '@ifc-lite/renderer';
import { posthog } from './analytics.js';
import { isAnalyticsOptedOut } from './analytics-consent.js';
import { MAX_CPU_MS, MAX_START_MS, type RenderMode, type RenderOutcome } from './analytics-render-events.js';

function capture(event: 'render_transition' | 'render_live_frame', properties: Record<string, unknown>) {
  try {
    posthog.capture(event, properties);
  } catch {
    // swallow-ok: a telemetry failure must never change rendering or expose SDK errors.
  }
}

/** Cleanup can beat a pending activation. Only its first terminal outcome counts. */
export function beginRenderTransition<M extends RenderMode>(mode: M) {
  const start = performance.now();
  let settled = isAnalyticsOptedOut();
  return (outcome: RenderOutcome<M>) => {
    if (settled) return;
    settled = true;
    const duration_ms = Math.min(MAX_START_MS, Math.max(0, Math.round(performance.now() - start)));
    capture('render_transition', { mode, outcome, duration_ms });
  };
}

/** The viewport renders on demand. Never request a frame or count an idle snapshot twice. */
export function sampleLiveFrames(renderer: Pick<Renderer, 'getFrameStats'>) {
  let since = performance.now();
  let remaining = 12;
  const timer = setInterval(() => {
    // A callback already queued at cancellation must respect the cap too.
    if (remaining <= 0) return;
    const previous = since;
    since = performance.now();
    if (document.hidden || isAnalyticsOptedOut()) return;
    const frame = renderer.getFrameStats();
    if (!frame || !(frame.timestamp > previous && frame.timestamp <= since)
        || !Number.isFinite(frame.cpuMs) || frame.cpuMs < 0) return;
    capture('render_live_frame', {
      cpu_ms: Math.min(MAX_CPU_MS, Math.round(frame.cpuMs)),
      residency_miss: frame.batchesNotResident > 0,
    });
    if (--remaining === 0) clearInterval(timer);
  }, 10_000);
  return () => { remaining = 0; clearInterval(timer); };
}
