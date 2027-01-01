/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The docked sidebar's content pane (#1208, split added in #1266).
 *
 * Renders the active workspace panel, and, when the user splits it, a SECOND
 * panel stacked beneath it with a draggable divider (Blender-style). Both halves
 * reserve real layout space (the pane is a flex sibling of the viewport), so a
 * split is "model | Properties / IDS", never an overlay. Floating (#1201) stays
 * a separate overlay channel.
 *
 * Each panel ships its own header (title + close), so the sidebar adds only a
 * slim grab bar on top: a dot-grid grip you drag to detach, a Split control, and
 * a chevron that collapses the pane to the rail. The two stacked panels read as
 * a matched pair joined by one resize handle (which also carries the
 * remove-split action), so neither half repeats a title.
 *
 * The detach drag is LIVE: on the first move the panel lifts straight out of the
 * dock into a floating window (#1201) positioned exactly where it was, then
 * tracks the cursor for the whole gesture. Release inside the viewport keeps it
 * floating; release past the window edge hands it off to an OS / PiP window.
 *
 * Render precedence preserves the pre-existing right-slot behavior:
 *   right-placed analysis extension, then active panel, then Properties.
 */

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { Grip, ChevronRight, Rows2, X, Check, GripHorizontal, MonitorUp } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { WORKSPACE_PANELS, type WorkspacePanelId } from '@/lib/panels/registry';
import { isPanelAvailable } from '@/lib/panels/availability';
import { renderPanelBody } from '@/lib/panels/renderPanelBody';
import { usePanelControls } from '@/hooks/usePanelControls';
import { usePanelDetachDrag } from '@/hooks/usePanelDetachDrag';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { PanelTourButton } from '@/components/tours/PanelTourButton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DeferredExtensionDockHost } from '@/components/extensions/DeferredExtensionSlots';
import {
  closeActiveAnalysisExtension,
  getAnalysisExtensionById,
  getAnalysisExtensionsSnapshot,
  subscribeAnalysisExtensions,
} from '@/services/analysis-extensions';
import { sidebarPaneContent } from '@/lib/panels/rendered-panels';
import { PanelIcon } from '../PanelIcon';

/** Right-pane panels eligible to share the docked split (#1266). */
const SIDE_PANELS = WORKSPACE_PANELS.filter((p) => p.region === 'side');

/** Dropdown that picks / switches / removes the lower split panel (#1266). */
function SplitMenu({ primaryId }: { primaryId: WorkspacePanelId }) {
  const { t } = useTranslation();
  const secondaryPanel = useViewerStore((s) => s.sidebarSecondaryPanel);
  // The lower panel has the pane to itself while the upper one is detached: no split then.
  const alone = secondaryPanel === primaryId;
  const secondary = alone ? null : secondaryPanel;
  const showWorkspacePanel = useViewerStore((s) => s.showWorkspacePanel);
  const setSecondary = useViewerStore((s) => s.setSidebarSecondaryPanel);
  const closeFloatingPanel = useViewerStore((s) => s.closeFloatingPanel);
  const setPanelPoppedOut = useViewerStore((s) => s.setPanelPoppedOut);

  // Picking a panel that's currently floating / popped pulls it back inline.
  const pick = (id: WorkspacePanelId) => {
    closeFloatingPanel(id);
    setPanelPoppedOut(id, false);
    // A panel below the lone one makes that one the upper half.
    if (alone) showWorkspacePanel(primaryId);
    setSecondary(id);
  };

  const options = SIDE_PANELS.filter((p) => p.id !== primaryId && isPanelAvailable(p.id));

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <PlainButton
              data-chrome-btn
              data-no-drag
              aria-label={t('shellChrome.sidebarPanelHost.splitPanelAriaLabel')}
              aria-pressed={!!secondary}
              className={
                'h-6 w-6 inline-flex items-center justify-center rounded transition-colors '
                + (secondary
                  ? 'text-primary bg-primary/10'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground')
              }
            >
              <Rows2 className="h-3.5 w-3.5" />
            </PlainButton>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{t('shellChrome.sidebarPanelHost.splitTooltip')}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t(secondary ? 'shellChrome.sidebarPanelHost.panelBelowLabel' : 'shellChrome.sidebarPanelHost.splitShowBelowLabel')}
        </DropdownMenuLabel>
        {options.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => pick(p.id)} className="gap-2">
            <PanelIcon id={p.id} className="h-4 w-4 text-muted-foreground" />
            <span className="flex-1">{t(p.titleKey)}</span>
            {secondary === p.id && <Check className="h-3.5 w-3.5 text-primary" />}
          </DropdownMenuItem>
        ))}
        {secondary && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setSecondary(null)} className="gap-2">
              <X className="h-4 w-4 text-muted-foreground" />
              {t('shellChrome.sidebarPanelHost.removeSplit')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Slim grab bar atop the docked panel: drag the grip to lift it into a live
 *  floating window, Split to stack a second panel below, chevron to collapse the
 *  pane to the rail. Title-less and close-less: the panel body owns those. */
function PanelChromeBar({ detachId }: { detachId: WorkspacePanelId }) {
  const { t } = useTranslation();
  const setSidebarMode = useViewerStore((s) => s.setSidebarMode);
  const onPointerDown = usePanelDetachDrag(detachId);
  const { popOutPanel } = usePanelControls();

  return (
    <div
      onPointerDown={onPointerDown}
      className="flex items-center gap-1 h-6 shrink-0 px-1.5 border-b border-border/60 bg-muted/20 select-none touch-none cursor-grab active:cursor-grabbing"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Grip className="h-3.5 w-3.5 text-muted-foreground/60 shrink-0" />
        </TooltipTrigger>
        <TooltipContent side="bottom">{t('shellChrome.sidebarPanelHost.dragToFloatTooltip')}</TooltipContent>
      </Tooltip>
      <span className="flex-1" />
      <PanelTourButton panelId={detachId} />
      <SplitMenu primaryId={detachId} />
      <Tooltip>
        <TooltipTrigger asChild>
          <PlainButton
            data-chrome-btn
            data-no-drag
            aria-label={t('shellChrome.activityBar.popOutToAnotherScreen')}
            onClick={() => popOutPanel(detachId)}
            className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <MonitorUp className="h-3.5 w-3.5" />
          </PlainButton>
        </TooltipTrigger>
        <TooltipContent side="bottom">{t('shellChrome.activityBar.popOutToAnotherScreen')}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <PlainButton
            data-chrome-btn
            data-no-drag
            aria-label={t('shellChrome.sidebarPanelHost.collapseSidebarAriaLabel')}
            onClick={() => setSidebarMode('collapsed')}
            className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </PlainButton>
        </TooltipTrigger>
        <TooltipContent side="bottom">{t('shellChrome.shared.collapseToIcons')}</TooltipContent>
      </Tooltip>
    </div>
  );
}

/** The resize handle between the two split halves (#1266): a centered grip so
 *  it reads as draggable. Removing the split lives on the lower panel's own
 *  header close button (and the Split menu), so the divider stays clutter-free. */
function SplitDivider({ onResizeStart }: { onResizeStart: (e: React.MouseEvent) => void }) {
  const { t } = useTranslation();
  const ratio = useViewerStore((s) => s.sidebarSplitRatio);
  const setRatio = useViewerStore((s) => s.setSidebarSplitRatio);
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    let next: number;
    switch (event.key) {
      case 'ArrowUp': next = ratio - 0.05; break;
      case 'ArrowDown': next = ratio + 0.05; break;
      case 'Home': next = 0.2; break;
      case 'End': next = 0.8; break;
      default: return;
    }
    event.preventDefault();
    setRatio(next);
  };
  return (
    <div
      onMouseDown={onResizeStart}
      onKeyDown={onKeyDown}
      tabIndex={0}
      // Interactive separators support pointer and keyboard resizing; a decorative <hr> cannot.
      // eslint-disable-next-line jsx-a11y/prefer-tag-over-role
      role="separator"
      aria-orientation="horizontal"
      aria-label={t('shellChrome.sidebarPanelHost.resizeSplitAriaLabel')}
      aria-valuemin={20}
      aria-valuemax={80}
      aria-valuenow={Math.round(ratio * 100)}
      className="shell-splitter-h group flex items-center justify-center"
    >
      {/* 1px divider at rest; the grip appears on hover / keyboard focus. */}
      <GripHorizontal className="pointer-events-none absolute h-3 w-4 rounded-sm bg-panel text-primary opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
    </div>
  );
}

