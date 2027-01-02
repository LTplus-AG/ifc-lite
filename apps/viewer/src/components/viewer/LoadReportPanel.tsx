/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * LoadReportPanel — per-model load report with actionable geometry warnings
 * (issue #3927).
 *
 * Presents EXISTING evidence only (`buildLoadReports` in `lib/loadReport.ts`,
 * the GeometryDiagnostics contract already captured on `FederatedModel`):
 * source/schema, load path, diagnostics, approximation settings, and
 * affected entities where the diagnostic contract supplies an identity. A
 * model whose diagnostics were never captured for its current load (a cache
 * hit, server render, GLB/IFCX) reads as "unavailable", never as clean; a
 * model with nothing diagnostic-worthy reads as a quiet "clean" line, not a
 * spurious warning. JSON export mirrors `idsExportService`'s pattern.
 */

import { useCallback, useId, useMemo } from 'react';
import { FileWarning, Download, Focus } from 'lucide-react';
import { PanelHeader } from '@/components/ui/panel-header';
import { PlainButton } from '@/components/ui/plain-button';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { focusLoadReportEntity } from '@/lib/load-report-focus';
import { buildLoadReports, downloadLoadReportJSON, DRAWN_TO_LINE_END, hasOmittedTypeRecords, type LoadReportAffectedEntity, type LoadReportSummary } from '@/lib/loadReport';
import { mixedProjectUnitMessages } from '@/lib/units/mixed-project-units';
import { cn } from '@/lib/utils';
import { useAssistantAction } from './assistant/AssistantAction';
import { formatAnalyticLength } from './properties/SweptDiskInspection';

interface LoadReportPanelProps {
  onClose?: () => void;
}

function statusLabel(report: LoadReportSummary): { labelKey: TranslationKey; className: string } {
  // A known type-geometry omission (#8341) or mixed project units (#14566) are an issue even without CSG diagnostics.
  if (!report.diagnosticsAvailable && !hasOmittedTypeRecords(report) && report.mixedProjectUnits.length === 0) {
    return { labelKey: 'loadReportPanel.status.unavailable', className: 'text-muted-foreground' };
  }
  if (report.isClean) {
    return { labelKey: 'loadReportPanel.status.clean', className: 'text-ok' };
  }
  return { labelKey: 'loadReportPanel.status.issuesFound', className: 'text-warn' };
}

function AffectedEntityRow({
  entity,
  onSelect,
}: {
  entity: LoadReportAffectedEntity;
  onSelect: (entity: LoadReportAffectedEntity) => void;
}) {
  const { t } = useTranslation();
  const unitDisplayOverrides = useViewerStore((s) => s.unitDisplayOverrides);
  const label = t('loadReportPanel.entitySummary', {
    productId: entity.productId,
    ifcType: entity.ifcType,
    csgFailures: entity.csgFailures,
    openings: entity.openings,
  });
  // Which allowance refused this product, its limit and demand (#9268).
  const refusalsId = useId();
  const refusals = entity.budgetRefusals?.length ? (
    <div id={refusalsId} className="pl-6 text-2xs text-muted-foreground">
      {entity.budgetRefusals.map((refusal) => {
        const line = refusal.budget === DRAWN_TO_LINE_END
          ? t('loadReportPanel.drawnShorterEntity', {
            drawn: formatAnalyticLength(refusal.limit / 1_000, unitDisplayOverrides),
            written: formatAnalyticLength(refusal.reached / 1_000, unitDisplayOverrides),
            sourceId: refusal.sourceId,
          })
          : t('loadReportPanel.budgetRefusal', refusal);
        return <span key={`${refusal.sourceId}:${refusal.budget}:${refusal.limit}:${refusal.reached}`} className="block truncate" title={line}>{line}</span>;
      })}
    </div>
  ) : null;
  if (!entity.renderable) {
    // No captured bbox: nothing to frame in 3D. Show the source identity
    // only, per the issue's boundary — never invent a selection target.
    return <div><div className="pl-2 text-2xs text-muted-foreground">{label}</div>{refusals}</div>;
  }
  return (
    <div>
      <PlainButton row
        onClick={() => onSelect(entity)}
        className="flex items-center gap-1.5 rounded pl-2 py-0.5 text-2xs hover:bg-accent"
        title={t('loadReportPanel.selectAndFrameTitle')}
        aria-describedby={refusals ? refusalsId : undefined}
      >
        <Focus className="h-3 w-3 shrink-0 text-muted-foreground" />
        <span className="truncate">{label}</span>
      </PlainButton>
      {refusals}
    </div>
  );
}

function ModelReportCard({
  report,
  onSelectEntity,
}: {
  report: LoadReportSummary;
  onSelectEntity: (modelId: string, entity: LoadReportAffectedEntity) => void;
}) {
  const { t } = useTranslation();
  const status = statusLabel(report);
  return (
    <div className="border-b p-3">
      <div className="flex items-center justify-between gap-2 @max-3xs/panel:flex-wrap">
        <span className="truncate text-sm font-medium">{report.name}</span>
        <span className={cn('shrink-0 text-2xs font-medium @max-3xs/panel:max-w-full', status.className)}>{t(status.labelKey)}</span>
      </div>
      <div className="mt-0.5 text-2xs text-muted-foreground">
        {[report.schemaVersion, report.loadFormat, report.loadPath].filter(Boolean).join(' · ')}
        {report.tessellationTier ? t('loadReportPanel.tierSuffix', { tier: report.tessellationTier }) : ''}
        {report.skipSmallCuts ? t('loadReportPanel.fastModeSuffix') : ''}
      </div>
      {(report.actions.length > 0 || hasOmittedTypeRecords(report) || report.mixedProjectUnits.length > 0 || report.drawnShorter.elements > 0) && (
        <ul className="mt-2 list-disc space-y-1 pl-4 text-2xs">
          {hasOmittedTypeRecords(report) && (
            <li>{t('loadReportPanel.omittedTypeRecords', { name: report.name, count: report.omittedTypeRecords ?? 0 })}</li>
          )}
          {mixedProjectUnitMessages(t, report.name, report.mixedProjectUnits).map((message) => <li key={message}>{message}</li>)}
          {report.drawnShorter.elements > 0 && (
            <li>
              {t('loadReportPanel.drawnShorter', { name: report.name, count: report.drawnShorter.elements })}
              {report.drawnShorter.unlisted > 0 && ` ${t('loadReportPanel.drawnShorterUnlisted', { count: report.drawnShorter.unlisted })}`}
            </li>
          )}
          {report.actions.map((action, i) => (
            // Actions are a fixed, stable-order list built from this report's
            // own counters — no reorderable/keyed identity beyond position.
            <li key={i}>{action}</li>
          ))}
        </ul>
      )}
      {report.affectedEntities.length > 0 && (
        <div className="mt-2">
          <div className="text-2xs uppercase tracking-wide text-muted-foreground">{t('loadReportPanel.affectedEntitiesLabel')}</div>
          {report.affectedEntities.map((entity) => (
            <AffectedEntityRow
              key={entity.productId}
              entity={entity}
              onSelect={(e) => onSelectEntity(report.modelId, e)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function LoadReportPanel({ onClose }: LoadReportPanelProps) {
  const assistantAction = useAssistantAction();
  const { t } = useTranslation();
  const models = useViewerStore((s) => s.models);

  const reports = useMemo(() => buildLoadReports(models), [models]);

  const handleSelectEntity = useCallback((modelId: string, entity: LoadReportAffectedEntity) => {
    focusLoadReportEntity(modelId, entity.productId);
  }, []);

  const handleExport = useCallback(() => downloadLoadReportJSON(reports), [reports]);

  return (
    <section aria-label={t('loadReportPanel.title')} className="flex h-full flex-col">
      <PanelHeader
        icon={<FileWarning className="text-warn" />}
        title={t('loadReportPanel.title')}
        actions={[
          { id: 'load-report-export', label: t('loadReportPanel.exportJsonTitle'), icon: <Download className="h-4 w-4" />,
            onSelect: handleExport, disabled: reports.length === 0 },
          assistantAction,
        ]}
        onClose={onClose}
      />
      <div className="flex-1 overflow-y-auto">
        {reports.length === 0 ? (
          <div className="p-3 text-xs text-muted-foreground">{t('loadReportPanel.noModelsLoaded')}</div>
        ) : (
          reports.map((report) => (
            <ModelReportCard key={report.modelId} report={report} onSelectEntity={handleSelectEntity} />
          ))
        )}
      </div>
    </section>
  );
}
