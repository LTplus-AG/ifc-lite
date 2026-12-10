/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ribbon rendering of the export registry: the File tab's Export group. Every
 * button is generated from `EXPORT_COMMANDS`, the single format/order/gating
 * registry — see `toolbar/export-commands.ts`.
 *
 * The icon set arrives as a prop rather than being imported here: the ribbon's
 * icons come from `@/icons`, which resolves through the `unplugin-icons` Vite
 * plugin and therefore cannot be loaded by the node test runner. Injecting it
 * keeps this component renderable in `export-ui-ribbon.test.tsx`, while the
 * real set (`RIBBON_EXPORT_ICONS`) stays exhaustive at the type level.
 */

import React from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { isViewerEmpty } from '@/lib/tours/demo-kit';
import {
  groupExportCommands,
  type CsvExportType,
  type ExportIconSet,
} from '../../toolbar/export-commands';
import { useExportCommands, type ResolvedExportCommand } from '../../toolbar/useExportCommands';
import { RibbonGroup, RibbonContentLargeButton, RibbonContentSmallButton, RibbonSmallStack } from '../primitives';

interface RibbonExportButtonProps extends ResolvedExportCommand {
  icons: ExportIconSet;
  onExportCsv: (type: CsvExportType) => void;
  onRunAction: (action: 'json' | 'screenshot') => void;
}

function RibbonExportButton({
  command,
  disabled,
  disabledReasonKey,
  icons,
  onExportCsv,
  onRunAction,
}: RibbonExportButtonProps) {
  const { t } = useTranslation();
  const Button = command.emphasis === 'large' ? RibbonContentLargeButton : RibbonContentSmallButton;
  const shared = {
    icon: icons[command.id],
    contentLabel: t(command.labelKey),
    contentSource: 'export' as const,
    contentId: command.id,
    tooltip: t(disabledReasonKey ?? command.tooltipKey),
    disabled,
    'data-export-command': command.id,
  };

  if (command.kind === 'dialog') {
    const { Dialog } = command;
    return <Dialog surface="ribbon" trigger={<Button {...shared} />} />;
  }

  if (command.kind === 'table-menu') {
    const Icon = icons[command.id];
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button {...shared} hasMenu />
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {command.items.map((item) => (
            <React.Fragment key={item.type}>
              {item.separatorBefore && <DropdownMenuSeparator />}
              <DropdownMenuItem onClick={() => onExportCsv(item.type)}>
                <Icon className="h-4 w-4 mr-2" />
                {t(item.labelKey)}
              </DropdownMenuItem>
            </React.Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return <Button {...shared} onClick={() => onRunAction(command.action)} />;
}

/**
 * The File tab's Export group, in registry order. Gating comes from the shared
 * hook: any loaded model (federated sessions leave the legacy single-model
 * `geometryResult` null, which would otherwise hide the whole group), plus a
 * parsed data store for the table exports.
 */
export function RibbonExportGroup({ icons }: { icons: ExportIconSet }) {
  const { t } = useTranslation();
  const {
    commands, handleExportCSV, runExportAction, extensionExporters, extensionExportRunning, runExtensionExporter,
  } = useExportCommands('ribbon');
  const groups = groupExportCommands(commands, (resolved) => resolved.command.group);
  // Nothing is loaded or loading: every format is gated off, so the
  // cluster folds into one quiet control instead of filling the File tab
  // with a wall of disabled formats before there is a model (#8802 R1). It
  // unfolds the moment a load starts; extension exporters keep their rows.
  // It is `aria-disabled`, not `disabled`: a disabled button fires no pointer
  // or focus events, so its "open a model" tooltip could never be read.
  const empty = useViewerStore(isViewerEmpty);
  const folded = empty && commands.every((resolved) => resolved.disabled);

  return (
    <RibbonGroup label={t('ribbon.file.exportGroup')}>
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
      {!folded && groups.map((group) => {
        const buttons = group.map((resolved) => (
          <RibbonExportButton
            key={resolved.command.id}
            {...resolved}
            icons={icons}
            onExportCsv={(type) => void handleExportCSV(type)}
            onRunAction={runExportAction}
          />
        ));
        // A lone headline command stands on its own; everything else stacks.
        return group.length === 1 && group[0].command.emphasis === 'large' ? (
          <React.Fragment key={group[0].command.id}>{buttons}</React.Fragment>
        ) : (
          <RibbonSmallStack key={group[0].command.id}>{buttons}</RibbonSmallStack>
        );
      })}
      {/* Extension exporters (#5838): stacks of three, like every small group. */}
      {groupExportCommands(extensionExporters, (_, index) => Math.floor(index / 3)).map((stack) => (
        <RibbonSmallStack key={stack[0].key}>
          {stack.map((exporter) => (
            <RibbonContentSmallButton
              key={exporter.key}
              icon={icons.extension}
              contentSource="extension"
              contentId={exporter.key}
              contentLabel={exporter.name}
              aria-label={exporter.name}
              tooltip={exporter.disabledReasonKey ? t(exporter.disabledReasonKey) : exporter.extension}
              disabled={extensionExportRunning}
              aria-disabled={Boolean(exporter.disabledReasonKey) || undefined}
              data-export-extension={exporter.key}
              onClick={() => void runExtensionExporter(exporter.key)}
            />
          ))}
        </RibbonSmallStack>
      ))}
    </RibbonGroup>
  );
}
