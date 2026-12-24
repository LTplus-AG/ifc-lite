/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { objectIdentity } from '../utils/objectIdentity.js';

let globalRendererRef: RefObject<Renderer | null> | null = null;
const unconfiguredRenderers = new WeakSet<Renderer>();
/** Renderers whose start failed for good, and why. */
const failedRenderers = new WeakMap<Renderer, string>();
const rendererRefListeners = new Set<() => void>();
export function subscribeGlobalRenderer(listener: () => void): () => void {
  rendererRefListeners.add(listener);
  return () => { rendererRefListeners.delete(listener); };
}

/**
 * Set the global renderer reference (called by ViewportContainer / Viewport).
 * Pass `{ awaitingConfiguration: true }` when scene policy (chunking/LOD) will
 * be configured asynchronously after `renderer.init()` resolves.
 */
export function setGlobalRendererRef(
  ref: RefObject<Renderer | null> | null,
  options?: { awaitingConfiguration?: boolean },
): void {
  globalRendererRef = ref;
  const current = ref?.current;
  if (current && options?.awaitingConfiguration) unconfiguredRenderers.add(current);
  for (const listener of rendererRefListeners) listener();
}

/** Signal that scene policy configuration (chunking/LOD) has finished for `renderer`. */
export function markGlobalRendererConfigured(renderer: Renderer): void {
  unconfiguredRenderers.delete(renderer);
  failedRenderers.delete(renderer);
  for (const listener of rendererRefListeners) listener();
}

/**
 * Signal that `renderer` could not start and nothing replaces it. `whenReady()` stays pending after a failed `init()`,
 * so without this a load that waits for the renderer would wait out its whole limit (#14639).
 */
export function markGlobalRendererFailed(renderer: Renderer, reason: string): void {
  failedRenderers.set(renderer, reason);
  for (const listener of rendererRefListeners) listener();
}

/** Why `renderer` could not start; undefined while it is starting or once it runs. */
export function globalRendererFailure(renderer: Renderer): string | undefined {
  return failedRenderers.get(renderer);
}

/** True once `renderer` has completed Viewport policy setup (or did not opt into deferred setup). */
export function isGlobalRendererConfigured(renderer: Renderer): boolean {
  return !unconfiguredRenderers.has(renderer);
}

/**
 * Get the global renderer instance (for direct rendering control, e.g., IDS snapshot capture)
 */
export function getGlobalRenderer(): Renderer | null {
  return globalRendererRef?.current ?? null;
}

/** Cached IFC loads restore the instance buffers directly into the scene. */
export function readInstancedSceneRevision(): string {
  const renderer = getGlobalRenderer();
  const count = renderer?.getScene?.()?.getInstancedEntityCount?.() ?? 0;
  return count ? `${objectIdentity(renderer)}:${renderer?.getPickGeometryRevision?.() ?? count}` : '';
}

/** Track resident instance membership without invalidating on placement edits. */
export function readInstancedMembershipRevision(): string {
  const renderer = getGlobalRenderer();
  const scene = renderer?.getScene?.();
  const count = scene?.getInstancedEntityCount?.() ?? 0;
  if (!count) return '';
  const revision = scene?.getInstancedEntityRevision?.() ?? renderer?.getPickGeometryRevision?.() ?? count;
  return `${objectIdentity(renderer)}:${revision}`;
}

let globalCanvasRef: RefObject<HTMLCanvasElement | null> | null = null;
/**
 * Set the global canvas reference (called by ViewportContainer)
 */
export function setGlobalCanvasRef(ref: RefObject<HTMLCanvasElement | null>): void {
  globalCanvasRef = ref;
}

/**
 * Get the live viewport canvas (for anything outside the viewport tree that
 * needs its CSS layout size, e.g. the to-scale PDF export deriving the scale
 * the viewport is currently displaying at, #2042).
 *
 * Read `clientHeight`/`clientWidth`, never `width`/`height`. The attributes are
 * the BACKING STORE size, which is conventionally `css * devicePixelRatio`, and
 * reading them for a physical-size derivation is wrong by exactly that ratio on
 * a Retina display. Since #5383 the renderer does scale this canvas's backing
 * store by the pixel ratio, so a caller that reached for `width` reports a
 * scale off by that ratio, and nothing about the resulting PDF looks wrong.
 */
export function getGlobalCanvas(): HTMLCanvasElement | null {
  return globalCanvasRef?.current ?? null;
}

/**
 * Clear the global references (called on unmount to prevent memory leaks)
 */
export function clearGlobalRefs(): void {
  globalCanvasRef = null;
  setGlobalRendererRef(null);
}
