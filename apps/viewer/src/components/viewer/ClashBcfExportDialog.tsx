/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Export to BCF" dialog for clash results.
 *
 * The headline requirement (see docs/architecture/clash-detection.md §6) is
 * a *manageable* BCF: 1,000 clashes must never become 1,000 topics. This dialog
 * puts that control in the user's hands — choose how clashes collapse into
 * topics, filter by severity, cap the count, pick the initial status, and
 * optionally embed a rendered snapshot per topic — with a live readout of
 * exactly how many topics the current settings will produce *before* exporting.
 */

import { useCallback, useId, useMemo, useState } from 'react';
import { Download, Crosshair, ArrowRight, Camera, Layers } from 'lucide-react';
import { SEVERITY, SEVERITY_ORDER } from '@/components/viewer/clash/severity';
import { PlainButton } from '@/components/ui/plain-button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { useExportDialogOpenGuard } from '@/hooks/useExportDialogOpenGuard';
import { useClash, type ClashBcfConfig, type ClashBcfGroupBy } from '@/hooks/useClash';
import { summarizeClashes, type ClashSeverity } from '@ifc-lite/clash';
import { ScopeControl, type ResultScope } from '@/components/viewer/result/ScopeControl';
import { recordActivity } from '@/lib/activity/activity-journal';

/** The findings each scope names, pinned when the dialog opened (#6925). */
export interface ClashBcfScopeIds {
  selected: ReadonlySet<string>;
  filtered: ReadonlySet<string>;
}

interface ClashBcfExportDialogProps {
  /** Opened from the Clash export split button (#5834). */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: ResultScope;
  onScopeChange: (scope: ResultScope) => void;
  scopeIds: ClashBcfScopeIds;
}

const GROUPINGS: { key: ClashBcfGroupBy; labelKey: TranslationKey; hintKey: TranslationKey }[] = [
  { key: 'cluster', labelKey: 'clashTools.bcfExport.groupCluster', hintKey: 'clashTools.bcfExport.groupClusterHint' },
  { key: 'rule', labelKey: 'clashTools.bcfExport.groupRule', hintKey: 'clashTools.bcfExport.groupRuleHint' },
  { key: 'typePair', labelKey: 'clashTools.bcfExport.groupTypePair', hintKey: 'clashTools.bcfExport.groupTypePairHint' },
  { key: 'element', labelKey: 'clashTools.bcfExport.groupElement', hintKey: 'clashTools.bcfExport.groupElementHint' },
];

const DEFAULT_CONFIG: ClashBcfConfig = {
  groupBy: 'cluster',
  severities: [...SEVERITY_ORDER],
  includeSnapshots: false,
  maxTopics: 500,
};

