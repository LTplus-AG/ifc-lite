/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Toolbar controls and execution status indicator for `ScriptPanel`.
 * Extracted from `ScriptPanel.tsx` for module-size compliance.
 */

import {
  AlertCircle,
  CheckCircle2,
  FileCode2,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Undo2,
  Wrench,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { IconButton } from '@/components/ui/icon-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/i18n';
import { shortcutLabel } from '@/lib/commands/shortcut-label';
import { SCRIPT_TEMPLATES } from '@/lib/scripts/templates';
import { tourAnchor, TOUR_ANCHORS } from '@/lib/tours/anchors';
import { formatDuration } from '@/lib/utils';
import type { ScriptExecutionState, ScriptResult } from '@/store/slices/scriptSlice';
import { AssistantAction } from './assistant/AssistantAction';

export interface ScriptPanelToolbarProps {
  executionState: ScriptExecutionState;
  lastResult: ScriptResult | null;
  canPromote: boolean;
  scriptCanUndo: boolean;
  scriptCanRedo: boolean;
  onRun: () => void;
  onSave: () => void;
  onPromote: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onNew: (name: string, code?: string) => void;
  onReset: () => void;
}

export function ScriptPanelToolbar({
  executionState,
  lastResult,
  canPromote,
  scriptCanUndo,
  scriptCanRedo,
  onRun,
  onSave,
  onPromote,
  onUndo,
  onRedo,
  onNew,
  onReset,
}: ScriptPanelToolbarProps) {
  const { t } = useTranslation();

  return (
    <div className="flex items-center gap-1 px-2 py-1 border-b shrink-0">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="default"
            size="sm"
            onClick={onRun}
            disabled={executionState === 'running'}
            className="gap-1"
            {...tourAnchor(TOUR_ANCHORS.scriptRun)}
          >
            <Play className="h-3.5 w-3.5" />
            {t('common.run')}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t('scriptPanel.toolbar.runTooltip', { keys: shortcutLabel('script.run') })}</TooltipContent>
      </Tooltip>

      <IconButton
        label={t('scriptPanel.toolbar.saveAriaLabel')}
        tooltip={t('scriptPanel.toolbar.saveTooltip', { keys: shortcutLabel('script.save') })}
        size="icon-xs"
        onClick={onSave}
      >
        <Save className="h-3.5 w-3.5" />
      </IconButton>

      {/* Save-as-tool keeps authored code as a persistent toolbar action.
          Installation requires the extensions feature and nonempty code. */}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            onClick={onPromote}
            disabled={!canPromote}
            aria-label={t('scriptPanel.toolbar.saveAsToolAriaLabel')}
            className="gap-1"
          >
            <Wrench className="h-3.5 w-3.5" />
            {t('scriptPanel.toolbar.saveAsToolButton')}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t('scriptPanel.toolbar.saveAsToolTooltip')}</TooltipContent>
      </Tooltip>

      <IconButton
        label={t('common.undo')}
        tooltip={t('scriptPanel.toolbar.undoTooltip', { keys: shortcutLabel('script.undo') })}
        size="icon-xs"
        onClick={onUndo}
        disabled={!scriptCanUndo}
      >
        <Undo2 className="h-3.5 w-3.5" />
      </IconButton>

      <IconButton
        label={t('scriptPanel.toolbar.redoAriaLabel')}
        tooltip={t('scriptPanel.toolbar.redoTooltip', { keys: shortcutLabel('script.redo') })}
        size="icon-xs"
        onClick={onRedo}
        disabled={!scriptCanRedo}
      >
        <Redo2 className="h-3.5 w-3.5" />
      </IconButton>

      {/* New script dropdown with templates */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            label={t('scriptPanel.toolbar.newScript')}
            size="icon-xs"
            {...tourAnchor(TOUR_ANCHORS.scriptNew)}
          >
            <Plus className="h-3.5 w-3.5" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onClick={() => onNew('Untitled Script')}>
            <FileCode2 className="h-3.5 w-3.5 mr-2" />
            {t('scriptPanel.toolbar.blankScriptMenuItem')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {SCRIPT_TEMPLATES.map((tpl) => (
            <DropdownMenuItem key={tpl.name} onClick={() => onNew(tpl.name, tpl.code)}>
              <FileCode2 className="h-3.5 w-3.5 mr-2" />
              {tpl.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <IconButton
        label={t('scriptPanel.toolbar.resetSandbox')}
        size="icon-xs"
        onClick={onReset}
      >
        <RotateCcw className="h-3.5 w-3.5" />
      </IconButton>

      <AssistantAction />

      {/* Status indicator */}
      <div className="flex-1" />
      {executionState === 'running' && (
        <span className="text-xs text-muted-foreground animate-pulse">
          {t('scriptPanel.status.running')}
        </span>
      )}
      {executionState === 'success' && lastResult && (
        <span className="text-xs text-ok flex items-center gap-1">
          <CheckCircle2 className="h-3 w-3" />
          {formatDuration(lastResult.durationMs)}
        </span>
      )}
      {executionState === 'error' && (
        <span className="text-xs text-destructive flex items-center gap-1">
          <AlertCircle className="h-3 w-3" />
          {t('common.error')}
        </span>
      )}
    </div>
  );
}
