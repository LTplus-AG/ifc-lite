/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { captureSdkProperty } from './analytics-capture-events.js';

const OUTCOMES = {
  live: ['started', 'resumed', 'unsupported', 'blocked', 'failed', 'cancelled'],
  trace: ['started', 'empty', 'failed', 'cancelled'],
} as const;
export type RenderMode = keyof typeof OUTCOMES;
export type RenderOutcome<M extends RenderMode> = typeof OUTCOMES[M][number];
export const MAX_START_MS = 120_000;
export const MAX_CPU_MS = 1_000;

function bounded(value: unknown, max: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
}

/** Keep only diagnostic fields and the SDK's ingestion envelope. */
export function scrubRenderEvent<T extends { event?: string; properties?: Record<string, unknown> } | null>(event: T): T | null {
  if (event?.event !== 'render_transition' && event?.event !== 'render_live_frame') return event;
  const props = event.properties;
  if (!props) return null;
  const transition = event.event === 'render_transition';
  if (transition) {
    const { mode, outcome, duration_ms } = props;
    if ((mode !== 'live' && mode !== 'trace') || !OUTCOMES[mode].some(value => value === outcome)
        || !bounded(duration_ms, MAX_START_MS)) return null;
  } else if (!bounded(props.cpu_ms, MAX_CPU_MS) || typeof props.residency_miss !== 'boolean') return null;

  const fields = transition ? ['mode', 'outcome', 'duration_ms'] : ['cpu_ms', 'residency_miss'];
  for (const [key, value] of Object.entries(props)) {
    if (fields.includes(key) || captureSdkProperty(key, value)) continue;
    if (key === 'app_build_sha' && typeof value === 'string' && /^[a-f0-9]{12}$/.test(value)) continue;
    delete props[key];
  }
  return event;
}
