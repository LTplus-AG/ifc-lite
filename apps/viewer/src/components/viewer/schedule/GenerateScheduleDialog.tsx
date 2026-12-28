/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GenerateScheduleDialog — spawn an IFC 4D schedule from the model's spatial
 * hierarchy in a few clicks.
 *
 * Progressive disclosure: the primary flow (strategy / start / duration /
 * order) is always visible; lag, schedule name, PredefinedType, and the
 * link-sequence / skip-empty toggles hide behind "Advanced".
 *
 * Writes the generated schedule into the viewer store via `setScheduleData`,
 * which is the same path the 4D Gantt and playback loop already read from.
 */

import { useMemo, useState, useCallback, type ReactNode } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { CalendarPlus, Layers, Building2, Ruler, AlertTriangle } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useTranslation } from '@/i18n';
import { styleInterpolatedValues } from '@/i18n/richInterpolate';
import { useViewerStore } from '@/store';
import { rememberSchedule, replacesOtherSchedule } from '@/store/slices/pending-outside-view';
import { resolveScheduleSourceModelId } from '@/store/slices/schedule-edit-helpers';
import { useIfc } from '@/hooks/useIfc';
import {
  generateScheduleFromSpatialHierarchy,
  canGenerateScheduleFrom,
  defaultStartDate,
  resolveActiveDataStore,
  DEFAULT_OPTIONS,
  type GenerateScheduleOptions,
  type GenerateOrder,
} from './generate-schedule';
import { generatedExtraction } from '@/lib/schedule/generated-extraction';
import { discardScheduleQuestion, logGeneratedScheduleDebug } from './schedule-utils';
import { formatLocaleDate } from '@/i18n/intlFormat';
import { HeightStrategyPanel } from './HeightStrategyPanel';
import { GenerateAdvancedPanel } from './GenerateAdvancedPanel';
import { ScheduleSummaryLine } from './ScheduleSummaryLine';
import { useScheduleGeometryAvailability, useScheduleGeometryContext } from './useScheduleGeometryContext';

interface GenerateScheduleDialogProps {
  open: boolean;
  onOpenChange: (next: boolean) => void;
}

