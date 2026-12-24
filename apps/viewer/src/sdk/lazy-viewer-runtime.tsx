/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Suspense, useContext, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { isChunkLoadError } from '@/lib/chunk-load-error';
import { recoverChunkLoad } from '@/lib/chunk-version-skew';
import { captureUnavailableChunk, ChunkBoundaryContext, lazyChunk } from '@/lib/lazy-chunk';
import { useOptionalExtensionHost, ViewerRuntimeActivationContext } from './extension-host-context';

/** Wait for handles from this provider, even when the feature module is already cached. */
export function useViewerRuntimeReady(requested = true): boolean {
  const activate = useContext(ViewerRuntimeActivationContext);
  const host = useOptionalExtensionHost();
  const hasBoundary = useContext(ChunkBoundaryContext);
  const waiting = requested && activate !== null && host === null;
  const [failure, setFailure] = useState<{ error: unknown }>();
  useEffect(() => {
    if (!waiting) return;
    let current = true;
    void activate().catch((error: unknown) => {
      if (!current) return;
      if (isChunkLoadError(error)) {
        recoverChunkLoad(error);
        if (!hasBoundary) {
          captureUnavailableChunk(error);
          return;
        }
      }
      setFailure({ error });
    });
    return () => { current = false; };
  }, [activate, hasBoundary, waiting]);
  if (waiting && failure) throw failure.error;
  return !waiting;
}

export function lazyViewerRuntimeChunk<Props extends object>(load: () => Promise<{ default: ComponentType<Props> }>) {
  type FeatureProps = { ready: boolean; props: Props; fallback: ReactNode };
  const LazyFeature = lazyChunk(async () => {
    const { default: Feature } = await load();
    return {
      default: function LoadedFeature({ ready, props, fallback }: FeatureProps) {
        return ready ? <Feature {...props} /> : fallback;
      },
    };
  });

  return function DeferredFeature(props: Props & { runtimeFallback?: ReactNode }) {
    const ready = useViewerRuntimeReady();
    const fallback = props.runtimeFallback ?? null;
    // The activation effect can commit while Suspense waits for the module.
    return <Suspense fallback={fallback}><LazyFeature ready={ready} props={props} fallback={fallback} /></Suspense>;
  };
}
