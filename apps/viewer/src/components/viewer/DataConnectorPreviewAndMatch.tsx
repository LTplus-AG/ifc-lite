/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CSV preview table, entity-matching configuration, and import progress/result
 * status banners split out of `DataConnector.tsx`.
 */

import { Check, Eye, Link2 } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { localeCount, useTranslation } from '@/i18n';
import type { ImportProgress, ImportStats } from '@ifc-lite/mutations';
import type { CsvColumn, MatchStats, MatchType } from './data-connector-helpers';

interface DataConnectorPreviewAndMatchProps {
  csvColumns: CsvColumn[];
  previewData: string[][];
  parsedRowCount: number;
  matchType: MatchType;
  matchColumn: string;
  matchPset: string;
  matchProp: string;
  onMatchTypeChange: (next: MatchType) => void;
  onMatchColumnChange: (next: string) => void;
  onMatchPsetChange: (next: string) => void;
  onMatchPropChange: (next: string) => void;
}

export function DataConnectorPreviewAndMatch({
  csvColumns,
  previewData,
  parsedRowCount,
  matchType,
  matchColumn,
  matchPset,
  matchProp,
  onMatchTypeChange,
  onMatchColumnChange,
  onMatchPsetChange,
  onMatchPropChange,
}: DataConnectorPreviewAndMatchProps) {
  const { t, locale } = useTranslation();

  return (
    <>
      <Separator />

      {/* CSV Preview */}
      <div className="space-y-2">
        <Label className="text-sm font-medium">{t('dataConnector.dataPreviewLabel')}</Label>
        <ScrollArea className="h-32 border rounded-md">
          <Table>
            <TableHeader>
              <TableRow>
                {csvColumns.map((col) => (
                  <TableHead key={col.name} className="text-xs whitespace-nowrap">
                    {col.name}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {previewData.map((row, rowIdx) => (
                <TableRow key={rowIdx}>
                  {row.map((cell, cellIdx) => (
                    <TableCell key={cellIdx} className="text-xs py-1">
                      {cell || '\u2014'}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ScrollArea>
        <p className="text-xs text-muted-foreground">
          {parsedRowCount > 0
            ? t('dataConnector.rowsParsedCount', localeCount(locale, parsedRowCount))
            : t('dataConnector.sampleRowsCount', localeCount(locale, csvColumns[0]?.sampleValues.length || 0))}
        </p>
      </div>

      <Separator />

      {/* Matching Configuration */}
      <div className="space-y-4">
        <Label className="text-sm font-medium flex items-center gap-2">
          <Link2 className="h-4 w-4" />
          {t('dataConnector.entityMatchingLabel')}
        </Label>

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">{t('dataConnector.matchByLabel')}</Label>
            <Select value={matchType} onValueChange={(v) => onMatchTypeChange(v as MatchType)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="globalId">{t('dataConnector.matchTypeGlobalId')}</SelectItem>
                <SelectItem value="expressId">{t('dataConnector.matchTypeExpressId')}</SelectItem>
                <SelectItem value="name">{t('dataConnector.matchTypeEntityName')}</SelectItem>
                <SelectItem value="tag">{t('tableChanges.matchTypeTag')}</SelectItem>
                <SelectItem value="property">{t('dataConnector.matchTypePropertyValue')}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">{t('dataConnector.csvColumnLabel')}</Label>
            <Select value={matchColumn} onValueChange={onMatchColumnChange}>
              <SelectTrigger>
                <SelectValue placeholder={t('dataConnector.selectColumnPlaceholder')} />
              </SelectTrigger>
              <SelectContent>
                {csvColumns.map((col) => (
                  <SelectItem key={col.name} value={col.name}>
                    {col.name}
                    {col.sampleValues[0] && (
                      <span className="ml-2 text-muted-foreground">
                        {t('dataConnector.columnSampleHint', { sample: col.sampleValues[0].slice(0, 20) })}
                      </span>
                    )}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {matchType === 'property' && (
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">{t('dataConnector.propertySetFieldLabel')}</Label>
              <Input
                value={matchPset}
                aria-label={t('dataConnector.propertySetFieldLabel')}
                onChange={(e) => onMatchPsetChange(e.target.value)}
                placeholder={t('dataConnector.propertySetPlaceholder')}
              />
            </div>
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">{t('dataConnector.propertyNameFieldLabel')}</Label>
              <Input
                value={matchProp}
                aria-label={t('dataConnector.propertyNameFieldLabel')}
                onChange={(e) => onMatchPropChange(e.target.value)}
                placeholder={t('dataConnector.propertyNamePlaceholder')}
              />
            </div>
          </div>
        )}
      </div>
    </>
  );
}

interface DataConnectorStatusAlertsProps {
  matchStats: MatchStats | null;
  importProgress: ImportProgress | null;
  importStats: ImportStats | null;
}

export function DataConnectorStatusAlerts({
  matchStats,
  importProgress,
  importStats,
}: DataConnectorStatusAlertsProps) {
  const { t, locale } = useTranslation();

  return (
    <>
      {/* Match Results */}
      {matchStats && (
        <Alert>
          <Eye className="h-4 w-4" />
          <AlertTitle>{t('dataConnector.matchResultsTitle')}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <Badge variant="default">{t('dataConnector.matchedCount', localeCount(locale, matchStats.matched))}</Badge>
            <Badge variant="secondary">{t('dataConnector.unmatchedCount', localeCount(locale, matchStats.unmatched))}</Badge>
            <Badge variant="outline">{t('dataConnector.highConfidenceCount', localeCount(locale, matchStats.highConfidence))}</Badge>
            {matchStats.multiMatch > 0 && (
              <Badge variant="destructive">{t('dataConnector.multiMatchCount', localeCount(locale, matchStats.multiMatch))}</Badge>
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Live Import Progress */}
      {importProgress && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span className="flex items-center gap-2">
              <Spinner size="md" />
              {importProgress.phase === 'parsing' && t('dataConnector.phaseParsing')}
              {importProgress.phase === 'matching' && t('dataConnector.phaseMatching')}
              {importProgress.phase === 'applying' && t('dataConnector.phaseApplying')}
            </span>
            <span className="tabular-nums">
              {t('dataConnector.matchedCount', localeCount(locale, importProgress.matchedRows))}
              {importProgress.mutationsCreated > 0 &&
                t('dataConnector.writtenSuffix', localeCount(locale, importProgress.mutationsCreated))}
            </span>
          </div>
          <Progress value={importProgress.percent * 100} />
        </div>
      )}

      {/* Import Stats */}
      {importStats && (
        <Alert variant={importStats.errors.length === 0 ? 'default' : 'destructive'}>
          <Check className="h-4 w-4" />
          <AlertTitle>{t('dataConnector.importCompleteTitle')}</AlertTitle>
          <AlertDescription>
            <div className="flex flex-wrap items-center gap-2 mt-1">
              <Badge variant="default">
                {t('dataConnector.propertiesUpdatedCount', localeCount(locale, importStats.mutationsCreated))}
              </Badge>
              <Badge variant="secondary">{t('dataConnector.rowsMatchedCount', localeCount(locale, importStats.matchedRows))}</Badge>
              <Badge variant="outline">{t('dataConnector.rowsUnmatchedCount', localeCount(locale, importStats.unmatchedRows))}</Badge>
            </div>
            {importStats.warnings.length > 0 && (
              <div className="mt-2 text-xs text-warn">
                {t('dataConnector.warningsCount', localeCount(locale, importStats.warnings.length))}
              </div>
            )}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}
