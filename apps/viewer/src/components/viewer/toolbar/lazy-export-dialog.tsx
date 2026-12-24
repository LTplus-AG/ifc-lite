/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keeps toolbar export dialogs and their format-specific exporters out of the
 * startup bundle until the user hovers, focuses, or activates that export
 * button.
 *
 * Manages the dynamic `import()` with ordinary React state rather than a
 * module-scoped `React.lazy` wrapper so:
 * - Before activation, the caller's exact `trigger` element stays mounted in
 *   place (zero layout shift, zero DOM churn while loading, zero chunk fetch
 *   on boot).
 * - Hover/focus warms the chunk; clicking loads the dialog and replays the
 *   trigger click once so the dialog opens on the first click.
 * - Hidden `AutoOpenTrigger`s (from the command palette / mobile export
 *   runner) load immediately without rendering a bare button before the chunk
 *   arrives, so their own mount effect opens the dialog once.
 * - Chunk-load failures clear `inFlight` so a subsequent click genuinely
 *   retries, preserve the trigger in the DOM even outside a
 *   `ChunkErrorBoundary`, surface chunk recovery/telemetry + a toast, and
 *   never loop with `AutoOpenTrigger`.
 */

import {
  cloneElement,
  forwardRef,
  isValidElement,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type HTMLAttributes,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { toast } from '@/components/ui/toast';
import { resolve } from '@/i18n/registry';
import { isChunkLoadError } from '@/lib/chunk-load-error';
import { recoverChunkLoad } from '@/lib/chunk-version-skew';
import { captureUnavailableChunk } from '@/lib/lazy-chunk';
import type { ExportSurface } from '@/lib/analytics-export-events';
import type { ExportDialogComponent } from './export-commands';

interface TriggerElementProps extends HTMLAttributes<HTMLElement> {
  ref?: React.Ref<HTMLElement>;
}

interface ReplayTriggerProps extends HTMLAttributes<HTMLElement> {
  trigger: ReactElement<TriggerElementProps>;
  onReplayed: () => void;
}

const ReplayTrigger = forwardRef<HTMLElement, ReplayTriggerProps>(
  function ReplayTrigger(props, forwardedRef) {
    const { trigger, onReplayed, ...radixProps } = props;
    const nodeRef = useRef<HTMLElement | null>(null);
    const replayedRef = useRef(false);

    useLayoutEffect(() => {
      if (replayedRef.current || !nodeRef.current) return;
      replayedRef.current = true;
      nodeRef.current.click();
      onReplayed();
    }, [onReplayed]);

    return cloneElement(trigger, {
      ...radixProps,
      ref: (node: HTMLElement | null) => {
        nodeRef.current = node;
        if (typeof forwardedRef === 'function') forwardedRef(node);
        else if (forwardedRef) forwardedRef.current = node;
        const origRef = trigger.props.ref;
        if (typeof origRef === 'function') origRef(node);
        else if (origRef && 'current' in origRef) (origRef as { current: HTMLElement | null }).current = node;
      },
    });
  },
);

function handleActivationFailure(error: unknown): void {
  if (isChunkLoadError(error)) {
    recoverChunkLoad(error, true);
    captureUnavailableChunk(error, 'Export dialog');
  }
  console.warn('[export] Dialog chunk failed to load:', error);
  toast.error(resolve('viewerShell.chunkError.loadFailed', { label: resolve('ribbon.file.exportGroup') }));
}

export function createLazyExportDialog(
  load: () => Promise<{ default: ExportDialogComponent }>,
): ExportDialogComponent {
  let loaded: ExportDialogComponent | null = null;
  let inFlight: Promise<ExportDialogComponent> | null = null;

  const loadDialog = (): Promise<ExportDialogComponent> => {
    if (loaded) return Promise.resolve(loaded);
    if (inFlight) return inFlight;
    const pending = load().then(
      ({ default: component }) => {
        loaded = component;
        inFlight = null;
        return component;
      },
      (error: unknown) => {
        inFlight = null;
        throw error;
      },
    );
    inFlight = pending;
    return pending;
  };

  const warm = (): void => {
    void loadDialog().catch((error: unknown) => {
      console.warn('[export] Dialog preload failed:', error);
    });
  };

  return function LazyExportDialog({ surface, trigger }: { trigger?: ReactNode; surface: ExportSurface }) {
    const isHiddenAutoTrigger = isValidElement<TriggerElementProps>(trigger) && Boolean(trigger.props.hidden);
    const autoOpen = !trigger || isHiddenAutoTrigger;
    const [DialogComponent, setDialogComponent] = useState<ExportDialogComponent | null>(() => loaded);
    const [replayOpen, setReplayOpen] = useState(false);
    const mountedRef = useRef(true);
    const autoFailedRef = useRef(false);
    const activatingRef = useRef(false);

    useLayoutEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }, []);

    useLayoutEffect(() => {
      if (!autoOpen || DialogComponent || autoFailedRef.current) return;
      let cancelled = false;
      void loadDialog().then(
        (component) => {
          if (!cancelled) setDialogComponent(() => component);
        },
        (error: unknown) => {
          if (cancelled) return;
          autoFailedRef.current = true;
          handleActivationFailure(error);
        },
      );
      return () => {
        cancelled = true;
      };
    }, [autoOpen, DialogComponent]);

    const handleReplayed = useCallback(() => setReplayOpen(false), []);

    if (!DialogComponent) {
      if (autoOpen || !isValidElement<TriggerElementProps>(trigger)) return null;
      const origClick = trigger.props.onClick;
      const origEnter = trigger.props.onPointerEnter;
      const origFocus = trigger.props.onFocus;
      return cloneElement(trigger, {
        onPointerEnter: (event: PointerEvent<HTMLElement>) => {
          warm();
          origEnter?.(event);
        },
        onFocus: (event: FocusEvent<HTMLElement>) => {
          warm();
          origFocus?.(event);
        },
        onClick: (event: MouseEvent<HTMLElement>) => {
          origClick?.(event);
          if (activatingRef.current) return;
          activatingRef.current = true;
          setReplayOpen(true);
          void loadDialog().then(
            (component) => {
              activatingRef.current = false;
              if (mountedRef.current) setDialogComponent(() => component);
            },
            (error: unknown) => {
              activatingRef.current = false;
              if (mountedRef.current) setReplayOpen(false);
              handleActivationFailure(error);
            },
          );
        },
      });
    }

    const effectiveTrigger = replayOpen && isValidElement<TriggerElementProps>(trigger)
      ? <ReplayTrigger trigger={trigger} onReplayed={handleReplayed} />
      : trigger;

    return <DialogComponent surface={surface} trigger={effectiveTrigger} />;
  };
}