/** Two stacked panels joined by one resize handle; both halves reserve space
 *  (#1266). The body of each half owns its own header, so the split adds no
 *  duplicate title chrome. */
function SplitContainer({
  containerRef,
  ratio,
  onDividerDown,
  primary,
  secondaryId,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  ratio: number;
  onDividerDown: (e: React.MouseEvent) => void;
  primary: React.ReactNode;
  secondaryId: WorkspacePanelId;
}) {
  const setSecondary = useViewerStore((s) => s.setSidebarSecondaryPanel);
  return (
    <div ref={containerRef} className="h-full flex flex-col panel-container">
      {/* Top half: flex-basis is the ratio; min-height stops it collapsing. */}
      <div
        data-detach-root
        className="flex flex-col min-h-30 overflow-hidden"
        style={{ flexBasis: `${ratio * 100}%`, flexGrow: 0, flexShrink: 1 }}
      >
        {primary}
      </div>
      <SplitDivider onResizeStart={onDividerDown} />
      {/* Bottom half fills the rest; the body's own header carries its title +
          close (closing it clears the split). */}
      <div className="flex-1 min-h-30 flex flex-col overflow-hidden">
        <div className="flex-1 min-h-0 overflow-hidden">
          {renderPanelBody(secondaryId, () => setSecondary(null))}
        </div>
      </div>
    </div>
  );
}

