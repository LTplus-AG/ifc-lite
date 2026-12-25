/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight toast notification system.
 * Usage:
 *   import { toast } from '@/components/ui/toast';
 *   toast.success('Exported 42 entities');
 *   toast.error('Export failed');
 */

import { useSyncExternalStore } from 'react';
import { Check, AlertCircle, Info, X } from 'lucide-react';
import { Button } from './button';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { dismiss, getToasts, subscribeToasts, type Toast } from './toast-store';
export { toast } from './toast-store';

// ─── React Component ──────────────────────────────────────────────────────

export function useToastItems(): Toast[] {
  return useSyncExternalStore(subscribeToasts, getToasts, getToasts);
}

const iconMap = {
  success: Check,
  error: AlertCircle,
  info: Info,
};

/** Status by fill and words, never hue (IFClite): an error is the solid ink
 *  strip, success an ink outline with its tick, info the plain card. */
const colorMap = {
  success: 'border-foreground bg-card text-foreground',
  error: 'border-foreground bg-foreground text-background',
  info: 'border-line-strong bg-card text-foreground',
};

export interface ToasterProps {
  /**
   * `fixed` (default) pins the stack to the browser viewport — the app
   * shell's own mount (`App.tsx`, and the `/mcp` routes, which have no
   * viewport panel to anchor to). `absolute` anchors it to the nearest
   * positioned ancestor instead: the main viewer mounts one inside
   * `ViewportContainer`'s own `relative` root (#5504, charter #5478 item
   * 22) so toasts sit at the viewport's bottom-right, above the status bar,
   * rather than the whole window's.
   */
  variant?: 'fixed' | 'absolute';
}

/** Shared rows for the app anchor and modal-owned notice shelf (#9875). */
export function ToastMessages({ items, insideDialog = false }: { items: Toast[]; insideDialog?: boolean }) {
  const { t } = useTranslation();
  const renderItem = (item: Toast) => {
    const Icon = iconMap[item.type];
    const actions = Array.isArray(item.action) ? item.action : item.action ? [item.action] : [];
    return (
      <div
        key={item.id}
        data-toast-seq={item.seq}
        // The error row is an ink fill: its buttons take the paper focus ring (index.css).
        data-ink-surface={item.type === 'error' ? '' : undefined}
        className={cn(
          'pointer-events-auto flex items-center gap-2 border px-3 py-2',
          'animate-in slide-in-from-bottom-2 fade-in-0 duration-200',
          colorMap[item.type],
        )}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        {/* Names from a file can be long: the text scrolls, so three notices and their buttons stay in view. */}
        <span className="font-mono text-xs flex-1 min-w-0 max-h-40 overflow-y-auto break-words">{item.message}</span>
        {item.count > 1 && (
          <span className="shrink-0 text-2xs font-semibold tabular-nums opacity-70" aria-hidden="true">
            ×{item.count}
          </span>
        )}
        {actions.map((action) => (
          <Button key={action.label} size="sm" variant="link"
            onClick={() => {
              action.onClick();
              if (action.dismiss !== false) dismiss(item.id);
            }}
            className="shrink-0 min-h-6 rounded-sm px-1 text-xs font-semibold text-inherit underline underline-offset-2 hover:bg-current/15"
          >
            {action.label}
          </Button>
        ))}
        <button
          onClick={() => dismiss(item.id)}
          aria-label={t('viewerShell.toast.dismiss')}
          className="shrink-0 min-h-6 min-w-6 p-0.5 rounded-sm hover:bg-current/15"
        >
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>
    );
  };

  return <>
      <div role={insideDialog ? undefined : 'alert'} aria-live={insideDialog ? 'assertive' : undefined} aria-atomic="false" className="flex flex-col-reverse gap-2 pb-2 empty:pb-0">
        {items.filter((item) => item.type === 'error').map(renderItem)}
      </div>
      {/* A toast row contains block elements, which cannot be children of output. */}
      <div role={insideDialog ? undefined : 'status'} aria-live="polite" className="flex flex-col-reverse gap-2">
        {items.filter((item) => item.type !== 'error').map(renderItem)}
      </div>
  </>;
}

/**
 * Mount once per anchor (app root by default, or a `relative` viewport
 * container — see {@link ToasterProps.variant}). Both live regions stay
 * mounted while empty so the first toast is announced; errors go to the
 * assertive `alert` region. Each region shows its newest toast on top.
 * Mount only ONE live instance at a time: every `Toaster` reads the same
 * module-level store, so two mounted together would render every toast twice.
 */
export function Toaster({ variant = 'fixed' }: ToasterProps = {}) {
  const items = useToastItems().filter((item) => !item.dialogId);
  return (
    <div data-toast-anchor className={cn(
      'right-4 z-(--z-toast) flex flex-col pointer-events-none max-w-sm',
      // In the viewport, above the data credits: no message may cover them.
      variant === 'absolute' ? 'absolute bottom-(--viewport-message-bottom)' : 'fixed bottom-4',
    )}>
      <ToastMessages items={items} />
    </div>
  );
}
