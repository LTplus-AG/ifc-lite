/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The 2D drawing's runtime (generation, persistence, the 3D cut feed) runs in
 * `DrawingRuntimeHost`, next to the federated geometry in `ViewportContainer`,
 * whether or not any drawing view is on screen. A view can be mounted anywhere
 * (the floating window today, the bottom strip next, a pop-out window), so the
 * host publishes what a view needs here instead of threading props (#5492).
 */

import { useSyncExternalStore } from 'react';
import type { CoordinateInfo, GeometryResult } from '@ifc-lite/geometry';

export interface DrawingRuntime {
  /** Model geometry with the workspace placement applied while a drawing is active. */
  geometryResult: GeometryResult | null | undefined;
  /** Coordinate frame of the unplaced source geometry (IFC annotation filtering). */
  sourceCoordinateInfo: CoordinateInfo | undefined;
  generateDrawing: (isRegenerate?: boolean) => Promise<void>;
  isRegenerating: boolean;
}

const NO_RUNTIME: DrawingRuntime = {
  geometryResult: null,
  sourceCoordinateInfo: undefined,
  generateDrawing: async () => {
    console.warn('[drawing] generateDrawing called with no DrawingRuntimeHost mounted');
  },
  isRegenerating: false,
};

type RuntimeWaiter = { resolve: () => void; reject: (error: Error) => void };
let runtime: DrawingRuntime = NO_RUNTIME;
const listeners = new Set<() => void>();
let runtimeActivator: (() => Promise<void>) | null = null;
const runtimeWaiters = new Set<RuntimeWaiter>();

function rejectRuntimeWaiters(error: Error): void {
  for (const waiter of runtimeWaiters) waiter.reject(error);
  runtimeWaiters.clear();
}

export function failDrawingRuntimeWaiters(error: unknown): void {
  rejectRuntimeWaiters(error instanceof Error ? error : new Error(String(error)));
}

export function publishDrawingRuntime(next: DrawingRuntime | null): void {
  runtime = next ?? NO_RUNTIME;
  listeners.forEach((listener) => listener());
  if (runtime !== NO_RUNTIME) {
    for (const waiter of runtimeWaiters) waiter.resolve();
    runtimeWaiters.clear();
  }
}

export function registerDrawingRuntimeActivator(activator: (() => Promise<void>) | null): () => void {
  runtimeActivator = activator;
  if (activator && runtime === NO_RUNTIME && runtimeWaiters.size > 0) {
    void Promise.resolve().then(activator).catch(failDrawingRuntimeWaiters);
  }
  return () => {
    if (runtimeActivator !== activator) return;
    runtimeActivator = null;
    queueMicrotask(() => {
      if (runtimeActivator === null && runtime === NO_RUNTIME && runtimeWaiters.size > 0) {
        rejectRuntimeWaiters(new Error('The native drawing runtime host is unavailable.'));
      }
    });
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getRuntime(): DrawingRuntime {
  return runtime;
}

export function currentDrawingRuntime(): DrawingRuntime | null { return runtime === NO_RUNTIME ? null : runtime; }

/** Automation uses the same viewer-scoped queue as the panel; absence is a refusal. */
export function requireDrawingRuntime(): DrawingRuntime {
  if (runtime === NO_RUNTIME) throw new Error('The native drawing runtime host is unavailable.');
  return runtime;
}

/** Wakes the lazy `DrawingRuntimeHost` engine if mounted and still dormant. */
export async function ensureDrawingRuntime(): Promise<DrawingRuntime> {
  if (runtime !== NO_RUNTIME) return runtime;
  const activator = runtimeActivator;
  if (!activator) return requireDrawingRuntime();
  let waiter: RuntimeWaiter | null = null;
  const ready = new Promise<void>((resolve, reject) => {
    waiter = { resolve, reject };
    runtimeWaiters.add(waiter);
  });
  try {
    await Promise.all([Promise.resolve().then(activator), ready]);
  } finally {
    if (waiter) runtimeWaiters.delete(waiter);
  }
  return requireDrawingRuntime();
}

export function useDrawingRuntime(): DrawingRuntime {
  return useSyncExternalStore(subscribe, getRuntime, getRuntime);
}