export function GenerateScheduleDialog({ open, onOpenChange }: GenerateScheduleDialogProps) {
  const { t, locale } = useTranslation();
  const { ifcDataStore, models, activeModelId } = useIfc();
  const commitGeneratedSchedule = useViewerStore(s => s.commitGeneratedSchedule);
  const { confirmDialog } = useDialogs();
  const mutationViews = useViewerStore(s => s.mutationViews);
  const mutationVersion = useViewerStore(s => s.mutationVersion);
  const setGanttPanelVisible = useViewerStore(s => s.setGanttPanelVisible);
  const setAnimationEnabled = useViewerStore(s => s.setAnimationEnabled);

  // Resolve the store to read from in federation-aware order. See
  // `resolveActiveDataStore` in GanttPanel for the shared rationale.
  const activeStore = resolveActiveDataStore(ifcDataStore, activeModelId, models);
  const sourceModel = [...models.values()].find((model) => model.ifcDataStore === activeStore);
  const mutationView = sourceModel ? mutationViews.get(sourceModel.id) : undefined;

  // Check geometry availability in O(1); collect stored height rows only when
  // the dialog is open and the `IfcElement` (Height) strategy is active.
  const geometryAvailability = useScheduleGeometryAvailability(models, activeModelId, open);
  const hasSpatial = open && canGenerateScheduleFrom(activeStore, null, mutationView);
  const hasGeometry = geometryAvailability.hasGeometry;
  const canGenerate = hasSpatial || hasGeometry;

  const geometryOnly = !hasSpatial && hasGeometry;
  const freshOptions = (): GenerateScheduleOptions => ({
    ...DEFAULT_OPTIONS,
    startDate: defaultStartDate(),
    scheduleName: '',
    strategy: geometryOnly ? 'IfcElement' : DEFAULT_OPTIONS.strategy,
  });
  const [options, setOptions] = useState(freshOptions);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Standalone IfcWorkPlan — see `buildWorkPlanInfo`'s doc comment for why
  // it's kept out of `GenerateScheduleOptions` and composed in here instead.
  const [createWorkPlan, setCreateWorkPlan] = useState(false);
  const [workPlanName, setWorkPlanName] = useState('');

  // Compute today's date on each open, including long-running sessions.
  if (useChanged([open]) && open) {
    setOptions(freshOptions());
    setAdvancedOpen(false);
    setSubmitting(false);
    setCreateWorkPlan(false);
    setWorkPlanName('');
  } else if (open && geometryOnly && options.strategy !== 'IfcElement') {
    // The geometry-only strategy is the only one that can produce a preview.
    setOptions({ ...options, strategy: 'IfcElement' });
  }

  const wantHeightRows = open && (options.strategy === 'IfcElement' || geometryOnly);
  const modelContext = useScheduleGeometryContext(models, activeModelId, wantHeightRows);

  // Live preview is cheap enough to run on every option change without debouncing.
  const defaultScheduleName = t('schedule.generateAdvanced.scheduleNamePlaceholder');
  const effectiveOptions = useMemo(() => ({ ...options, scheduleName: options.scheduleName.trim() || defaultScheduleName }), [options, defaultScheduleName]);
  const preview = useMemo(() => {
    if (!open || !canGenerate) return null;
    return generateScheduleFromSpatialHierarchy(activeStore, effectiveOptions, modelContext, mutationView);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mutationVersion is the change key for edits made in place inside the same mutationView
  }, [open, activeStore, canGenerate, modelContext, effectiveOptions, mutationView, mutationVersion]);

  const canSubmit = !!preview && !preview.empty && preview.groupCount > 0 && !submitting;
  const handleChange = useCallback(<K extends keyof GenerateScheduleOptions>(
    key: K,
    value: GenerateScheduleOptions[K],
  ) => {
    setOptions(prev => ({ ...prev, [key]: value }));
  }, []);

  const handleGenerate = useCallback(async () => {
    if (!preview || preview.empty) return;
    // The new schedule would replace the unsaved one of another model (#14946).
    const target = resolveScheduleSourceModelId(models, activeModelId, '__legacy__');
    const unchanged = rememberSchedule(useViewerStore.getState);
    if (replacesOtherSchedule(useViewerStore.getState(), target) && !await confirmDialog(discardScheduleQuestion(t))) return;
    setSubmitting(true);

    // Compose in the optional standalone IfcWorkPlan. A new object, not a
    // mutation of `preview.extraction` — that object is `useMemo`-cached
    // and reused across renders until `options` changes, so mutating it
    // in place would leak the plan into a later preview that didn't ask
    // for one.
    const extraction = generatedExtraction(preview.extraction,
      createWorkPlan ? workPlanName.trim() || t('schedule.generateAdvanced.workPlanNamePlaceholder') : null);

    logGeneratedScheduleDebug(extraction, effectiveOptions);

    // rAF gives the button time to paint its pressed state before we swap
    // the Gantt rows; cheap-but-visible feedback.
    requestAnimationFrame(() => {
      setSubmitting(false);
      if (!unchanged()) { toast.error(t('schedule.toolbar.changedMeanwhile')); return; }
      // Attribute the generated schedule to the currently-active model.
      // Legacy single-model sessions fall back to '__legacy__' so the
      // dirty flag still pairs with the viewer's model identity.
      commitGeneratedSchedule(extraction, target);
      setGanttPanelVisible(true);
      setAnimationEnabled(true);
      onOpenChange(false);
    });
  }, [preview, effectiveOptions, createWorkPlan, workPlanName, t, commitGeneratedSchedule, setGanttPanelVisible, setAnimationEnabled, onOpenChange, activeModelId, models, confirmDialog]);

  // Only read in the `preview && !preview.empty` branch below; computed
  // here (not memoized — cheap string ops) so the JSX itself stays a
  // single `styleInterpolatedValues` call per line instead of an IIFE.
  const firstTaskName = preview?.extraction.tasks[0]?.name ?? '';
  const lastTaskName = preview?.extraction.tasks.at(-1)?.name ?? '';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarPlus className="h-5 w-5 text-primary" />
            {t('schedule.generateDialog.title')}
          </DialogTitle>
          <DialogDescription>
            {t('schedule.generateDialog.description')}
          </DialogDescription>
        </DialogHeader>

        {!canGenerate ? (
          <div className="flex items-start gap-3 rounded-md border border-warn-border bg-warn-surface p-3 text-sm">
            <AlertTriangle className="h-5 w-5 text-warn shrink-0 mt-0.5" />
            <div>
              <p className="font-medium text-foreground">{t('schedule.generateDialog.nothingToGroupByTitle')}</p>
              <p className="text-muted-foreground">
                {geometryAvailability.unavailableReason ?? t('schedule.generateDialog.nothingToGroupByDescription')}
              </p>
            </div>
          </div>
        ) : (
          <div className="grid gap-4">
            {/* Strategy — three tiles. Height is the rescue for models with
                broken spatial hierarchies; sub-options reveal only when it's
                active, keeping the dialog uncluttered for the common case. */}
            <div className="grid gap-2">
              <Label>{t('schedule.generateDialog.groupByLabel')}</Label>
              <div className="grid grid-cols-3 gap-2">
                <StrategyChoice
                  icon={<Layers className="h-4 w-4" />}
                  label={t('common.storey')}
                  description={t('schedule.generateDialog.strategyStoreyDescription')}
                  active={options.strategy === 'IfcBuildingStorey'}
                  disabled={!hasSpatial}
                  onSelect={() => handleChange('strategy', 'IfcBuildingStorey')}
                />
                <StrategyChoice
                  icon={<Building2 className="h-4 w-4" />}
                  label={t('schedule.generateDialog.strategyBuilding')}
                  description={t('schedule.generateDialog.strategyBuildingDescription')}
                  active={options.strategy === 'IfcBuilding'}
                  disabled={!hasSpatial}
                  onSelect={() => handleChange('strategy', 'IfcBuilding')}
                />
                <StrategyChoice
                  icon={<Ruler className="h-4 w-4" />}
                  label={t('common.height')}
                  description={t('schedule.generateDialog.strategyHeightDescription')}
                  active={options.strategy === 'IfcElement'}
                  disabled={!hasGeometry}
                  disabledTitle={geometryAvailability.unavailableReason}
                  onSelect={() => handleChange('strategy', 'IfcElement')}
                />
              </div>
              {options.strategy !== 'IfcElement' && !hasSpatial && (
                <p className="text-2xs text-muted-foreground">
                  {t('schedule.generateDialog.spatialHierarchyMissing')}
                </p>
              )}
              {geometryAvailability.unavailableReason && (
                <p className="text-2xs text-muted-foreground">{geometryAvailability.unavailableReason}</p>
              )}
            </div>

            {/* Height sub-panel — only when the IfcElement strategy is active.
                Reads as "settings for the selected group-by". */}
            {options.strategy === 'IfcElement' && (
              <HeightStrategyPanel
                heightTolerance={options.heightTolerance}
                elementZSubgroup={options.elementZSubgroup}
                onHeightToleranceChange={(n) => handleChange('heightTolerance', n)}
                onSubgroupChange={(s) => handleChange('elementZSubgroup', s)}
              />
            )}

            {/* Primary fields */}
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="gen-start">{t('schedule.generateDialog.startDateLabel')}</Label>
                <Input
                  id="gen-start"
                  type="datetime-local"
                  value={options.startDate.replace(/:\d{2}$/, '')}
                  onChange={(e) => {
                    const v = e.target.value;
                    handleChange('startDate', v ? `${v}:00` : DEFAULT_OPTIONS.startDate);
                  }}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="gen-duration">{t('schedule.generateDialog.daysPerGroupLabel')}</Label>
                <Input
                  id="gen-duration"
                  type="number"
                  min={0.5}
                  step={0.5}
                  value={options.daysPerGroup}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    handleChange('daysPerGroup', Number.isFinite(v) && v > 0 ? v : 1);
                  }}
                />
              </div>
            </div>

            {/* Order */}
            <div className="grid gap-2">
              <Label>{t('schedule.generateDialog.orderLabel')}</Label>
              <div className="grid grid-cols-2 gap-2">
                <StrategyChoice
                  icon={<span className="text-xs font-semibold">↑</span>}
                  label={t('schedule.generateDialog.orderBottomUp')}
                  description={t('schedule.generateDialog.orderBottomUpDescription')}
                  active={options.order === 'bottom-up'}
                  onSelect={() => handleChange('order', 'bottom-up' satisfies GenerateOrder)}
                />
                <StrategyChoice
                  icon={<span className="text-xs font-semibold">↓</span>}
                  label={t('schedule.generateDialog.orderTopDown')}
                  description={t('schedule.generateDialog.orderTopDownDescription')}
                  active={options.order === 'top-down'}
                  onSelect={() => handleChange('order', 'top-down' satisfies GenerateOrder)}
                />
              </div>
            </div>

            <GenerateAdvancedPanel
              open={advancedOpen}
              onOpenChange={setAdvancedOpen}
              strategy={options.strategy}
              lagDays={options.lagDays}
              predefinedType={options.predefinedType}
              scheduleName={options.scheduleName}
              linkSequences={options.linkSequences}
              skipEmptyGroups={options.skipEmptyGroups}
              onChange={handleChange}
              createWorkPlan={createWorkPlan}
              onCreateWorkPlanChange={setCreateWorkPlan}
              workPlanName={workPlanName}
              onWorkPlanNameChange={setWorkPlanName}
            />

            {/* Live summary */}
            <div className="rounded-md bg-muted/30 p-3 text-sm">
              {preview && !preview.empty ? (
                <div className="grid gap-1">
                  <div className="flex items-baseline justify-between">
                    <span className="font-medium">{t('schedule.generateDialog.summaryHeading')}</span>
                    <span className="text-xs text-muted-foreground">{t('schedule.generateDialog.generatedLocally')}</span>
                  </div>
                  <ScheduleSummaryLine
                    groupCount={preview.groupCount}
                    productCount={preview.productCount}
                    date={formatLocaleDate(locale, new Date(preview.finishDate), { year: 'numeric', month: 'short', day: 'numeric' })}
                  />
                  {preview.groupCount > 0 && (
                    <p className="text-xs text-muted-foreground">
                      {styleInterpolatedValues(t, preview.groupCount > 1
                        ? 'schedule.generateDialog.taskRangeMultiple' : 'schedule.generateDialog.taskRangeSingle', [
                        ['first', <span key="first" className="font-medium">{firstTaskName}</span>],
                        ...(preview.groupCount > 1 ? [['last',
                          <span key="last" className="font-medium">{lastTaskName}</span>] as const] : []),
                      ])}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-muted-foreground">
                  {t(preview?.datesOutOfRange ? 'schedule.generateDialog.datesOutOfRange' : 'schedule.generateDialog.noGroupsMatch')}
                </p>
              )}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button onClick={handleGenerate} disabled={!canSubmit}>
            {submitting ? <Spinner size="md" className="mr-2" /> : <CalendarPlus className="h-4 w-4 mr-2" />}
            {t('schedule.generateDialog.title')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface StrategyChoiceProps {
  icon: ReactNode;
  label: string;
  description: string;
  active: boolean;
  /** When true the tile is unavailable (greyed out, not clickable). */
  disabled?: boolean;
  disabledTitle?: string;
  onSelect: () => void;
}

function StrategyChoice({ icon, label, description, active, disabled, disabledTitle, onSelect }: StrategyChoiceProps) {
  const { t } = useTranslation();
  const base = 'h-auto w-full items-start justify-start gap-2 rounded-md border p-2.5 text-left font-normal whitespace-normal transition-colors';
  const state = active
    ? 'border-primary bg-primary/5 text-foreground hover:bg-primary/5'
    : disabled
    ? 'border-dashed border-input/60 bg-muted/20 text-muted-foreground hover:bg-muted/20 disabled:pointer-events-auto disabled:cursor-not-allowed disabled:opacity-60'
    : 'border-input text-foreground hover:bg-muted/40';
  return (
    <Button
      variant="ghost"
      type="button"
      onClick={disabled ? undefined : onSelect}
      className={`${base} ${state}`}
      aria-pressed={active}
      disabled={disabled}
      title={disabled ? (disabledTitle ?? t('schedule.generateDialog.notAvailableForModel')) : undefined}
    >
      <span className={'mt-0.5 shrink-0 ' + (active ? 'text-primary' : 'text-muted-foreground')}>{icon}</span>
      <span className="grid gap-0.5">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-xs text-muted-foreground">{description}</span>
      </span>
    </Button>
  );
}
