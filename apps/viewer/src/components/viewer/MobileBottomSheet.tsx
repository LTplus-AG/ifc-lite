/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mobile's single-panel bottom sheet, plus the visual-viewport inset hook it
 * needs to clear the iOS Safari URL bar overlay. Split out of `ViewerLayout`
 * (#5515) purely to stay under that file's module-size budget — mobile-only,
 * no dependency on the desktop side-by-side layout preset that grew it.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useTranslation } from '@/i18n';
import { capturePointer } from '@/lib/pointer-capture';
import { useViewerStore } from '@/store';
import { mobileCommandPlacement } from '@/lib/layout/form-factor';

/**
 * Tracks the gap between the layout viewport (innerHeight) and the visual
 * viewport: how tall the iOS Safari URL bar overlay (or virtual keyboard) is.
 * Pinch zoom is not an overlay: zoomed in, the gap is just the page below the
 * zoomed view, and the mobile shell (which pads by this) must not shrink.
 */
export function useVisualViewportBottomInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const gap = vv.scale > 1.01 ? 0 : window.innerHeight - vv.height - vv.offsetTop;
      setInset(Math.max(0, Math.round(gap)));
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, []);
  return inset;
}

/**
 * Mobile bottom sheet with three snap states (dismissed / default / expanded).
 * Drag the handle: down to shrink/dismiss, up to enlarge. Velocity-based flicks
 * cross thresholds instantly; otherwise the sheet snaps to the closest state.
 *
 * It sits at the bottom of the mobile viewport area, which already stops above
 * the iOS Safari URL bar overlay (`ViewerLayout`). Its content keeps clear of
 * the system insets (#9718) on the edges it shares with the screen: the sides,
 * except the one the landscape command rail covers, and the bottom, unless the
 * command bar sits under it and owns the home indicator's inset.
 */
