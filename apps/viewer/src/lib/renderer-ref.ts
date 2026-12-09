/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { objectIdentity } from '../utils/objectIdentity.js';

let globalRendererRef: RefObject<Renderer | null> | null = null;
const unconfiguredRenderers = new WeakSet<Renderer>();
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
  for (const listener of rendererRefListeners) listener();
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
