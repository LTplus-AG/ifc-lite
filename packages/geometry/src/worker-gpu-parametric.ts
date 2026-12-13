/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker-side `IFGP` GPU parametric descriptor toggle and per-session collector.
 * Split from `geometry.worker.ts` to keep it inside its module-size budget (mirrors `worker-compact.ts`).
 */

import { ownedWasmBuffer } from './wasm-owned-buffer.js';

export interface GeometryWorkerSetGpuParametricMessage {
  type: 'set-gpu-parametric';
  enabled: boolean;
}

type GpuParametricApi = { setGpuParametricEnabled?: (enabled: boolean) => void };

interface SessionState {
  blobs: ArrayBuffer[];
  items: number;
}

const sessionState = new WeakMap<object, SessionState>();
let enabledFlag = false;

export function setWorkerGpuParametricFlag(enabled: boolean, api: object | null): void {
  enabledFlag = enabled === true;
  if (api && 'setGpuParametricEnabled' in api) {
    const fn = (api as GpuParametricApi).setGpuParametricEnabled;
    if (typeof fn === 'function') fn.call(api, enabledFlag);
  }
}

export function applyWorkerGpuParametric(api: object | null): void {
  if (api && 'setGpuParametricEnabled' in api) {
    const fn = (api as GpuParametricApi).setGpuParametricEnabled;
    if (typeof fn === 'function') fn.call(api, enabledFlag);
  }
}

/** Temporarily disable IFGP emission on `api` without mutating the worker's configured flag (used by prefix scout). */
export function suppressWorkerGpuParametric(api: object | null): void {
  if (api && 'setGpuParametricEnabled' in api) {
    const fn = (api as GpuParametricApi).setGpuParametricEnabled;
    if (typeof fn === 'function') fn.call(api, false);
  }
}

export function collectSessionGpuParametric(session: object, source: object): void {
  if (!('takeGpuParametric' in source)) return;
  const taker = (source as { takeGpuParametric?: unknown }).takeGpuParametric;
  if (typeof taker !== 'function') return;
  const bytes = (taker as () => Uint8Array).call(source);
  if (!bytes || bytes.byteLength < 12) return;
  const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
  if (count === 0) return;
  const buf = ownedWasmBuffer(bytes);
  let st = sessionState.get(session);
  if (!st) {
    st = { blobs: [], items: 0 };
    sessionState.set(session, st);
  }
  st.blobs.push(buf);
  st.items += count;
}

export function hasSessionGpuParametric(session: object): boolean {
  const st = sessionState.get(session);
  return st !== undefined && st.blobs.length > 0;
}

export function extractCollectionGpuParametric(source: object): { gpuParametricBlobs?: ArrayBuffer[]; gpuParametricItems?: number } {
  if (!('takeGpuParametric' in source)) return {};
  const taker = (source as { takeGpuParametric?: unknown }).takeGpuParametric;
  if (typeof taker !== 'function') return {};
  const bytes = (taker as () => Uint8Array).call(source);
  if (!bytes || bytes.byteLength < 12) return {};
  const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
  if (count === 0) return {};
  return { gpuParametricBlobs: [ownedWasmBuffer(bytes)], gpuParametricItems: count };
}

export function takeSessionGpuParametric(
  session: object,
  transfers: ArrayBuffer[],
): { gpuParametricBlobs?: ArrayBuffer[]; gpuParametricItems?: number } {
  const st = sessionState.get(session);
  if (!st || st.blobs.length === 0) return {};
  const blobs = st.blobs;
  const items = st.items;
  st.blobs = [];
  st.items = 0;
  for (const b of blobs) transfers.push(b);
  return { gpuParametricBlobs: blobs, gpuParametricItems: items };
}
