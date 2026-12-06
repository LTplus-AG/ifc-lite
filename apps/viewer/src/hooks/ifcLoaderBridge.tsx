/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy facade over the canonical `useIfcLoader` and `useIfcFederation` hooks.
 *
 * Cold empty startup renders no model and never downloads the parser, geometry
 * worker glue, WASM JS bindings, cache codecs, or federation reprojection
 * (`proj4`) until a load, drop, `?model=`/`?processed=` autoload, or federation
 * operation actually starts. Every model still flows through the single
 * canonical `useIfcLoader.loadFile(file, target)` pipeline inside
 * `IfcLoaderRuntimeActive`.
 */

import { Suspense, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useShallow } from 'zustand/react/shallow';
import { lazyChunk } from '@/lib/lazy-chunk';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { useViewerStore } from '@/store';
import type { LoadTarget, useIfcLoader } from './useIfcLoader.js';
import type { useIfcFederation } from './useIfcFederation.js';
import type { ModelLoadOptions } from './modelLoadOptions.js';
import type { FiledProcessedModelRequest } from '@/lib/processed-model';

export type { LoadTarget };

export interface IfcLoaderRuntime {
  loader: ReturnType<typeof useIfcLoader>;
  federation: ReturnType<typeof useIfcFederation>;
}

const IfcLoaderRuntimeActive = lazyChunk(() =>
  Promise.all([import('./IfcLoaderRuntimeActive.js'), ensureMutationAuthoringRuntime()]).then(([m]) => m),
);

let runtime: IfcLoaderRuntime | null = null;
let requested = false;
const mountedHosts: number[] = [];
let nextHostId = 1;
let consumerCount = 0;
let fallbackRoot: Root | null = null;
let fallbackHost: HTMLDivElement | null = null;
const requestListeners = new Set<() => void>();
const hostListeners = new Set<() => void>();
const waiters = new Set<(rt: IfcLoaderRuntime) => void>();

function teardownFallbackIfUnused(): void {
  if (consumerCount > 0 || mountedHosts.length > 0) return;
  const rootToUnmount = fallbackRoot;
  const hostToRemove = fallbackHost;
  fallbackRoot = null;
  fallbackHost = null;
  runtime = null;
  requested = false;
  if (rootToUnmount || hostToRemove) {
    queueMicrotask(() => {
      rootToUnmount?.unmount();
      hostToRemove?.remove();
    });
  }
}

function useTrackLazyConsumer(): void {
  useEffect(() => {
    consumerCount += 1;
    return () => {
      consumerCount = Math.max(0, consumerCount - 1);
      teardownFallbackIfUnused();
    };
  }, []);
}

export function publishIfcLoaderRuntime(next: IfcLoaderRuntime | null): void {
  runtime = next;
  if (next) {
    for (const resolve of waiters) resolve(next);
    waiters.clear();
  }
}

function mountFallbackHostIfNeeded(): void {
  if (mountedHosts.length > 0 || fallbackRoot !== null || typeof document === 'undefined') return;
  fallbackHost = document.createElement('div');
  fallbackRoot = createRoot(fallbackHost);
  fallbackRoot.render(
    <Suspense fallback={null}>
      <IfcLoaderRuntimeActive />
    </Suspense>,
  );
}

/** Warm the loader runtime chunk in parallel with `?model=` / `?processed=` probes. */
export function preloadIfcLoaderRuntime(): void {
  if (requested) return;
  requested = true;
  for (const listener of requestListeners) listener();
  mountFallbackHostIfNeeded();
}

export function ensureIfcLoaderRuntime(): Promise<IfcLoaderRuntime> {
  if (runtime) return Promise.resolve(runtime);
  preloadIfcLoaderRuntime();
  return new Promise<IfcLoaderRuntime>((resolve) => {
    if (runtime) {
      resolve(runtime);
      return;
    }
    waiters.add(resolve);
  });
}

/**
 * Mounts `IfcLoaderRuntimeActive` once the first load is requested. Safe to
 * include in both `ViewerLayout` and `ViewportContainer`; only the first mounted
 * host activates the lazy child, handing off automatically on unmount.
 */
function subscribeRequest(listener: () => void): () => void {
  requestListeners.add(listener);
  return () => { requestListeners.delete(listener); };
}

function subscribeHosts(listener: () => void): () => void {
  hostListeners.add(listener);
  return () => { hostListeners.delete(listener); };
}

export function IfcLoaderRuntimeHost(): ReactNode {
  const [hostId] = useState(() => nextHostId++);
  const active = useSyncExternalStore(subscribeRequest, () => requested, () => false);
  const isOwner = useSyncExternalStore(subscribeHosts, () => mountedHosts[0] === hostId, () => false);

  useEffect(() => {
    mountedHosts.push(hostId);
    for (const listener of hostListeners) listener();
    return () => {
      const idx = mountedHosts.indexOf(hostId);
      if (idx !== -1) mountedHosts.splice(idx, 1);
      for (const listener of hostListeners) listener();
      teardownFallbackIfUnused();
    };
  }, [hostId]);

  if (!isOwner || !active) return null;
  return (
    <Suspense fallback={null}>
      <IfcLoaderRuntimeActive />
    </Suspense>
  );
}

