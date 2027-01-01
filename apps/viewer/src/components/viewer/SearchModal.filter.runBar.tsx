/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Run bar (rule summary, progress, limit badge, timing, Create List,
 * Isolate in 3D, Export menu, Run/Cancel) for `SearchModalFilter`.
 */

import { Play, Download, ListPlus, Equal } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { RuleSummary } from './SearchModal.filter.ruleSummary';

export interface FilterRunBarProps {
  ruleCount: number;
  groupCount: number;
  combinator: 'AND' | 'OR';
  limit: number;
  running: boolean;
  canRun: boolean;
  progress: { scanned: number; total: number } | null;
  limitHit: number | null;
  result: { runMs: number; rows: unknown[][] } | null;
  /** The rules changed after this result was run. */
  outdated: boolean;
  onCreateList: () => void;
  onIsolateResult: () => void;
  onExport: (format: 'csv' | 'json') => void;
  onRun: () => void;
  onCancel: () => void;
}

export function FilterRunBar({
  ruleCount,
  groupCount,
  combinator,
  limit,
  running,
  canRun,
  progress,
  limitHit,
  result,
  outdated,
  onCreateList,
  onIsolateResult,
  onExport,
  onRun,
  onCancel,
}: FilterRunBarProps) {
  const { t } = useTranslation();
  // Without rows for these rules, each of these actions runs the filter first.
  const canUse = !running && (result && !outdated ? result.rows.length > 0 : canRun);

  return (
    <div className="flex items-center gap-2 border-b px-3 py-2 text-2xs">
      <RuleSummary
        ruleCount={ruleCount}
        groupCount={groupCount}
        combinator={combinator}
        limit={limit}
      />

      {progress && progress.total > 0 && (
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="relative h-1.5 w-32 overflow-hidden rounded bg-border">
            <span
              className="absolute left-0 top-0 h-full bg-primary transition-[width] duration-100"
              style={{
                width: `${Math.min(100, Math.round((progress.scanned / progress.total) * 100))}%`,
              }}
            />
          </span>
          <span className="font-mono">
            {progress.scanned.toLocaleString()} / {progress.total.toLocaleString()}
          </span>
        </span>
      )}
      {progress && progress.total <= 0 && (
        <span className="font-mono text-muted-foreground">
          {t('searchModal.filterRun.scannedCount', { count: progress.scanned.toLocaleString() })}
        </span>
      )}

      {!running && limitHit !== null && (
        <span
          className="rounded bg-muted px-1.5 py-0.5 text-2xs font-semibold text-foreground"
          title={t('searchModal.filterRun.limitedToTitle')}
        >
          {t('searchModal.filterRun.limitedToBadge', { limit: limitHit.toLocaleString() })}
        </span>
      )}

      {result && !running && (
        <span className="text-muted-foreground">
          {outdated ? t('searchModal.filterRun.outdated') : t('searchModal.filterRun.timingSummary', {
            runMs: result.runMs,
            rows: result.rows.length.toLocaleString(),
          })}
        </span>
      )}

      <div className="ml-auto flex items-center gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          disabled={!canUse}
          onClick={onCreateList}
          className="h-7 gap-1 text-xs"
          title={t('searchModal.filterRun.createListTitle')}
        >
          <ListPlus className="h-3 w-3" /> {t('searchModal.filterRun.createListLabel')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!canUse}
          onClick={onIsolateResult}
          className="h-7 gap-1 text-xs"
          title={t('searchModal.filterRun.isolateTitle')}
        >
          <Equal className="h-3 w-3" /> {t('searchModal.filterRun.isolateLabel')}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              disabled={!canUse}
              className="h-7 gap-1 text-xs"
              title={t('searchModal.filterRun.exportTitle')}
            >
              <Download className="h-3 w-3" /> {t('searchModal.filterRun.exportLabel')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onExport('csv')}>
              {t('searchModal.filterRun.downloadCsv')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onExport('json')}>
              {t('searchModal.filterRun.downloadJson')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {running ? (
          <Button
            variant="outline"
            size="sm"
            onClick={onCancel}
            className="h-7 gap-1 text-xs"
          >
            {t('common.cancel')}
          </Button>
        ) : (
          <Button
            variant="default"
            size="sm"
            onClick={onRun}
            disabled={!canRun}
            className="h-7 gap-1 text-xs"
            title={t(canRun ? 'searchModal.filterRun.runTitleReady' : 'searchModal.filterRun.runTitleDisabled')}
          >
            <Play className="h-3 w-3" />
            {t('common.run')}
          </Button>
        )}
      </div>
    </div>
  );
}