export function MobileBottomSheet({
  title,
  onClose,
  children,
  pane,
}: {
  title: ReactNode;
  onClose?: () => void;
  children: ReactNode;
  /** Restyle the same mounted frame and scroll container when docked. */
  pane?: 'side-pane' | 'segment';
}) {
  const { t } = useTranslation();
  const placement = useViewerStore((s) => mobileCommandPlacement(s.formFactor));
  // A cover screen is short: the sheet opens at half its height, so the model stays in view.
  const defaultFraction = useViewerStore((s) => (s.formFactor.mode === 'cover' ? 0.5 : 0.6));
  const sheetRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startY: number; startT: number; startHeight: number; active: boolean }>({
    startY: 0,
    startT: 0,
    startHeight: 0,
    active: false,
  });

  const SPRING = 'height 220ms cubic-bezier(0.2, 0, 0, 1)';

  // The snap the sheet rests at. A resize (keyboard, URL bar, a fold, a
  // form-factor change) re-applies THIS snap at the new size rather than
  // resetting to the default, so an expanded sheet stays expanded while typing.
  const snapRef = useRef<'default' | 'expanded'>('default');
  const didDragRef = useRef(false);

  // Snap heights are shares of the area the sheet lives in (the mobile
  // viewport, which already stops above the command bar and the iOS URL bar
  // overlay), not of the window: on a 360x400 cover screen the window
  // includes the bar, so a window share left the model under half the view
  // and let the expanded sheet push its handle out of the area (#9718).
  const getSnapPoints = useCallback(() => {
    // Only a sheet with no area yet (not mounted) falls back to the window. A
    // zero-height area mid-transition is a real size: the observer below
    // re-applies the snap once the area has its new height.
    const area = sheetRef.current?.parentElement;
    const h = area ? area.clientHeight : (window.visualViewport?.height ?? window.innerHeight);
    return {
      collapsed: 0,
      defaultH: Math.round(h * defaultFraction),
      expanded: Math.round(h * 0.92),
    };
  }, [defaultFraction]);

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const sheet = sheetRef.current;
    if (!sheet) return;
    didDragRef.current = false;
    dragRef.current = { startY: e.clientY, startT: performance.now(), startHeight: sheet.getBoundingClientRect().height, active: true };
    sheet.style.transition = 'none';
    capturePointer(e.currentTarget, e.pointerId);
  }, []);

  const onPointerMove = useCallback((e: ReactPointerEvent<HTMLButtonElement>) => {
    const sheet = sheetRef.current;
    if (!dragRef.current.active || !sheet) return;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.abs(dy) > 4) didDragRef.current = true;
    const { expanded } = getSnapPoints();
    const newHeight = Math.max(0, Math.min(expanded, dragRef.current.startHeight - dy));
    sheet.style.height = `${newHeight}px`;
  }, [getSnapPoints]);

  const onPointerUp = useCallback((e: ReactPointerEvent<HTMLButtonElement>) => {
    const sheet = sheetRef.current;
    if (!dragRef.current.active || !sheet) return;
    dragRef.current.active = false;
    const dy = e.clientY - dragRef.current.startY;
    const dt = Math.max(1, performance.now() - dragRef.current.startT);
    // Positive velocity = upward drag (intent: enlarge).
    const upwardVelocity = -dy / dt; // px/ms
    const { collapsed, defaultH, expanded } = getSnapPoints();
    const currentHeight = sheet.getBoundingClientRect().height;

    sheet.style.transition = SPRING;

    const snapTo = (h: number) => {
      sheet.style.height = `${h}px`;
    };

    // Velocity-driven decisions take precedence over position.
    if (upwardVelocity > 0.5) {
      snapRef.current = 'expanded';
      snapTo(expanded);
      return;
    }
    if (upwardVelocity < -0.5) {
      // Downward flick: from expanded → default, from default → dismiss.
      if (dragRef.current.startHeight >= expanded - 8) {
        snapRef.current = 'default';
        snapTo(defaultH);
      } else {
        snapTo(collapsed);
        window.setTimeout(() => onClose?.(), 200);
      }
      return;
    }

    // Position-based snap: closest of the three targets.
    const targets: Array<{ state: 'collapsed' | 'default' | 'expanded'; h: number }> = [
      { state: 'collapsed', h: collapsed },
      { state: 'default', h: defaultH },
      { state: 'expanded', h: expanded },
    ];
    let closest = targets[1];
    for (const t of targets) {
      if (Math.abs(currentHeight - t.h) < Math.abs(currentHeight - closest.h)) closest = t;
    }
    snapTo(closest.h);
    if (closest.state === 'collapsed') window.setTimeout(() => onClose?.(), 200);
    else snapRef.current = closest.state;
  }, [getSnapPoints, onClose]);

  const onHandleClick = useCallback(() => {
    if (didDragRef.current) {
      didDragRef.current = false;
      return;
    }
    const sheet = sheetRef.current;
    if (!sheet) return;
    const { defaultH, expanded } = getSnapPoints();
    const nextSnap = snapRef.current === 'expanded' ? 'default' : 'expanded';
    snapRef.current = nextSnap;
    sheet.style.transition = SPRING;
    sheet.style.height = `${nextSnap === 'expanded' ? expanded : defaultH}px`;
  }, [getSnapPoints]);

  // Opens at the default snap; afterwards every resize of the area re-applies
  // the snap it rests at, at the area's new size, so it never outgrows it.
  useEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    if (pane) {
      sheet.style.height = '';
      dragRef.current.active = false;
      return;
    }
    const apply = () => {
      if (dragRef.current.active) return;
      const { defaultH, expanded } = getSnapPoints();
      sheet.style.height = `${snapRef.current === 'expanded' ? expanded : defaultH}px`;
    };
    apply();
    const area = sheet.parentElement;
    if (!area || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(apply);
    observer.observe(area);
    return () => observer.disconnect();
  }, [getSnapPoints, pane]);

  return (
    <div
      ref={sheetRef}
      data-mobile-sheet={pane ? undefined : ''}
      data-mobile-pane={pane}
      role={pane ? 'region' : undefined}
      aria-label={pane && typeof title === 'string' ? title : undefined}
      className={pane ? 'flex min-h-0 flex-1 flex-col bg-background' : 'pointer-events-auto absolute inset-x-0 bottom-0 flex flex-col bg-background border-t rounded-t-2xl shadow-2xl z-40 animate-in slide-in-from-bottom duration-300'}
      style={pane ? undefined : {
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: placement === 'side-rail' ? undefined : 'env(safe-area-inset-right)',
        paddingBottom: placement === 'side-rail' ? 'env(safe-area-inset-bottom)' : undefined,
      }}
    >
      {/* Drag affordance — generously sized for touch */}
      <button
        type="button"
        className={pane ? 'hidden' : 'grid w-full place-items-center pt-3 pb-2 cursor-grab active:cursor-grabbing touch-none select-none bg-transparent border-0'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClick={onHandleClick}
        aria-label={t('shellChrome.layout.dragToResizeAriaLabel')}
      >
        <span className="w-10 h-1.5 rounded-full bg-muted-foreground/40" aria-hidden="true" />
      </button>
      <MobilePanelHeader title={title} onClose={onClose} className={pane ? 'pt-2 border-b' : undefined} />
      <div data-mobile-panel-scroll className="flex-1 min-h-0 overflow-auto overscroll-contain border-t">
        {children}
      </div>
    </div>
  );
}

/**
 * A mobile panel's title row and close button, shared by the bottom sheet and
 * the docked pane (`MobilePanelHost`). Without `onClose` (the Panels list shown
 * inline in a fold's control segment) there is nothing to close.
 */
export function MobilePanelHeader({ title, onClose, className }: { title: ReactNode; onClose?: () => void; className?: string }) {
  const { t } = useTranslation();
  return (
    <div className={`flex items-center justify-between px-4 pb-2 shrink-0 ${className ?? ''}`}>
      <span className="font-semibold text-sm">{title}</span>
      {onClose && (
        <button
          className="p-2 -mr-2 hover:bg-muted rounded-full active:bg-muted/80 touch-manipulation"
          onClick={onClose}
          aria-label={t('common.close')}
          data-panel-close=""
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  );
}