export function useIfcLoaderLazy(): ReturnType<typeof useIfcLoader> {
  useTrackLazyConsumer();
  const loadFile = useCallback(
    (file: File, target?: LoadTarget, options?: ModelLoadOptions): Promise<void> =>
      runtime
        ? runtime.loader.loadFile(file, target, options)
        : ensureIfcLoaderRuntime().then((rt) => rt.loader.loadFile(file, target, options)),
    [],
  );

  const loadProcessedModel = useCallback(
    (
      request: FiledProcessedModelRequest,
      target?: LoadTarget,
      options?: ModelLoadOptions,
    ): Promise<void> =>
      runtime
        ? runtime.loader.loadProcessedModel(request, target, options)
        : ensureIfcLoaderRuntime().then((rt) => rt.loader.loadProcessedModel(request, target, options)),
    [],
  );

  return { loadFile, loadProcessedModel };
}

export function useIfcFederationLazy(): ReturnType<typeof useIfcFederation> {
  useTrackLazyConsumer();
  const { fromGlobalId, findModelForGlobalId, resolveGlobalIdFromModels } = useViewerStore(
    useShallow((s) => ({
      fromGlobalId: s.fromGlobalId,
      findModelForGlobalId: s.findModelForGlobalId,
      resolveGlobalIdFromModels: s.resolveGlobalIdFromModels,
    })),
  );

  const addModel: ReturnType<typeof useIfcFederation>['addModel'] = useCallback(
    (...args) =>
      runtime
        ? runtime.federation.addModel(...args)
        : ensureIfcLoaderRuntime().then((rt) => rt.federation.addModel(...args)),
    [],
  );
  const addProcessedModel: ReturnType<typeof useIfcFederation>['addProcessedModel'] = useCallback(
    (...args) =>
      runtime
        ? runtime.federation.addProcessedModel(...args)
        : ensureIfcLoaderRuntime().then((rt) => rt.federation.addProcessedModel(...args)),
    [],
  );
  const loadFilesSequentially: ReturnType<typeof useIfcFederation>['loadFilesSequentially'] = useCallback(
    (...args) =>
      runtime
        ? runtime.federation.loadFilesSequentially(...args)
        : ensureIfcLoaderRuntime().then((rt) => rt.federation.loadFilesSequentially(...args)),
    [],
  );
  const loadFederatedIfcx: ReturnType<typeof useIfcFederation>['loadFederatedIfcx'] = useCallback(
    (...args) =>
      runtime
        ? runtime.federation.loadFederatedIfcx(...args)
        : ensureIfcLoaderRuntime().then((rt) => rt.federation.loadFederatedIfcx(...args)),
    [],
  );
  const addIfcxOverlays: ReturnType<typeof useIfcFederation>['addIfcxOverlays'] = useCallback(
    (...args) =>
      runtime
        ? runtime.federation.addIfcxOverlays(...args)
        : ensureIfcLoaderRuntime().then((rt) => rt.federation.addIfcxOverlays(...args)),
    [],
  );
  const realignFederation: ReturnType<typeof useIfcFederation>['realignFederation'] = useCallback(
    (...args) =>
      runtime
        ? runtime.federation.realignFederation(...args)
        : ensureIfcLoaderRuntime().then((rt) => rt.federation.realignFederation(...args)),
    [],
  );

  const removeModel = useCallback((modelId: string) => {
    if (runtime) {
      runtime.federation.removeModel(modelId);
      return;
    }
    useViewerStore.getState().removeModel(modelId);
  }, []);

  const getQueryForModel = useCallback((modelId: string) => {
    return runtime ? runtime.federation.getQueryForModel(modelId) : null;
  }, []);

  const findModelForEntity = useCallback(
    (globalId: number): string | null =>
      resolveGlobalIdFromModels(globalId)?.modelId ?? findModelForGlobalId(globalId),
    [resolveGlobalIdFromModels, findModelForGlobalId],
  );

  const resolveGlobalId = useCallback(
    (globalId: number): { modelId: string; expressId: number } | null =>
      resolveGlobalIdFromModels(globalId) ?? fromGlobalId(globalId),
    [resolveGlobalIdFromModels, fromGlobalId],
  );

  return {
    addModel,
    addProcessedModel,
    removeModel,
    getQueryForModel,
    loadFilesSequentially,
    loadFederatedIfcx,
    addIfcxOverlays,
    findModelForEntity,
    resolveGlobalId,
    realignFederation,
  };
}
