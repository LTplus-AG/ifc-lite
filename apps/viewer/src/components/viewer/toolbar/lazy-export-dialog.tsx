/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keeps toolbar export dialogs and their format-specific exporters out of the
 * startup bundle until the user hovers or activates that export button.
 *
 * Before activation, renders the caller's exact `trigger` element (zero layout
 * shift, zero chunk fetch on boot). Hover/focus warms the chunk; clicking
 * mounts the lazy dialog and replays the trigger click once so the dialog
 * opens on the first click. Hidden `AutoOpenTrigger`s (from the command
 * palette / mobile export runner) already self-click on mount and pass
 * straight through.
 */

import {
  Suspense,
  cloneElement,
  forwardRef,
  isValidElement,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import type { ExportSurface } from '@/lib/analytics-export-events';
import type { ExportDialogComponent } from './export-commands';

interface TriggerElementProps {
  onClick?: (event: MouseEvent) => void;
  onPointerEnter?: (event: MouseEvent) => void;
  hidden?: boolean;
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
    const [activated, setActivated] = useState(!trigger);
    const [replayOpen, setReplayOpen] = useState(false);

    if (!activated && isValidElement<TriggerElementProps>(trigger)) {
      const origClick = trigger.props.onClick;
      const origEnter = trigger.props.onPointerEnter;
      return cloneElement(trigger, {
        onPointerEnter: (event: MouseEvent) => {
          warm();
          origEnter?.(event);
        },
        onClick: (event: MouseEvent) => {
          origClick?.(event);
          if (!trigger.props.hidden) setReplayOpen(true);
          setActivated(true);
        },
      });
    }

    const effectiveTrigger = replayOpen && isValidElement<TriggerElementProps>(trigger)
      ? <ReplayTrigger trigger={trigger} onReplayed={() => setReplayOpen(false)} />
      : trigger;

    return (
      <Suspense fallback={trigger ?? null}>
        <LazyDialog surface={surface} trigger={effectiveTrigger} />
      </Suspense>
    );
  };
}
