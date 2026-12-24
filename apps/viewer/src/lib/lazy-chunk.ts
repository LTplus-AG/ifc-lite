/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `React.lazy` for the viewer (#10684). A rejected `lazy()` import re-throws
 * from render, and most lazy roots have no error boundary, so one chunk that
 * would not load unmounted the whole app. Here a chunk-load failure renders
 * nothing, unless a `ChunkErrorBoundary` is above it, which then shows its
 * labelled card as before. Any other rejection still rejects.
 *
 * Vite usually sees the failure first. The same recovery handles loaders
 * whose rejection arrives without a preload event.
 */

import { createContext, lazy, useContext, useEffect, type ComponentType, type LazyExoticComponent } from 'react';
import { isChunkLoadError } from './chunk-load-error.js';
import { afterChunkReloadWindow, recoverChunkLoad } from './chunk-version-skew.js';
import { posthog } from './analytics.js';

/** True under a `ChunkErrorBoundary`, which has a fallback for a failed chunk. */
export const ChunkBoundaryContext = createContext(false);

/**
 * The menu or dialog `chunk` is, for a host that stays mounted after it is closed. Without it the placeholder of
 * a missing chunk could not tell that the user opened it again. Chunks further inside have their own ways to open.
 * A {@link lazyDialog} needs no host.
 */
export const ChunkHostContext = createContext<{ chunk: unknown; open: boolean; close: () => void } | null>(null);

const reportedChunks = new WeakSet<object>();

/** Share reporting when the same rejected import reaches multiple consumers. */
export function captureUnavailableChunk(error: unknown, label?: string): void {
  if (typeof error === 'object' && error !== null) {
    if (reportedChunks.has(error)) return;
    reportedChunks.add(error);
  }
  afterChunkReloadWindow(() => {
    posthog.captureException(error, label
      ? { context: 'lazy_chunk_boundary', lazy_chunk: label }
      : { context: 'lazy_chunk_unavailable' });
  });
}

type DialogProps = { open: boolean; onOpenChange: (open: boolean) => void };

function unavailable(err: unknown, chunk: () => unknown, dialog: boolean): (props: Partial<DialogProps>) => null {
  let reported = false;
  let mounted = false;
  return function ChunkUnavailable(props: Partial<DialogProps>) {
    const hasBoundary = useContext(ChunkBoundaryContext) && !dialog;
    const onOpenChange = dialog ? props.onOpenChange : undefined;
    const nearest = useContext(ChunkHostContext);
    const host = nearest?.chunk === chunk() ? nearest : null;
    const open = host?.open ?? (!dialog || props.open !== false);
    const close = host?.close;
    useEffect(() => {
      // React keeps the failed import, so opening this again loads nothing: say so again.
      if (open && mounted) recoverChunkLoad(err);
      mounted = true;
      // Nothing is there to be closed, and the next request has to count as an opening.
      if (!open) return;
      if (close) close();
      else onOpenChange?.(false);
    }, [open, close, onOpenChange]);
    useEffect(() => {
      if (reported || hasBoundary) return;
      reported = true;
      captureUnavailableChunk(err);
    }, [hasBoundary]);
    if (hasBoundary) throw err;
    return null;
  };
}

// Same constraint as React.lazy.
export function lazyChunk<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  dialog = false,
): LazyExoticComponent<T> {
  const chunk: LazyExoticComponent<T> = lazy(() =>
    load().catch((err: unknown) => {
      if (!isChunkLoadError(err)) throw err;
      recoverChunkLoad(err);
      console.warn('[lazy-chunk] chunk unavailable; rendering nothing until reload', err);
      // The placeholder reads no props but a lazyDialog's own, so it can stand in for any component type T.
      return { default: unavailable(err, () => chunk, dialog) as unknown as T };
    }),
  );
  return chunk;
}

/**
 * A dialog that stays mounted after it is closed, inside a panel or tab that works without it. When it is missing it
 * says so and closes, on every opening. A `ChunkErrorBoundary` around it would take the panel down with it (#14702).
 */
export function lazyDialog(load: () => Promise<{ default: ComponentType<DialogProps> }>): LazyExoticComponent<ComponentType<DialogProps>> {
  return lazyChunk(load, true);
}
