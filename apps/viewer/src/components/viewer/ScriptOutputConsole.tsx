/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Output console pane for `ScriptPanel` (errors, sandbox browser-global hint,
 * structured logs, surfaced widgets, and return value).
 * Extracted from `ScriptPanel.tsx` for module-size compliance.
 */

import { memo, useMemo } from 'react';
import { AlertCircle, AlertTriangle, ChevronDown, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PlainButton } from '@/components/ui/plain-button';
import { useTranslation } from '@/i18n';
import { shortcutLabel } from '@/lib/commands/shortcut-label';
import { tourAnchor, TOUR_ANCHORS } from '@/lib/tours/anchors';
import { cn } from '@/lib/utils';
import type { LogEntry, ScriptResult } from '@/store/slices/scriptSlice';
import { ScriptSurfaces } from './script-surfaces/ScriptSurfaces';
import { formatLogArgs } from './scriptPanelState';

const SANDBOX_BROWSER_GLOBAL_ERROR_RE =
  /(document|window|navigator|location|fetch|XMLHttpRequest|localStorage|indexedDB|setTimeout|setInterval) is not defined/;

/** Whether a script runtime error mentions a browser-only global unavailable in QuickJS. */
export function isSandboxBrowserGlobalError(error: string): boolean {
  return SANDBOX_BROWSER_GLOBAL_ERROR_RE.test(error);
}

export interface ScriptOutputConsoleProps {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  lastError: string | null;
  lastResult: ScriptResult | null;
  aiAvailable: boolean;
  onFixWithLlm: () => void;
}

export function ScriptOutputConsole({
  collapsed,
  onToggleCollapsed,
  lastError,
  lastResult,
  aiAvailable,
  onFixWithLlm,
}: ScriptOutputConsoleProps) {
  const { t } = useTranslation();
  const hasValue = lastResult?.value != null;
  const hasOutput = Boolean(lastError || lastResult?.logs.length || lastResult?.surfaces || hasValue);

  // Nothing to show takes one row, so the height goes to the code.
  if (!hasOutput) {
    return (
      <div className="flex shrink-0 items-center gap-3 border-t px-2 py-1 text-xs text-muted-foreground" {...tourAnchor(TOUR_ANCHORS.scriptOutput)}>
        <span className="font-medium">{t('scriptPanel.output.header')}</span>
        {!lastResult && <span className="min-w-0 truncate">{t('scriptPanel.output.emptyState', { keys: shortcutLabel('script.run') })}</span>}
      </div>
    );
  }

  return (
    <div className={cn('flex flex-col border-t', collapsed ? 'shrink-0' : 'min-h-16 max-h-41')} {...tourAnchor(TOUR_ANCHORS.scriptOutput)}>
      {/* Output header */}
      <PlainButton row
        className="flex shrink-0 items-center gap-1.5 px-2 py-1 hover:bg-muted/50"
        aria-expanded={!collapsed}
        onClick={onToggleCollapsed}
      >
        <ChevronDown
          className={cn('h-3 w-3 transition-transform', collapsed && '-rotate-90')}
        />
        <span className="text-xs font-medium text-muted-foreground">
          {t('scriptPanel.output.header')}
        </span>
        {lastResult && lastResult.logs.length > 0 && (
          <span className="text-xs text-muted-foreground">({lastResult.logs.length})</span>
        )}
      </PlainButton>

      {!collapsed && (
        <div className="min-h-0 overflow-y-auto">
          <div className="px-2 pb-2 font-mono text-xs space-y-0.5">
            {/* Error message */}
            {lastError && (
              <div className="flex items-start gap-1.5 text-destructive">
                <AlertCircle className="h-3 w-3 mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <span className="whitespace-pre-wrap break-all">{lastError}</span>
                  {/* Sandbox-globals hint — when the error names a
                      browser-context API the sandbox doesn't expose,
                      surface a one-line cue so the user understands
                      why the rewrite is needed before clicking Fix. */}
                  {isSandboxBrowserGlobalError(lastError) && (
                    <div className="mt-1 text-2xs text-muted-foreground font-sans">
                      {t('scriptPanel.output.sandboxHintPrefix')}{' '}
                      <code className="font-mono">{t('scriptPanel.output.fetchCode')}</code>
                      {t('scriptPanel.output.sandboxHintMiddle')}{' '}
                      <code className="font-mono">{t('scriptPanel.output.bimCode')}</code>{' '}
                      {t('scriptPanel.output.sandboxHintSuffix')}
                    </div>
                  )}
                  {aiAvailable && (
                    <div className="mt-1">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-xs border-destructive/40 text-destructive bg-transparent hover:bg-destructive/10"
                        onClick={onFixWithLlm}
                      >
                        {t('scriptPanel.output.fixWithLlmButton')}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Log entries */}
            {lastResult?.logs.map((log, i) => (
              <MemoizedLogLine key={i} log={log} />
            ))}

            {lastResult?.surfaces && <ScriptSurfaces surfaces={lastResult.surfaces} />}
            {lastResult && hasValue && (
              <div className="text-muted-foreground mt-1 pt-1 border-t border-border/50">
                <span className="opacity-60">{t('scriptPanel.output.returnLabel')} </span>
                <span className="text-foreground">
                  {typeof lastResult.value === 'object'
                    ? JSON.stringify(lastResult.value, null, 2)
                    : String(lastResult.value)}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Render a single log entry with appropriate icon and color — memoized */
const MemoizedLogLine = memo(function LogLine({ log }: { log: LogEntry }) {
  const formatted = useMemo(() => formatLogArgs(log.args), [log.args]);

  switch (log.level) {
    case 'error':
      return (
        <div className="flex items-start gap-1.5 text-destructive">
          <AlertCircle className="h-3 w-3 mt-0.5 shrink-0" />
          <span className="whitespace-pre-wrap break-all">{formatted}</span>
        </div>
      );
    case 'warn':
      return (
        <div className="flex items-start gap-1.5 text-warn">
          <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
          <span className="whitespace-pre-wrap break-all">{formatted}</span>
        </div>
      );
    case 'info':
      return (
        <div className="flex items-start gap-1.5 text-info">
          <Info className="h-3 w-3 mt-0.5 shrink-0" />
          <span className="whitespace-pre-wrap break-all">{formatted}</span>
        </div>
      );
    default:
      return (
        <div className="flex items-start gap-1.5">
          <span className="whitespace-pre-wrap break-all">{formatted}</span>
        </div>
      );
  }
});
