/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ReactNode } from 'react';
import { SlidersHorizontal, PanelRightClose, PanelRightOpen, EllipsisVertical, RotateCcw, Eye, SquareArrowOutUpRight, MonitorUp } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import type { WorkspacePanelId } from '@/lib/panels/registry';
import type { SidebarMode } from '@/lib/panels/layout-migration';

interface ActivityBarFooterProps {
  mode: SidebarMode; customizing: boolean; named: boolean; onToggleNames: () => void; hiddenCount: number; targetPanel: WorkspacePanelId;
  onDoneCustomizing: () => void; onToggleMode: () => void; onOpenCustomize: () => void;
  onShowAllPanels: () => void; onResetLayout: () => void;
  onFloatPanel: (id: WorkspacePanelId) => void; onPopOutPanel: (id: WorkspacePanelId) => void;
}

export function ActivityBarFooter(props: ActivityBarFooterProps) {
  const { mode, customizing, named, onToggleNames, hiddenCount, targetPanel, onDoneCustomizing, onToggleMode, onOpenCustomize, onShowAllPanels, onResetLayout, onFloatPanel, onPopOutPanel } = props;
  const { t } = useTranslation();
  return (
    <div className="w-full shrink-0 border-t border-divider py-1.5 flex flex-col items-center gap-0.5">
      {customizing && (
        <FooterButton label={t('shellChrome.shared.doneCustomizing')} active onClick={onDoneCustomizing}>
          <SlidersHorizontal className="h-4 w-4" />
        </FooterButton>
      )}
      <FooterButton
        label={t(mode === 'collapsed' ? 'shellChrome.activityBar.expandSidebar' : 'shellChrome.shared.collapseToIcons')}
        onClick={onToggleMode}
      >
        {mode === 'collapsed' ? <PanelRightOpen className="h-4 w-4" /> : <PanelRightClose className="h-4 w-4" />}
      </FooterButton>

      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <PlainButton
                aria-label={t('shellChrome.activityBar.sidebarOptions')}
                className="h-9 w-9 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              >
                <EllipsisVertical className="h-4 w-4" />
              </PlainButton>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="left">{t('shellChrome.activityBar.sidebarOptions')}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent side="left" align="end" className="w-52">
          <DropdownMenuCheckboxItem checked={named} onCheckedChange={onToggleNames}>
            {t('shellChrome.activityBar.showNames')}
          </DropdownMenuCheckboxItem>
          <DropdownMenuItem onSelect={onOpenCustomize} className="gap-2">
            <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
            {t('shellChrome.activityBar.customizePanelsMenuItem')}
          </DropdownMenuItem>
          {hiddenCount > 0 && (
            <DropdownMenuItem onSelect={onShowAllPanels} className="gap-2">
              <Eye className="h-4 w-4 text-muted-foreground" />
              {t('shellChrome.activityBar.showAllPanels', { count: hiddenCount })}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={onResetLayout} className="gap-2">
            <RotateCcw className="h-4 w-4 text-muted-foreground" />
            {t('shellChrome.activityBar.resetLayoutMenuItem')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {/* Keyboard-accessible detach (the grip drag is mouse-only). */}
          <DropdownMenuItem onSelect={() => onFloatPanel(targetPanel)} className="gap-2">
            <SquareArrowOutUpRight className="h-4 w-4 text-muted-foreground" />
            {t('shellChrome.activityBar.floatCurrentPanel')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onPopOutPanel(targetPanel)} className="gap-2">
            <MonitorUp className="h-4 w-4 text-muted-foreground" />
            {t('shellChrome.activityBar.popOutToAnotherScreen')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function FooterButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <PlainButton aria-label={label} aria-pressed={active} onClick={onClick}
          className={cn('h-9 w-9 inline-flex items-center justify-center rounded-md transition-colors', active ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}
        >
          {children}
        </PlainButton>
      </TooltipTrigger>
      <TooltipContent side="left">{label}</TooltipContent>
    </Tooltip>
  );
}
