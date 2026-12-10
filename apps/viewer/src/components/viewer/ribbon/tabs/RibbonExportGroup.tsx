/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ribbon rendering of the export registry: the File tab's Export group.
 *
 * Every format still derives from `EXPORT_COMMANDS` (one order, one gating
 * rule). Everyday outputs sit directly on the band (`IFC ▾`, `CSV ▾`, `PDF`,
 * `Screenshot`, `Render image`) while secondary 3D/GIS/energy/data formats
 * and extension exporters group cleanly under `More formats ▾`. Lazy dialogs
 * triggered from a closing menu mount outside the menu via `useExportRunner`
 * so the dialog outlives menu dismissal and restores focus cleanly.
 */

import React, { useRef } from 'react';
import { ChevronDown, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { isViewerEmpty } from '@/lib/tours/demo-kit';
import {
  type CsvExportType,
  type ExportCommandId,
  type ExportIconSet,
} from '../../toolbar/export-commands';
import { useExportCommands, type ResolvedExportCommand } from '../../toolbar/useExportCommands';
import { useExportRunner } from '../../useExportRunner';
import { RibbonGroup, RibbonContentLargeButton, RibbonContentSmallButton, RibbonSmallStack } from '../primitives';

/** Formats tucked into the IFC split chevron (eliminates Top Strip vs File duplication on Modified IFC). */
const IFC_VARIANT_IDS = new Set<ExportCommandId>(['modified-ifc', 'anonymized']);

/** Everyday formats rendered directly on the File band beside `IFC` and `More formats ▾`. */
const DIRECT_STACK_GROUPS: readonly (readonly ExportCommandId[])[] = [
  ['csv', 'pdf'],
  ['screenshot', 'render-still'],
];

const DIRECT_IDS = new Set<ExportCommandId>([
  'ifc',
  ...IFC_VARIANT_IDS,
  ...DIRECT_STACK_GROUPS.flat(),
]);

interface RibbonExportButtonProps extends ResolvedExportCommand {
  icons: ExportIconSet;
  onExportCsv: (type: CsvExportType) => void;
  onRunAction: (action: 'json' | 'screenshot') => void;
  className?: string;
}

function RibbonExportButton({
  command,
  disabled,
  disabledReasonKey,
  icons,
  onExportCsv,
  onRunAction,
  className,
}: RibbonExportButtonProps) {
  const { t } = useTranslation();
  const ButtonComponent = command.emphasis === 'large' ? RibbonContentLargeButton : RibbonContentSmallButton;
  const shared = {
    icon: icons[command.id],
    contentLabel: t(command.labelKey),
    contentSource: 'export' as const,
    contentId: command.id,
    tooltip: t(disabledReasonKey ?? command.tooltipKey),
    disabled,
    className,
    'data-export-command': command.id,
  };

  if (command.kind === 'dialog') {
    const { Dialog } = command;
    return <Dialog surface="ribbon" trigger={<ButtonComponent {...shared} />} />;
  }

  if (command.kind === 'table-menu') {
    const Icon = icons[command.id];
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <ButtonComponent {...shared} hasMenu />
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {command.items.map((item) => (
            <React.Fragment key={item.type}>
              {item.separatorBefore && <DropdownMenuSeparator />}
              <DropdownMenuItem onClick={() => onExportCsv(item.type)}>
                <Icon className="mr-2 h-4 w-4" />
                {t(item.labelKey)}
              </DropdownMenuItem>
            </React.Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return <ButtonComponent {...shared} onClick={() => onRunAction(command.action)} />;
}

/**
 * The File tab's Export group, in registry order. Folds to one quiet control
 * when empty; unfolds into everyday buttons plus `More formats ▾` once a model
 * starts loading.
 */
export function RibbonExportGroup({ icons }: { icons: ExportIconSet }) {
  const { t } = useTranslation();
  const {
    commands, handleExportCSV, runExportAction, extensionExporters, extensionExportRunning, runExtensionExporter,
  } = useExportCommands('ribbon');
  const { runExport, dialog: menuExportDialog } = useExportRunner('ribbon');
  const ifcOptionsTriggerRef = useRef<HTMLButtonElement>(null);
  const moreFormatsTriggerRef = useRef<HTMLButtonElement>(null);
  const empty = useViewerStore(isViewerEmpty);
  const folded = empty && commands.every((resolved) => resolved.disabled);

  const byId = new Map<ExportCommandId, ResolvedExportCommand>(commands.map((item) => [item.command.id, item]));
  const ifcPrimary = byId.get('ifc');
  const ifcVariants = commands.filter((item) => IFC_VARIANT_IDS.has(item.command.id));
  const moreCommands = commands.filter((item) => !DIRECT_IDS.has(item.command.id));

  const renderMenuExportItem = (
    resolved: ResolvedExportCommand,
    triggerRef: React.RefObject<HTMLButtonElement | null>,
  ) => {
    const { command, disabled, disabledReasonKey } = resolved;
    const Icon = icons[command.id];
    const reason = disabled ? t(disabledReasonKey ?? command.tooltipKey) : undefined;
    return (
      <DropdownMenuItem
        key={command.id}
        data-export-command={command.id}
        aria-disabled={disabled || undefined}
        title={reason ?? t(command.tooltipKey)}
        className={disabled ? 'gap-2 text-xs opacity-50' : 'gap-2 text-xs'}
        onSelect={(event) => {
          if (disabled) {
            event.preventDefault();
            return;
          }
          if (command.kind === 'dialog') runExport({ id: command.id }, triggerRef.current);
          else if (command.kind === 'action') runExportAction(command.action);
        }}
      >
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="flex-1 truncate">{t(command.menuLabelKey)}</span>
      </DropdownMenuItem>
    );
  };

  return (
    <RibbonGroup label={t('ribbon.file.exportGroup')}>
      {menuExportDialog}
      {folded && (
        <RibbonContentLargeButton
          icon={icons.ifc}
          contentLabel={t('ribbon.file.exportGroup')}
          contentSource="export"
          contentId="export-folded"
          aria-label={t('ribbon.file.exportGroup')}
          tooltip={t('ribbon.file.exportFoldedTooltip')}
          aria-disabled
          data-export-folded=""
        />
      )}
      {!folded && (
        <>
          {ifcPrimary && (
            <div className="inline-flex h-11 items-center rounded-md">
              <RibbonExportButton
                {...ifcPrimary}
                icons={icons}
                className={ifcVariants.length > 0 ? 'min-w-10 rounded-r-none pr-1' : undefined}
                onExportCsv={(type) => void handleExportCSV(type)}
                onRunAction={runExportAction}
              />
              {ifcVariants.length > 0 && (
                <DropdownMenu>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownMenuTrigger asChild>
                        <Button
                          ref={ifcOptionsTriggerRef}
                          variant="ghost"
                          size="sm"
                          aria-label={t('ribbon.file.ifcOptionsAriaLabel')}
                          data-ribbon-content-source="export"
                          data-ribbon-content-id="ifc-variants"
                          className="h-11 w-6 shrink-0 rounded-l-none rounded-r-md border-l border-divider/60 px-0 text-muted-foreground hover:text-foreground"
                        >
                          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      </DropdownMenuTrigger>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="pointer-events-none">
                      {t('ribbon.file.ifcOptionsAriaLabel')}
                    </TooltipContent>
                  </Tooltip>
                  <DropdownMenuContent align="start">
                    {ifcVariants.map((item) => renderMenuExportItem(item, ifcOptionsTriggerRef))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          )}

          {DIRECT_STACK_GROUPS.map((ids) => {
            const items = ids.map((id) => byId.get(id)).filter((item): item is ResolvedExportCommand => !!item);
            if (items.length === 0) return null;
            return (
              <RibbonSmallStack key={ids[0]}>
                {items.map((resolved) => (
                  <RibbonExportButton
                    key={resolved.command.id}
                    {...resolved}
                    icons={icons}
                    onExportCsv={(type) => void handleExportCSV(type)}
                    onRunAction={runExportAction}
                  />
                ))}
              </RibbonSmallStack>
            );
          })}

          {(moreCommands.length > 0 || extensionExporters.length > 0) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <RibbonContentLargeButton
                  ref={moreFormatsTriggerRef}
                  icon={MoreHorizontal}
                  contentLabel={t('ribbon.file.moreFormats')}
                  contentSource="export"
                  contentId="more-formats"
                  aria-label={t('ribbon.file.moreFormats')}
                  tooltip={t('ribbon.file.moreFormatsTooltip')}
                  hasMenu
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64">
                {moreCommands.map((item) => renderMenuExportItem(item, moreFormatsTriggerRef))}
                {extensionExporters.length > 0 && (
                  <>
                    {moreCommands.length > 0 && <DropdownMenuSeparator />}
                    {extensionExporters.map((exporter) => {
                      const ExtensionIcon = icons.extension;
                      return (
                        <DropdownMenuItem
                          key={exporter.key}
                          data-export-extension={exporter.key}
                          aria-disabled={extensionExportRunning || undefined}
                          title={exporter.extension}
                          className={extensionExportRunning ? 'gap-2 text-xs opacity-50' : 'gap-2 text-xs'}
                          onSelect={(event) => {
                            if (extensionExportRunning) {
                              event.preventDefault();
                              return;
                            }
                            void runExtensionExporter(exporter.key);
                          }}
                        >
                          <ExtensionIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="flex-1 truncate">{exporter.name}</span>
                        </DropdownMenuItem>
                      );
                    })}
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </>
      )}
    </RibbonGroup>
  );
}
