/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A docked side panel under its one title row: symbol, name, the panel's own
 * actions, "…" and Close. The panel's `PanelHeader` draws itself into the row
 * (`ui/panel-frame.ts`); a panel without one gets its name from here.
 *
 * The upper panel's row also lifts it out of the dock when dragged (#1208) and
 * lists the window commands under "…". The lower half of a split is closed or
 * replaced from above, so its row has neither.
 */

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { PanelHeader } from '@/components/ui/panel-header';
import { PanelFrameContext, type PanelFrame } from '@/components/ui/panel-frame';
import { IconButton } from '@/components/ui/icon-button';
import { useTranslation } from '@/i18n';
import { usePanelDetachDrag } from '@/hooks/usePanelDetachDrag';
import { panelTitleKey, type WorkspacePanelId } from '@/lib/panels/registry';
import { useViewerStore } from '@/store';
import { PanelIcon } from '../PanelIcon';
import { PanelWindowMenu } from './PanelWindowMenu';

/** Properties has no Close: it is what the sidebar shows when nothing else is open. Its corner folds the sidebar. */
function FoldSidebarButton() {
  const { t } = useTranslation();
  const setSidebarMode = useViewerStore((s) => s.setSidebarMode);
  return (
    <IconButton label={t('shellChrome.sidebarPanelHost.collapseSidebarAriaLabel')} size="icon-xs" onClick={() => setSidebarMode('collapsed')}>
      <ChevronRight />
    </IconButton>
  );
}

export function DockedPanelFrame({ id, onClose, lower = false, children }: {
  id: WorkspacePanelId;
  /** Absent for Properties as the sidebar's resting panel. */
  onClose?: () => void;
  lower?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [headers, setHeaders] = useState<readonly string[]>([]);
  const onPointerDown = usePanelDetachDrag(id);
  const claim = useCallback((header: string) => {
    setHeaders((now) => [...now, header]);
    return () => setHeaders((now) => now.filter((other) => other !== header));
  }, []);
  const owner = headers[0] ?? null;
  const frame = useMemo<PanelFrame>(() => ({
    slot, owner, claim, onClose,
    icon: <PanelIcon id={id} />,
    menu: lower ? null : <PanelWindowMenu id={id} />,
    corner: onClose ? null : <FoldSidebarButton />,
    onPointerDown: lower ? undefined : onPointerDown,
  }), [slot, owner, claim, onClose, id, lower, onPointerDown]);

  return (
    <>
      <div ref={setSlot} data-panel-title-row="" className="shrink-0">
        {owner === null && <PanelHeader title={t(panelTitleKey(id))} frame={frame} />}
      </div>
      <PanelFrameContext.Provider value={frame}>
        <div className="flex-1 min-h-0 overflow-hidden">{children}</div>
      </PanelFrameContext.Provider>
    </>
  );
}