export function SidebarPanelHost() {
  const activePanel = useViewerStore((s) => s.sidebarActivePanel);
  const secondaryPanel = useViewerStore((s) => s.sidebarSecondaryPanel);
  const splitRatio = useViewerStore((s) => s.sidebarSplitRatio);
  const setSplitRatio = useViewerStore((s) => s.setSidebarSplitRatio);
  const { floatingIds, poppedIds, closePanel } = usePanelControls();

  // Divider drag: translate pointer Y within the pane into the top-half ratio.
  const containerRef = useRef<HTMLDivElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);
  const onDividerDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const move = (ev: MouseEvent) => {
        if (rect.height <= 0) return;
        setSplitRatio((ev.clientY - rect.top) / rect.height);
      };
      const teardown = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        dragCleanupRef.current = null;
      };
      const up = () => teardown();
      dragCleanupRef.current = teardown;
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
      document.body.style.cursor = 'row-resize';
      document.body.style.userSelect = 'none';
    },
    [setSplitRatio],
  );

  const analysisState = useSyncExternalStore(
    subscribeAnalysisExtensions,
    getAnalysisExtensionsSnapshot,
    getAnalysisExtensionsSnapshot,
  );
  const activeAnalysisExtension = getAnalysisExtensionById(analysisState.activeId);
  const rightExtension = (activeAnalysisExtension?.placement ?? 'right') === 'right'
    ? activeAnalysisExtension
    : null;

  // What the pane shows: the active panel (Properties when it is detached) and
  // the split's lower half when that still resolves to an inline panel beside
  // it. One rule with the activity rail, which pins only drawn panels
  // (`rendered-panels.ts`).
  const { shown, secondary } = sidebarPaneContent(activePanel, secondaryPanel, (id) => floatingIds.has(id) || poppedIds.has(id));
  const secondaryActive = secondary !== null;

  // Right-placed analysis extensions carry their own chrome and never split.
  if (rightExtension) {
    return (
      <div data-detach-root className="h-full flex flex-col panel-container">
        {rightExtension.renderPanel({ onClose: closeActiveAnalysisExtension })}
      </div>
    );
  }

  // Properties fallback (or empty when Properties is detached).
  if (shown === null || shown === 'properties') {
    // Empty (Properties detached) or no split: render single.
    if (shown === null || !secondaryActive) {
      return (
        <div data-detach-root className="h-full flex flex-col panel-container">
          {shown === 'properties' && <PanelChromeBar detachId="properties" />}
          <div className="flex-1 min-h-0 overflow-hidden">
            {shown === 'properties' && renderPanelBody('properties', () => {})}
          </div>
          <DeferredExtensionDockHost slot="dock.right" className="max-h-2/5 border-t" />
        </div>
      );
    }
    // Properties on top, a second panel below (the canonical example).
    return (
      <SplitContainer
        containerRef={containerRef}
        ratio={splitRatio}
        onDividerDown={onDividerDown}
        primary={
          <>
            <PanelChromeBar detachId="properties" />
            <div className="flex-1 min-h-0 overflow-hidden">{renderPanelBody('properties', () => {})}</div>
          </>
        }
        secondaryId={secondary as WorkspacePanelId}
      />
    );
  }

  // A docked analysis panel, optionally split with a second panel below.
  if (!secondaryActive) {
    return (
      // data-detach-root lets usePanelDetachDrag lift from the current docked
      // bounds instead of falling back to default float geometry.
      <div data-detach-root className="h-full flex flex-col panel-container">
        <PanelChromeBar detachId={shown} />
        <div className="flex-1 min-h-0 overflow-hidden">{renderPanelBody(shown, () => closePanel(shown))}</div>
      </div>
    );
  }
  return (
    <SplitContainer
      containerRef={containerRef}
      ratio={splitRatio}
      onDividerDown={onDividerDown}
      primary={
        <>
          <PanelChromeBar detachId={shown} />
          <div className="flex-1 min-h-0 overflow-hidden">{renderPanelBody(shown, () => closePanel(shown))}</div>
        </>
      }
      secondaryId={secondary as WorkspacePanelId}
    />
  );
}
