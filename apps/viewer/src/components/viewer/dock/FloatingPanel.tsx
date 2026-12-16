/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A floating / edge-snapped workspace-panel window (issue #1201).
 *
 * Chrome around an arbitrary panel: a drag-by-header title bar, float controls
 * and a resize affordance. The float controls are two distinct ideas, and the
 * labels keep them apart (#1264):
 *   - SNAP left / right / bottom / free: positions the *floating overlay*; it
 *     still sits ON TOP of the model (the 3D view stays full size behind it).
 *   - DOCK: re-docks the panel into the sidebar, which RESERVES space so the
 *     panel and the model sit side by side (and can be split, #1266).
 *
 * Geometry lives in the dock slice so it persists and survives re-render; this
 * component only translates pointer gestures into `setFloatingPanelRect` /
 * `snapFloatingPanel` calls.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  PanelLeft,
  PanelRight,
  PanelBottom,
  Square,
  Pin,
  Maximize2,
  Minimize2,
  X,
  GripVertical,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import type { FloatingPanelState, SnapZone } from '@/store';
import { computeFloatingPanelStyle, type FloatingArea, type SnapBounds } from './floating-panel-geometry';

export type { SnapBounds };

const MIN_W = 260;
const MIN_H = 180;
// Keep the opposite edge / header reachable when resizing against the viewport.
const RESIZE_EDGE_MARGIN = 40;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

interface FloatingPanelProps {
  panel: FloatingPanelState;
  title: string;
  zIndex: number;
  /** The viewport region edge snaps confine to; null until measured. */
  bounds: SnapBounds | null;
  /** The window size free-floating panels are clamped into; null until measured. */
  area: FloatingArea | null;
  children: ReactNode;
  onRect: (rect: Partial<Pick<FloatingPanelState, 'x' | 'y' | 'w' | 'h'>>) => void;
  onSnap: (snap: SnapZone) => void;
  onFocus: () => void;
  /** Re-dock into the right slot (stop floating, show docked). */
  onDock: () => void;
  onClose: () => void;
}

export function FloatingPanel({
  panel,
  title,
  zIndex,
  bounds,
  area,
  children,
  onRect,
  onSnap,
  onFocus,
  onDock,
  onClose,
}: FloatingPanelProps) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  // Tear down any in-flight drag / resize listeners if the panel unmounts mid-
  // gesture (closed / docked while dragging) so stale window listeners don't
  // keep firing onRect for a panel that no longer exists (#1208).
  const gestureCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => gestureCleanupRef.current?.(), []);

  // Maximize fills the free-floating area (the window below the toolbar) and
  // follows it while the window is resized; restore puts back the rect AND the
  // snap mode the panel had. A snap button, drag or resize ends it.
  const [restore, setRestore] = useState<Pick<FloatingPanelState, 'x' | 'y' | 'w' | 'h' | 'snap'> | null>(null);
  const maximized = restore !== null;
  const areaTop = area?.top ?? 0;
  const areaWidth = area?.width ?? null;
  const areaHeight = area?.height ?? null;
  const toggleMaximize = () => {
    if (restore) {
      onRect({ x: restore.x, y: restore.y, w: restore.w, h: restore.h });
      if (restore.snap !== 'free') onSnap(restore.snap);
      setRestore(null);
      return;
    }
    setRestore({ x: panel.x, y: panel.y, w: panel.w, h: panel.h, snap: panel.snap });
    if (panel.snap !== 'free') onSnap('free');
  };
  // While maximized, the rect is derived from the current area, so enlarging the
  // window enlarges the panel. Writes only on a difference, so the store update
  // this causes cannot re-trigger it.
  useEffect(() => {
    if (!maximized) return;
    const target = {
      x: 0,
      y: areaTop,
      w: areaWidth ?? window.innerWidth,
      h: (areaHeight ?? window.innerHeight) - areaTop,
    };
    if (panel.x !== target.x || panel.y !== target.y || panel.w !== target.w || panel.h !== target.h) onRect(target);
  }, [maximized, areaTop, areaWidth, areaHeight, panel.x, panel.y, panel.w, panel.h, onRect]);

  // Drag by the header: snapped windows convert to free-float at their current
  // on-screen rect first, so they don't jump.
  const onDragStart = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, input, select, textarea, a, [data-no-drag]')) return;
    const el = ref.current;
    if (!el) return;
    e.preventDefault();
    onFocus();

    const rect = el.getBoundingClientRect();
    const parent = (el.offsetParent as HTMLElement | null)?.getBoundingClientRect();
    // Dragging a maximized panel ends maximize at its normal size, with the grab
    // point kept at the same fraction of the title bar, so it moves at once.
    const w = restore ? restore.w : rect.width;
    const h = restore ? restore.h : rect.height;
    const grabFraction = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0;
    const startX = restore ? e.clientX - (parent?.left ?? 0) - grabFraction * w : rect.left - (parent?.left ?? 0);
    const startY = rect.top - (parent?.top ?? 0);
    setRestore(null);
    const maxX = Math.max(0, (el.offsetParent as HTMLElement | null ? (el.offsetParent as HTMLElement).clientWidth : window.innerWidth) - w);
    // Never above the toolbar bottom: a header dropped under the z-50 toolbar
    // could not be grabbed again (#5957).
    const minY = area?.top ?? 0;
    const maxY = Math.max(minY, (el.offsetParent as HTMLElement | null ? (el.offsetParent as HTMLElement).clientHeight : window.innerHeight) - h);
    const px = e.clientX;
    const py = e.clientY;
    if (panel.snap !== 'free') onSnap('free');
    onRect({ x: startX, y: startY, w, h });

    const move = (ev: MouseEvent) => {
      const x = Math.max(0, Math.min(maxX, startX + ev.clientX - px));
      const y = Math.max(minY, Math.min(maxY, startY + ev.clientY - py));
      onRect({ x, y });
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      gestureCleanupRef.current = null;
    };
    gestureCleanupRef.current = up;
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  // Resize: free → bottom-right corner; left/right snap → inner edge (width);
  // bottom snap → top edge (height).
  const onResizeStart = (e: React.MouseEvent) => {
    const el = ref.current;
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    onFocus();
    setRestore(null);
    const rect = el.getBoundingClientRect();
    const startW = rect.width;
    const startH = rect.height;
    const px = e.clientX;
    const py = e.clientY;
    const snap = panel.snap;
    // Clamp growth so a snapped panel can't be dragged past its dock region
    // (header / inner edge becoming unreachable). Free panels clamp to the
    // window; edge-snapped panels clamp to the viewport region (#1208 / #1245).
    const maxW = snap === 'free'
      ? Math.max(MIN_W, window.innerWidth - RESIZE_EDGE_MARGIN)
      : Math.max(MIN_W, bounds?.width ?? window.innerWidth);
    const maxH = snap === 'free'
      ? Math.max(MIN_H, window.innerHeight - RESIZE_EDGE_MARGIN)
      : Math.max(MIN_H, bounds?.height ?? window.innerHeight);

    const move = (ev: MouseEvent) => {
      const dx = ev.clientX - px;
      const dy = ev.clientY - py;
      if (snap === 'bottom') {
        onRect({ h: clamp(startH - dy, MIN_H, maxH) });
      } else if (snap === 'right') {
        onRect({ w: clamp(startW - dx, MIN_W, maxW) });
      } else if (snap === 'left') {
        onRect({ w: clamp(startW + dx, MIN_W, maxW) });
      } else {
        onRect({ w: clamp(startW + dx, MIN_W, maxW), h: clamp(startH + dy, MIN_H, maxH) });
      }
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      gestureCleanupRef.current = null;
    };
    gestureCleanupRef.current = up;
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const snapBtn = (zone: SnapZone, Icon: typeof PanelLeft, label: string) => (
    <button
      type="button"
      data-no-drag
      title={label}
      onClick={() => { setRestore(null); onSnap(zone); }}
      className={cn(
        'h-6 w-6 inline-flex items-center justify-center rounded hover:bg-muted transition-colors',
        panel.snap === zone && 'bg-muted text-primary',
      )}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  );

  return (
    // Pointer-down raises floating panel z-order; keyboard focus handles activation independently, and inner panels own their <section> landmark.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      ref={ref}
      style={{ ...computeFloatingPanelStyle(panel, bounds, area), zIndex }}
      onMouseDown={onFocus}
      className="absolute pointer-events-auto flex flex-col border border-foreground bg-background overflow-hidden"
    >
      {/* Title bar — drag handle + dock controls */}
      {/* Pointer-drag bar contains its own focusable buttons for dock/snap/close actions. */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        onMouseDown={onDragStart}
        className="flex items-center gap-1 px-2 h-8 shrink-0 border-b border-border bg-muted cursor-move select-none"
      >
        <GripVertical className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        <span className="font-mono text-xs truncate min-w-0 flex-1">{title}</span>
        <div className="flex items-center gap-0.5 shrink-0">
          {/* Float positioning (overlay); the model stays full size behind it. */}
          {snapBtn('left', PanelLeft, t('shellChrome.floatingPanel.snapLeft'))}
          {snapBtn('bottom', PanelBottom, t('shellChrome.floatingPanel.snapBottom'))}
          {snapBtn('right', PanelRight, t('shellChrome.floatingPanel.snapRight'))}
          {snapBtn('free', Square, t('shellChrome.floatingPanel.freeFloat'))}
          <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />
          {/* Dock reserves space (panel + model side by side). */}
          <button
            type="button"
            data-no-drag
            data-floating-maximize
            title={t(maximized ? 'shellChrome.floatingPanel.restore' : 'shellChrome.floatingPanel.maximize')}
            aria-label={t(maximized ? 'shellChrome.floatingPanel.restore' : 'shellChrome.floatingPanel.maximize')}
            aria-pressed={maximized}
            onClick={toggleMaximize}
            className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-muted transition-colors"
          >
            {maximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            data-no-drag
            title={t('shellChrome.floatingPanel.dockTitle')}
            aria-label={t('shellChrome.floatingPanel.dockAriaLabel')}
            onClick={onDock}
            className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-muted transition-colors"
          >
            <Pin className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-no-drag
            title={t('common.close')}
            onClick={onClose}
            className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-muted transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Panel content */}
      <div className="flex-1 min-h-0 overflow-hidden">{children}</div>

      {/* Resize affordance */}
      {/* Pointer-only floating panel edge resize handle; panels remain snap-resizable via titlebar buttons. */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        onMouseDown={onResizeStart}
        className={cn(
          'absolute z-10',
          panel.snap === 'bottom'
            ? 'top-0 inset-x-0 h-1.5 cursor-row-resize'
            : panel.snap === 'left'
              ? 'right-0 inset-y-0 w-1.5 cursor-col-resize'
              : panel.snap === 'right'
                ? 'left-0 inset-y-0 w-1.5 cursor-col-resize'
                : 'bottom-0 right-0 h-3 w-3 cursor-nwse-resize',
        )}
      />
    </div>
  );
}
