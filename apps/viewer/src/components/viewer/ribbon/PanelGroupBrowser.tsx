/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Ribbon panel browser generated from the same task groups as the rail (#5873). */
import { BrowsePanels } from '@/icons';
import { useTranslation } from '@/i18n';
import { isPanelOffered } from '@/lib/panels/availability';
import { PANEL_GROUPS, WORKSPACE_PANELS } from '@/lib/panels/registry';
import { usePanelControls } from '@/hooks/usePanelControls';
import { useViewerStore } from '@/store';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent,
  DropdownMenuGroup, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { RibbonGroup, RibbonContentLargeButton } from './primitives';
import { PanelIcon } from '../PanelIcon';

export function PanelGroupBrowser() {
  const { t } = useTranslation();
  const { isOpen, openInHome, toggle } = usePanelControls();
  const sidebarMode = useViewerStore((state) => state.sidebarMode);
  const setSidebarMode = useViewerStore((state) => state.setSidebarMode);

  const activate = (id: (typeof WORKSPACE_PANELS)[number]['id'], region: (typeof WORKSPACE_PANELS)[number]['region']) => {
    if (region === 'side' && sidebarMode === 'collapsed') {
      setSidebarMode('expanded');
      openInHome(id, 'ribbon');
      return;
    }
    toggle(id, 'ribbon');
  };

  return (
    <RibbonGroup label={t('shellChrome.panelGroups.browse')}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <RibbonContentLargeButton
            data-ribbon-content="panel-browser"
            icon={BrowsePanels}
            contentLabel={t('shellChrome.panelGroups.browse')}
            contentSource="panel-browser"
            contentId="panel-browser"
            aria-label={t('shellChrome.panelGroups.browse')}
            hasMenu
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-[70vh] w-72 overflow-y-auto">
          {PANEL_GROUPS
            .map((group) => ({ group, panels: WORKSPACE_PANELS.filter((panel) => panel.group === group.id && isPanelOffered(panel.id)) }))
            // A separator only between groups that render: a host may switch a whole group off.
            .filter(({ panels }) => panels.length > 0)
            .map(({ group, panels }, index) => (
              <DropdownMenuGroup key={group.id}>
                {index > 0 && <DropdownMenuSeparator />}
                <DropdownMenuLabel data-panel-group={group.id} title={t(group.descriptionKey)}>
                  {t(group.labelKey)}
                </DropdownMenuLabel>
                {panels.map((panel) => (
                  <DropdownMenuCheckboxItem
                    key={panel.id}
                    data-panel-id={panel.id}
                    checked={isOpen(panel.id)}
                    onCheckedChange={() => activate(panel.id, panel.region)}
                  >
                    <PanelIcon id={panel.id} className="mr-2 h-4 w-4" />
                    {t(panel.titleKey)}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuGroup>
            ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </RibbonGroup>
  );
}
