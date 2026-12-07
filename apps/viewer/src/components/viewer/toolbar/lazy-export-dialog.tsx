/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keeps toolbar export dialogs and their format-specific exporters out of the
 * startup bundle until the user hovers, focuses, or activates that export
 * button.
 *
 * Before activation, renders the caller's exact `trigger` element (zero layout
 * shift, zero chunk fetch on boot). Hover/focus warms the chunk; clicking
 * mounts the lazy dialog and replays the trigger click once so the dialog
 * opens on the first click. Hidden `AutoOpenTrigger`s (from the command
 * palette / mobile export runner) activate immediately without replaying a
 * second click, so their own mount effect opens the dialog once.
 */

import {
  Component,
  Suspense,
  cloneElement,
  forwardRef,
  isValidElement,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ErrorInfo,
  type FocusEvent,
  type HTMLAttributes,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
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

class ExportDialogBoundary extends Component<
  { fallback: ReactNode; onChunkError: () => void; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }
  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.warn('[export] Dialog chunk failed to load:', error, info.componentStack);
    this.props.onChunkError();
  }
  render(): ReactNode {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}

export function createLazyExportDialog(
  load: () => Promise<{ default: ExportDialogComponent }>,
): ExportDialogComponent {
  const LazyDialog = lazyChunk(load);
  let warmed = false;
  const warm = () => {
    if (warmed) return;
    warmed = true;
    void load().catch((error: unknown) => {
      warmed = false;
      console.warn('[export] Dialog preload failed:', error);
    });
  };

  return function LazyExportDialog({ surface, trigger }: { trigger?: ReactNode; surface: ExportSurface }) {
    const isHiddenAutoTrigger = isValidElement<TriggerElementProps>(trigger) && Boolean(trigger.props.hidden);
    const [activated, setActivated] = useState(!trigger || isHiddenAutoTrigger);
    const [replayOpen, setReplayOpen] = useState(false);

    const handleReplayed = useCallback(() => setReplayOpen(false), []);
    const handleChunkError = useCallback(() => {
      warmed = false;
      setReplayOpen(false);
      setActivated(false);
    }, []);

    if (!activated && isValidElement<TriggerElementProps>(trigger)) {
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
          if (!trigger.props.hidden) setReplayOpen(true);
          setActivated(true);
        },
      });
    }

    const effectiveTrigger = replayOpen && isValidElement<TriggerElementProps>(trigger)
      ? <ReplayTrigger trigger={trigger} onReplayed={handleReplayed} />
      : trigger;

    return (
      <ExportDialogBoundary fallback={trigger ?? null} onChunkError={handleChunkError}>
        <Suspense fallback={trigger ?? null}>
          <LazyDialog surface={surface} trigger={effectiveTrigger} />
        </Suspense>
      </ExportDialogBoundary>
    );
  };
}
