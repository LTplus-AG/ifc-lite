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
 * Every panel has one title row (`DockedPanelFrame.tsx`): its name, its own
 * actions, the window commands under "…" and Close. Dragging the row detaches
 * the panel. Two stacked panels are joined by one resize handle.
 *
 * The detach drag is LIVE: on the first move the panel lifts straight out of the
 * dock into a floating window (#1201) positioned exactly where it was, then
 * tracks the cursor for the whole gesture. Release inside the viewport keeps it
 * floating; release past the window edge hands it off to an OS / PiP window.
 *
 * Render precedence preserves the pre-existing right-slot behavior:
 *   right-placed analysis extension, then active panel, then Properties.
 */

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { GripHorizontal } from 'lucide-react';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import type { WorkspacePanelId } from '@/lib/panels/registry';
import { renderPanelBody } from '@/lib/panels/renderPanelBody';
import { usePanelControls } from '@/hooks/usePanelControls';
import { DeferredExtensionDockHost } from '@/components/extensions/DeferredExtensionSlots';
import {
  closeActiveAnalysisExtension,
  getAnalysisExtensionById,
  getAnalysisExtensionsSnapshot,
  subscribeAnalysisExtensions,
} from '@/services/analysis-extensions';
import { sidebarPaneContent } from '@/lib/panels/rendered-panels';
import { DockedPanelFrame } from './DockedPanelFrame';

/** The resize handle between the two split halves (#1266): a centered grip so
 *  it reads as draggable. Removing the split lives on the lower panel's own
 *  header close button (and the upper panel's menu), so the divider stays clutter-free. */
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

/** Two stacked panels joined by one resize handle; both halves reserve space (#1266). */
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
  const closeLower = useCallback(() => setSecondary(null), [setSecondary]);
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
      {/* Bottom half fills the rest; closing it clears the split. */}
      <div className="flex-1 min-h-30 flex flex-col overflow-hidden">
        <DockedPanelFrame key={secondaryId} id={secondaryId} onClose={closeLower} lower>
          {renderPanelBody(secondaryId, closeLower)}
        </DockedPanelFrame>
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
  // Properties is what the pane shows when nothing else is open: it has no Close.
  const closeShown = useMemo(
    () => (shown === null || shown === 'properties' ? undefined : () => closePanel(shown)),
    [shown, closePanel],
  );

  // Right-placed analysis extensions carry their own chrome and never split.
  if (rightExtension) {
    return (
      <div data-detach-root className="h-full flex flex-col panel-container">
        {rightExtension.renderPanel({ onClose: closeActiveAnalysisExtension })}
      </div>
    );
  }

  const upper = shown && (
    <DockedPanelFrame key={shown} id={shown} onClose={closeShown}>
      {renderPanelBody(shown, closeShown ?? (() => {}))}
    </DockedPanelFrame>
  );

  if (secondaryActive && upper) {
    return (
      <SplitContainer
        containerRef={containerRef}
        ratio={splitRatio}
        onDividerDown={onDividerDown}
        primary={upper}
        secondaryId={secondary}
      />
    );
  }

  return (
    // data-detach-root lets usePanelDetachDrag lift from the current docked
    // bounds instead of falling back to default float geometry.
    <div data-detach-root className="h-full flex flex-col panel-container">
      {upper ?? <div className="flex-1" />}
      {(shown === null || shown === 'properties') && <DeferredExtensionDockHost slot="dock.right" className="max-h-2/5 border-t" />}
    </div>
  );
}
