/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a docked side panel can do as a window, in words: show a second panel
 * below it (#1266), float, move to another screen (#1208), fold the sidebar.
 * These rows close the panel's "…" menu. A guided tour that teaches the panel
 * is offered here until the user has finished its current version.
 */

import { AppWindow, Check, ChevronRight, GraduationCap, MonitorUp, Rows2, X } from 'lucide-react';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { usePanelControls } from '@/hooks/usePanelControls';
import { WORKSPACE_PANELS, type WorkspacePanelId } from '@/lib/panels/registry';
import { isPanelAvailable } from '@/lib/panels/availability';
import { getAvailablePanelTourMeta, startTourLazy } from '@/lib/tours/tour-meta';
import { isTourCompleted } from '@/lib/tours/storage';
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';
import { PanelIcon } from '../PanelIcon';

const ROW = 'gap-2 text-xs';
const ICON = 'h-4 w-4 shrink-0 text-muted-foreground';

/** Right-pane panels eligible to share the docked split (#1266). */
const SIDE_PANELS = WORKSPACE_PANELS.filter((panel) => panel.region === 'side');

/** Picks, switches or removes the lower panel. */
function PanelBelowMenu({ primaryId }: { primaryId: WorkspacePanelId }) {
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

  return (
    <>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger className={ROW}>
          <Rows2 className={ICON} />
          <span className="flex-1">{t('shellChrome.sidebarPanelHost.showBelow')}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto">
          {SIDE_PANELS.filter((panel) => panel.id !== primaryId && isPanelAvailable(panel.id)).map((panel) => (
            <DropdownMenuItem key={panel.id} onSelect={() => pick(panel.id)} className={ROW}>
              <PanelIcon id={panel.id} className={ICON} />
              <span className="flex-1">{t(panel.titleKey)}</span>
              {secondary === panel.id && <Check className="h-3.5 w-3.5" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      {secondary && (
        <DropdownMenuItem onSelect={() => setSecondary(null)} className={ROW}>
          <X className={ICON} />
          {t('shellChrome.sidebarPanelHost.removeSplit')}
        </DropdownMenuItem>
      )}
    </>
  );
}

export function PanelWindowMenu({ id }: { id: WorkspacePanelId }) {
  const { t } = useTranslation();
  const setSidebarMode = useViewerStore((s) => s.setSidebarMode);
  const { floatPanel, popOutPanel } = usePanelControls();
  const tour = getAvailablePanelTourMeta(id);
  return (
    <>
      {tour && !isTourCompleted(tour.id, tour.version) && (
        <>
          <DropdownMenuItem onSelect={() => { void startTourLazy(tour.id, 'panel'); }} className={ROW}>
            <GraduationCap className={ICON} />
            {t('tours.panelTourButton.tooltip', { title: t(tour.titleKey), count: tour.minutes })}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      <PanelBelowMenu primaryId={id} />
      <DropdownMenuItem onSelect={() => floatPanel(id)} className={ROW}>
        <AppWindow className={ICON} />
        {t('shellChrome.activityBar.floatCurrentPanel')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => popOutPanel(id)} className={ROW}>
        <MonitorUp className={ICON} />
        {t('shellChrome.activityBar.popOutToAnotherScreen')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => setSidebarMode('collapsed')} className={ROW}>
        <ChevronRight className={ICON} />
        {t('shellChrome.sidebarPanelHost.collapseSidebarAriaLabel')}
      </DropdownMenuItem>
    </>
  );
}