export function ClashBcfExportDialog({ open, onOpenChange: setOpen, scope, onScopeChange, scopeIds }: ClashBcfExportDialogProps) {
  const { t } = useTranslation();
  const maxTopicsId = useId();
  const { result, exportBcf, bcfPreview } = useClash();

  const [settings, setConfig] = useState<ClashBcfConfig>(DEFAULT_CONFIG);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  // The scope narrows which findings become topics; `all` exports every clash, as before.
  const clashIds = scope === 'all' ? undefined : scopeIds[scope];
  const config = useMemo<ClashBcfConfig>(() => (clashIds ? { ...settings, clashIds } : settings), [settings, clashIds]);
  const bySeverity = useMemo(
    () => (result && clashIds ? summarizeClashes(result.clashes.filter((clash) => clashIds.has(clash.id))) : result?.summary)?.bySeverity,
    [result, clashIds],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- bcfPreview is stable and reads the clash result from the store, so a new run must recount the topics
  const preview = useMemo(() => bcfPreview(config), [bcfPreview, config, result]);

  const toggleSeverity = useCallback((sev: ClashSeverity) => {
    setConfig((prev) => {
      const has = prev.severities.includes(sev);
      const severities = has ? prev.severities.filter((s) => s !== sev) : [...prev.severities, sev];
      return { ...prev, severities };
    });
  }, []);

  const grouping = GROUPINGS.find((g) => g.key === config.groupBy) ?? GROUPINGS[0];
  const canExport = preview.topics > 0 && !exporting;

  const handleExport = useCallback(async () => {
    setExporting(true);
    setProgress(config.includeSnapshots ? { done: 0, total: preview.topics } : null);
    try {
      // Outside ExportDialogShell, so it records itself in the activity tray (#6925).
      await recordActivity(
        { kind: 'export', title: 'activityTray.job.export', subject: t('clashTools.bcfExport.dialogTitle') },
        () => exportBcf(config, (done, total) => setProgress({ done, total })),
      );
      toast.success(t('clashTools.bcfExport.exportSuccessToast', { count: preview.topics }));
      setOpen(false);
    } catch (err) {
      console.error('[clash] BCF export failed', err);
      toast.error(t('clashTools.bcfExport.exportFailedToast', { reason: err instanceof Error ? err.message : 'unknown error' }));
    } finally {
      setExporting(false);
      setProgress(null);
    }
  }, [config, exportBcf, preview.topics, setOpen, t]);

  // The snapshot loop drives the live renderer (camera + isolation), and there's
  // no UI to resume into if the dialog vanishes mid-export.
  const handleOpenChange = useExportDialogOpenGuard({ busy: exporting, setOpen });

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent scrollBody className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Crosshair className="h-4 w-4" />
            {t('clashTools.bcfExport.dialogTitle')}
          </DialogTitle>
          <DialogDescription>
            {t('clashTools.bcfExport.dialogDescription')}
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="grid auto-rows-max grid-cols-1 gap-4 py-1 pr-1">
          {/* Which findings: pinned at open, so a later filter change cannot alter this export. */}
          <ScopeControl
            value={scope}
            onValueChange={onScopeChange}
            counts={{ selected: scopeIds.selected.size, filtered: scopeIds.filtered.size, all: result?.clashes.length ?? 0 }}
          />

          {/* Grouping */}
          <div className="space-y-1.5">
            <Label className="text-2xs uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
              <Layers className="h-3 w-3" /> {t('clashTools.bcfExport.groupByLabel')}
            </Label>
            <Select
              value={config.groupBy}
              onValueChange={(v) => setConfig((p) => ({ ...p, groupBy: v as ClashBcfGroupBy }))}
            >
              <SelectTrigger className="h-8">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {GROUPINGS.map((g) => (
                  <SelectItem key={g.key} value={g.key}>{t(g.labelKey)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground leading-snug">{t(grouping.hintKey)}</p>
          </div>

          {/* Severity filter */}
          <div className="space-y-1.5">
            <Label className="text-2xs uppercase tracking-wide text-muted-foreground">
              {t('clashTools.bcfExport.severitiesLabel')}
            </Label>
            <div className="flex flex-wrap gap-1.5">
              {SEVERITY_ORDER.map((key) => {
                const { labelKey, color } = SEVERITY[key];
                const on = config.severities.includes(key);
                const count = bySeverity?.[key] ?? 0;
                return (
                  <PlainButton
                    key={key}
                    aria-pressed={on}
                    onClick={() => toggleSeverity(key)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs',
                      on ? 'border-transparent text-foreground' : 'border-border text-muted-foreground opacity-60 hover:opacity-100',
                    )}
                    style={on ? { background: `${color}1f`, borderColor: `${color}66` } : undefined}
                  >
                    <span className="h-2 w-2 rounded-full" style={{ background: color }} />
                    {t(labelKey)}
                    <span className="tabular-nums opacity-70">{count}</span>
                  </PlainButton>
                );
              })}
            </div>
          </div>

          {/* Live preview — the hero readout */}
          <div className="flex items-center justify-center gap-4 rounded-lg border border-border bg-muted/30 px-4 py-3">
            <div className="text-center">
              <div className="text-2xl font-semibold tabular-nums leading-none">{preview.clashes}</div>
              <div className="mt-1 text-2xs uppercase tracking-wide text-muted-foreground">{t('clashTools.bcfExport.clashesLabel')}</div>
            </div>
            <ArrowRight className="h-4 w-4 text-muted-foreground shrink-0" />
            <div className="text-center">
              <div className="text-2xl font-semibold tabular-nums leading-none">{preview.topics}</div>
              <div className="mt-1 text-2xs uppercase tracking-wide text-muted-foreground">
                {t('clashTools.bcfExport.topicsLabel', { count: preview.topics })}
              </div>
            </div>
          </div>

          {/* Cap + status note */}
          <div className="space-y-1.5">
            <Label htmlFor={maxTopicsId} className="text-2xs uppercase tracking-wide text-muted-foreground">{t('clashTools.bcfExport.maxTopicsLabel')}</Label>
            <Input
              id={maxTopicsId}
              type="number"
              min={1}
              step={50}
              value={config.maxTopics}
              onChange={(e) => setConfig((p) => ({ ...p, maxTopics: Math.max(1, Number(e.target.value) || 1) }))}
              className="h-8 px-2.5 tabular-nums"
            />
            <p className="text-xs text-muted-foreground leading-snug">
              {t('clashTools.bcfExport.topicStatusNote')}
            </p>
          </div>

          {/* Snapshots */}
          <div className="flex items-start justify-between gap-3 rounded-md border border-border px-3 py-2.5">
            <div className="min-w-0">
              <Label className="flex items-center gap-1.5 text-sm">
                <Camera className="h-3.5 w-3.5" /> {t('clashTools.bcfExport.includeSnapshotsLabel')}
              </Label>
              <p className="mt-0.5 text-xs text-muted-foreground leading-snug">
                {t('clashTools.bcfExport.snapshotsHint')}
              </p>
            </div>
            <Switch
              checked={config.includeSnapshots}
              onCheckedChange={(v) => setConfig((p) => ({ ...p, includeSnapshots: v }))}
            />
          </div>
        </DialogBody>

        <DialogFooter className="items-center">
          {progress && (
            <span className="mr-auto text-xs text-muted-foreground tabular-nums">
              {t('clashTools.bcfExport.capturingSnapshotsProgress', { done: progress.done, total: progress.total })}
            </span>
          )}
          <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={exporting}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => void handleExport()} disabled={!canExport}>
            {exporting ? (
              <Spinner size="md" className="mr-1.5" />
            ) : (
              <Download className="h-4 w-4 mr-1.5" />
            )}
            {exporting ? t('common.exporting') : t('clashTools.bcfExport.exportButton', { count: preview.topics })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
