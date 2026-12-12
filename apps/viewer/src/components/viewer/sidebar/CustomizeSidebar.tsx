/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sidebar customizer popover (#1208, #1263).
 *
 * Lets the user reorder the activity bar (drag a row, or the up/down buttons)
 * and choose which panels appear in it, plus reset to defaults. A self-contained
 * NON-MODAL popover (role="group") anchored to the activity-bar footer: closes on
 * an outside click or Escape, moves focus into itself on open and restores it on
 * close. The same store actions back the inline drag in the activity bar, so the
 * two stay consistent.
 *
 * Hiding REMOVES a panel from the Shown list rather than greying it in place
 * (#1263): hidden panels move to a separate "Hidden" section whose only control
 * is Show (restore). So "hide" cleans the rail down to the tools you use, and
 * restoring is a distinct action, not an inline disabled state.
 */

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type Ref } from 'react';
import { GripVertical, EyeOff, RotateCcw, Lock, ChevronUp, ChevronDown, Plus, Pin, PinOff } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { getPanelDef, type WorkspacePanelId } from '@/lib/panels/registry';
import { isPanelOffered } from '@/lib/panels/availability';
import { resetLayout } from '@/store/layoutReset';
import { registerKeyboardCommand } from '@/lib/commands/dispatcher';
import { LayoutPresetSection } from './LayoutPresetSection';

export function CustomizeSidebar({ onClose, pendingFocusPinIdRef: sharedFocusPinIdRef }: { onClose: () => void; pendingFocusPinIdRef?: { current: WorkspacePanelId | null } }) {
  const { t } = useTranslation();
  // The store keeps every panel's place; Customize lists the ones the host left on
  // (`lib/features`). Moves index into the full order, so they land past the right panel.
  const fullOrder = useViewerStore((s) => s.sidebarOrder);
  const order = fullOrder.filter(isPanelOffered);
  const hiddenIds = useViewerStore((s) => s.sidebarHiddenIds);
  const pinnedIds = useViewerStore((s) => s.sidebarPinnedIds);
  const reorder = useViewerStore((s) => s.reorderSidebarPanel);
  const reorderPinned = useViewerStore((s) => s.reorderPinnedPanel);
  const setShown = useViewerStore((s) => s.setPanelShownInSidebar);
  const setPinned = useViewerStore((s) => s.setPanelPinnedInSidebar);

  const hidden = new Set(hiddenIds);
  const ref = useRef<HTMLFieldSetElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const localFocusPinIdRef = useRef<WorkspacePanelId | null>(null);
  const pendingFocusPinIdRef = sharedFocusPinIdRef ?? localFocusPinIdRef;
  const togglePin = (panelId: WorkspacePanelId, pinned: boolean, trigger: EventTarget | null) => {
    if (trigger instanceof HTMLElement && document.activeElement === trigger) pendingFocusPinIdRef.current = panelId;
    setPinned(panelId, pinned);
  };
  const focusMovedToggle = (panelId: WorkspacePanelId) => (el: HTMLButtonElement | null) => {
    if (el && pendingFocusPinIdRef.current === panelId) { pendingFocusPinIdRef.current = null; el.focus(); }
  };
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  // Shown panels keep their rail order; hidden ones live in their own section.
  const shownIds = order.filter((id) => !hidden.has(id) || id === 'properties');
  const hiddenList = order.filter((id) => hidden.has(id) && id !== 'properties');
  const isPinnedMode = pinnedIds !== null;
  const pinnedList = isPinnedMode
    ? pinnedIds.filter((id) => isPanelOffered(id) && (!hidden.has(id) || id === 'properties'))
    : [];
  const pinnedSet = new Set(pinnedList);
  const directoryList = isPinnedMode ? shownIds.filter((id) => !pinnedSet.has(id)) : [];

  // Move focus into the popover on open and restore it to the trigger on close.
  useEffect(() => {
    restoreFocusRef.current = (document.activeElement as HTMLElement) ?? null;
    if (ref.current && !ref.current.contains(document.activeElement)) ref.current.focus();
    return () => {
      try { restoreFocusRef.current?.focus?.(); } catch (err) { console.debug('[sidebar] focus restore skipped:', err); }
    };
  }, []);

  // Close on outside click / Escape. The customize toggle button is excluded,
  // otherwise its own click would close the popover here (mousedown) and then
  // immediately reopen it (the button's click handler), so it could never close.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      // Exclude the whole activity bar: its icons (drag-reorder / hide-toggle)
      // and the customize toggle are part of the same customize surface, so
      // interacting with them must not dismiss the popover.
      if (
        ref.current &&
        !ref.current.contains(target) &&
        !target.closest('[data-activity-bar]')
      ) {
        onClose();
      }
    };
    const removeEscape = registerKeyboardCommand('ui.closeOverlay', () => { onClose(); }, {
      layer: 'popover', allowInTextEntry: true, ignoreModifiers: true,
    });
    // Defer the mousedown listener a tick so the click that opened us doesn't close us.
    const t = window.setTimeout(() => document.addEventListener('mousedown', onDown), 0);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('mousedown', onDown);
      removeEscape();
    };
  }, [onClose]);

  return (
    <fieldset
      ref={ref}
      tabIndex={-1}
      aria-label={t('shellChrome.customizeSidebar.ariaLabel')}
      className="absolute bottom-2 right-14 z-40 min-w-0 w-64 max-h-[calc(100dvh-12rem)] flex flex-col rounded-lg border border-border bg-popover text-popover-foreground shadow-2xl overflow-hidden outline-none"
    >
      <div className="flex items-center justify-between px-3 h-9 shrink-0 border-b border-border bg-muted/40">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t('shellChrome.shared.customizeSidebar')}
        </span>
        <button
          type="button"
          onClick={() => resetLayout()}
          title={t('shellChrome.customizeSidebar.resetTitle')}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
        >
          <RotateCcw className="h-3 w-3" /> {t('common.reset')}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        <LayoutPresetSection />

        {isPinnedMode ? (
          <>
            <div className="px-3 pt-2 pb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t('shellChrome.customizeSidebar.pinnedSectionHeader')}
            </div>
            {pinnedList.map((id, index) => (
              <CustomizeReorderRow
                key={id}
                id={id}
                index={index}
                total={pinnedList.length}
                prevId={pinnedList[index - 1]}
                nextId={pinnedList[index + 1]}
                mode="pinned"
                dragging={dragId === id}
                dropTarget={overId === id && dragId !== null && dragId !== id}
                onDragStart={(e) => {
                  e.dataTransfer?.setData('text/plain', id);
                  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                  setDragId(id);
                }}
                onDragEnd={() => { setDragId(null); setOverId(null); }}
                onDragOver={(e) => {
                  if (!dragId) return;
                  e.preventDefault();
                  if (overId !== id) setOverId(id);
                }}
                onDrop={() => {
                  if (dragId && dragId !== id) reorderPinned(dragId as WorkspacePanelId, pinnedIds.indexOf(id));
                  setDragId(null);
                  setOverId(null);
                }}
                onMove={(targetId) => reorderPinned(id, pinnedIds.indexOf(targetId))}
                removeButtonRef={focusMovedToggle(id)}
                onRemove={(e) => togglePin(id, false, e.currentTarget)}
              />
            ))}

            {directoryList.length > 0 && (
              <>
                <div className="mt-1 px-3 pt-2 pb-1 border-t border-border/60 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {t('shellChrome.customizeSidebar.directorySectionHeader')}
                </div>
                {directoryList.map((id) => {
                  const def = getPanelDef(id);
                  if (!def) return null;
                  const title = t(def.titleKey);
                  const Icon = def.Icon;
                  return (
                    <div key={id} className="flex items-center gap-1.5 px-2 py-1.5 mx-1 rounded-md">
                      <span className="w-3.5 shrink-0" aria-hidden />
                      <Icon className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden />
                      <span className="text-xs flex-1 truncate">{title}</span>
                      <button
                        type="button"
                        ref={focusMovedToggle(id)}
                        onClick={(e) => togglePin(id, true, e.currentTarget)}
                        aria-label={t('shellChrome.customizeSidebar.pinAriaLabel', { title })}
                        title={t('shellChrome.customizeSidebar.pinTitle')}
                        className="h-6 inline-flex items-center gap-1 rounded px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                      >
                        <Pin className="h-3.5 w-3.5" />
                        {t('shellChrome.customizeSidebar.pinLabel')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShown(id, false)}
                        aria-label={t('shellChrome.customizeSidebar.hideAriaLabel', { title })}
                        title={t('shellChrome.customizeSidebar.hideFromSidebarTitle')}
                        className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                      >
                        <EyeOff className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </>
            )}
          </>
        ) : (
          /* Legacy uncurated mode: shown panels in rail order, reorderable, each with a Hide control. */
          shownIds.map((id, index) => (
            <CustomizeReorderRow
              key={id}
              id={id}
              index={index}
              total={shownIds.length}
              prevId={shownIds[index - 1]}
              nextId={shownIds[index + 1]}
              mode="shown"
              dragging={dragId === id}
              dropTarget={overId === id && dragId !== null && dragId !== id}
              onDragStart={(e) => {
                e.dataTransfer?.setData('text/plain', id);
                if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                setDragId(id);
              }}
              onDragEnd={() => { setDragId(null); setOverId(null); }}
              onDragOver={(e) => {
                // Only a row reorder claims the drag; a file is the window's (#5845).
                if (!dragId) return;
                e.preventDefault();
                if (overId !== id) setOverId(id);
              }}
              onDrop={() => {
                if (dragId && dragId !== id) reorder(dragId as WorkspacePanelId, fullOrder.indexOf(id));
                setDragId(null);
                setOverId(null);
              }}
              onMove={(targetId) => reorder(id, fullOrder.indexOf(targetId))}
              onUnpin={(e) => togglePin(id, false, e.currentTarget)}
              onRemove={() => setShown(id, false)}
            />
          ))
        )}

        {/* Hidden: removed from the rail and directory; the only control is Show (restore). */}
        {hiddenList.length > 0 && (
          <>
            <div className="mt-1 px-3 pt-2 pb-1 border-t border-border/60 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t('shellChrome.customizeSidebar.hiddenSectionHeader')}
            </div>
            {hiddenList.map((id) => {
              const def = getPanelDef(id);
              if (!def) return null;
              const title = t(def.titleKey);
              const Icon = def.Icon;
              return (
                <div key={id} className="flex items-center gap-1.5 px-2 py-1.5 mx-1 rounded-md text-muted-foreground">
                  <span className="w-3.5 shrink-0" aria-hidden />
                  <Icon className="h-4 w-4 shrink-0 opacity-60" aria-hidden />
                  <span className="text-xs flex-1 truncate opacity-70">{title}</span>
                  <button
                    type="button"
                    onClick={() => setShown(id, true)}
                    aria-label={t('shellChrome.customizeSidebar.showAriaLabel', { title })}
                    title={t('shellChrome.customizeSidebar.showInSidebarTitle')}
                    className="h-6 inline-flex items-center gap-1 rounded px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {t('shellChrome.customizeSidebar.showLabel')}
                  </button>
                </div>
              );
            })}
          </>
        )}
      </div>

      <div className="px-3 py-1.5 shrink-0 border-t border-border text-xs text-muted-foreground select-none">
        {t(isPinnedMode ? 'shellChrome.customizeSidebar.pinnedFooterHint' : 'shellChrome.customizeSidebar.footerHint')}
      </div>
    </fieldset>
  );
}

function CustomizeReorderRow({
  id, index, total, prevId, nextId, mode, dragging, dropTarget,
  onDragStart, onDragEnd, onDragOver, onDrop, onMove, removeButtonRef, onUnpin, onRemove,
}: {
  id: WorkspacePanelId;
  index: number;
  total: number;
  prevId?: WorkspacePanelId;
  nextId?: WorkspacePanelId;
  mode: 'pinned' | 'shown';
  dragging: boolean;
  dropTarget: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: () => void;
  onMove: (targetId: WorkspacePanelId) => void;
  removeButtonRef?: Ref<HTMLButtonElement>;
  onUnpin?: (e: ReactMouseEvent<HTMLButtonElement>) => void;
  onRemove: (e: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  const { t } = useTranslation();
  const def = getPanelDef(id);
  if (!def) return null;
  const title = t(def.titleKey);
  const Icon = def.Icon;
  const locked = id === 'properties';
  const unpin = mode === 'pinned';
  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={cn(
        'group flex items-center gap-1.5 px-2 py-1.5 mx-1 rounded-md cursor-grab active:cursor-grabbing',
        dragging && 'opacity-40',
        dropTarget && 'ring-1 ring-primary/60',
      )}
    >
      <GripVertical className="h-3.5 w-3.5 text-muted-foreground/60 shrink-0" aria-hidden />
      <Icon className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden />
      <span className="text-xs flex-1 truncate">{title}</span>
      <button
        type="button"
        disabled={index === 0}
        onClick={() => prevId && onMove(prevId)}
        aria-label={t('shellChrome.customizeSidebar.moveUp', { title })}
        className="h-6 w-5 inline-flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-25 disabled:pointer-events-none transition-colors"
      >
        <ChevronUp className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        disabled={index === total - 1}
        onClick={() => nextId && onMove(nextId)}
        aria-label={t('shellChrome.customizeSidebar.moveDown', { title })}
        className="h-6 w-5 inline-flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-25 disabled:pointer-events-none transition-colors"
      >
        <ChevronDown className="h-3.5 w-3.5" />
      </button>
      {!locked && !unpin && onUnpin && (
        <button type="button" onClick={onUnpin} aria-label={t('shellChrome.customizeSidebar.unpinAriaLabel', { title })}
          title={t('shellChrome.customizeSidebar.unpinTitle')}
          className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground transition-colors">
          <PinOff className="h-3.5 w-3.5" />
        </button>
      )}
      <button
        type="button"
        ref={removeButtonRef}
        disabled={locked}
        onClick={onRemove}
        aria-label={
          locked
            ? t(unpin ? 'shellChrome.customizeSidebar.alwaysPinnedAriaLabel' : 'shellChrome.customizeSidebar.alwaysShownAriaLabel', { title })
            : t(unpin ? 'shellChrome.customizeSidebar.unpinAriaLabel' : 'shellChrome.customizeSidebar.hideAriaLabel', { title })
        }
        title={t(
          locked
            ? (unpin ? 'shellChrome.customizeSidebar.alwaysPinnedTitle' : 'shellChrome.customizeSidebar.alwaysShownTitle')
            : (unpin ? 'shellChrome.customizeSidebar.unpinTitle' : 'shellChrome.customizeSidebar.hideFromSidebarTitle'),
        )}
        className={cn(
          'h-6 w-6 inline-flex items-center justify-center rounded transition-colors',
          locked ? 'opacity-30' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
        )}
      >
        {locked ? <Lock className="h-3.5 w-3.5" /> : unpin ? <PinOff className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}
