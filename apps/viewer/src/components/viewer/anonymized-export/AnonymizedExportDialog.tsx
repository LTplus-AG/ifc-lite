/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Export anonymized subset" dialog (#2934, "object isolator / obfuscator"):
 * pick a seed selection, expand it by relationship context, preview exactly
 * that subset isolated in 3D, then export it as a STEP file with every
 * project-identifying signal removed. See the plan doc and
 * `packages/export/src/anonymize-export.ts` for the export mechanics this
 * dialog is a thin, reviewable front end for.
 *
 * Reachable three ways (pattern: `ExportDialog.tsx`, `GLBExportDialog.tsx`):
 * the export toolbar dropdown (`trigger` prop, registered in
 * `toolbar/export-commands.ts`), the entity context menu, and the Command
 * Palette. Only ONE of the two mounted instances may answer to the store
 * flag, or both open together (#3309 review): the context menu sets
 * `anonymizedExportRequested`, and this component is ALSO
 * mounted trigger-less in `ViewerLayout.tsx`'s "Global Overlays" block (the
 * same host `FlavorDialog` uses) specifically to own that flag, so the
 * triggered instance ignores it — see the `trigger` prop doc below.
 *
 * The shared shell owns the guarded export lifecycle and result chrome. Its
 * split-preview layout keeps the live 3D viewport interactive while the left
 * panel displays controls. Both the toolbar trigger and the host store flag
 * open this same controlled shell.
 */

import type { ExportSurface } from '@/lib/analytics-export-events';
import { useCallback, useState } from 'react';
import { EyeOff, Download } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import type { RelatedEntityOptions } from '@ifc-lite/export';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { ExportDialogShell, type ExportDialogShellResult } from '../ExportDialogShell';
import { useViewerStore } from '@/store';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { useTranslation } from '@/i18n';
import { trackExportCompleted } from '@/lib/analytics';
import { toast } from '@/components/ui/toast';
import { ensureModelExportReady } from '@/services/desktop-export';
import { useAnonymizedExportSet } from './useAnonymizedExportSet';
import { usePreviewIsolation } from './usePreviewIsolation';
import { RelationTogglePanel } from './RelationTogglePanel';
import { RelatedEntityList } from './RelatedEntityList';
import { TypeCategoryBar } from './TypeCategoryBar';
import { anonymizedStem, runAnonymizedExport } from './anonymized-export-run';
import {
  AnonymizationOptionsPanel,
  coupleTogglesToRelations,
  coupleRelationsToToggles,
  DEFAULT_ANONYMIZE_TOGGLES,
  toAnonymizeOptions,
  type AnonymizeToggles,
} from './AnonymizationOptionsPanel';

/** Neutral default download stem; deliberately unrelated to the model's name. */
const DEFAULT_FILE_STEM = 'anonymized';

interface AnonymizedExportDialogProps {
  surface: ExportSurface;
  /**
   * Omit when mounting this as the trigger-less, always-open-able host (see
   * `ViewerLayout.tsx`'s "Global Overlays" — the context menu only flips
   * `anonymizedExportRequested`). Pass an element for the ribbon or palette
   * entry point when registering this as an
   * `ExportDialogCommand` (`toolbar/export-commands.ts`).
   */
  trigger?: React.ReactNode;
}

export function AnonymizedExportDialog({ surface, trigger }: AnonymizedExportDialogProps) {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  const [localOpen, setLocalOpen] = useState(false);
  // Only the trigger-less host instance (ViewerLayout's "Global Overlays")
  // responds to the store flag; a triggered instance (the export dropdown)
  // owns its own open state exclusively, otherwise both instances would open
  // together whenever the context menu or Command Palette sets the flag —
  // see the module docblock and the `trigger` prop doc above.
  const isHost = trigger === undefined;
  const anonymizedExportRequested = useViewerStore((s) => s.anonymizedExportRequested);
  const setAnonymizedExportRequested = useViewerStore((s) => s.setAnonymizedExportRequested);
  const unboundedStreaming = useViewerStore((s) => hasUnboundedStreamingModel(s.models));
  const open = localOpen || (isHost && anonymizedExportRequested && !unboundedStreaming);

  const setOpenState = useCallback((next: boolean) => {
    setLocalOpen(next);
    if (!next && isHost) setAnonymizedExportRequested(false);
  }, [isHost, setAnonymizedExportRequested]);

  const set = useAnonymizedExportSet(open);

  // Anonymization toggles share ONE polarity (ON = anonymize, OFF = keep);
  // `toAnonymizeOptions` maps them onto the core's mixed flags.
  const [toggles, setToggles] = useState<AnonymizeToggles>({ ...DEFAULT_ANONYMIZE_TOGGLES });
  // Asked for explicitly — never derived from the model name (that would
  // leak the project in the filename of an otherwise anonymized file).
  const [fileStem, setFileStem] = useState(DEFAULT_FILE_STEM);

  const [previewEnabled, setPreviewEnabled] = useState(true);
  usePreviewIsolation({
    enabled: open && previewEnabled && set.includedIds.size > 0,
    targetModelId: set.targetModelId,
    includedIds: set.includedIds,
  });

  // ONE DECISION, TWO CONTROLS (#3351). "Property sets -> Anonymize" only ever
  // cleared `HasPropertySets` on type classes, so a pset pulled in by the
  // `IfcRelDefinesByProperties` walk survived with its values while the label
  // said it was dropped. The CLI has never had this bug because `--keep-psets`
  // drives BOTH the walk and `keepPropertySets` from one flag; these two
  // handlers give the dialog the same invariant, in both directions, so the
  // state where the walk is on and psets are "anonymized" cannot be reached.
  const handleTogglesChange = useCallback(
    (next: AnonymizeToggles) => {
      const { toggles: coupled, turnRelationOff } = coupleTogglesToRelations(
        next,
        set.options.IfcRelDefinesByProperties ?? false,
      );
      if (turnRelationOff) set.setOption({ IfcRelDefinesByProperties: false });
      setToggles(coupled);
    },
    [set],
  );

  const handleRelationChange = useCallback(
    (patch: Partial<RelatedEntityOptions>) => {
      // Asking for source psets IS asking to keep them.
      setToggles((t) => coupleRelationsToToggles(t, patch.IfcRelDefinesByProperties === true));
      set.setOption(patch);
    },
    [set],
  );

  const handleExport = useCallback(async (): Promise<ExportDialogShellResult | null> => {
    if (hasUnboundedStreamingModel(useViewerStore.getState().models)) {
      return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
    }
    if (!set.targetModelId || set.includedIds.size === 0) {
      return { success: false, message: t('anonymizedExport.dialog.modelDataUnavailableError') };
    }
    const { georefMutations } = useViewerStore.getState();
    try {
      const dataStore = await ensureModelExportReady(set.targetModelId);
      if (hasUnboundedStreamingModel(useViewerStore.getState().models)) {
        return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
      }
      if (!dataStore) throw new Error(t('anonymizedExport.dialog.modelDataUnavailableError'));
      const outcome = await runAnonymizedExport({
        store: dataStore,
        fileStem,
        includedIds: set.includedIds,
        options: toAnonymizeOptions(toggles),
        confirm: { modelId: set.targetModelId, georefMutations, t, confirmDialog },
      });
      if (!outcome) return null;
      const { result, warnings } = outcome;
      const warningCount = warnings.length;
      const msg = warningCount > 0
        ? t('anonymizedExport.dialog.exportedEntitiesWithWarnings', { count: result.stats.entityCount, warnings: warningCount })
        : t('anonymizedExport.dialog.exportedEntities', { count: result.stats.entityCount });
      if (warningCount > 0) toast.info(msg); else toast.success(msg);

      const relationToggles = [
        set.options.IfcRelVoidsElement ?? true ? 'voids' : null,
        set.options.IfcRelProjectsElement ?? true ? 'projects' : null,
        set.options.IfcRelAdheresToElement ?? true ? 'adheres' : null,
        set.options.IfcRelFillsElement ?? true ? 'fills' : null,
        (set.options.IfcRelAggregates ?? 'both') !== 'none' ? 'aggregates' : null,
        set.options.IfcRelDefinesByType ?? true ? 'type' : null,
        set.options.IfcRelAssociatesMaterial ?? true ? 'material' : null,
        set.options.IfcRelDefinesByProperties ?? false ? 'psets' : null,
        (set.options.IfcRelConnectsPathElementsDepth ?? 0) > 0 ? 'connected' : null,
      ].filter((v): v is string => v !== null);
      trackExportCompleted({
        surface,
        format: 'ifc-anonymized',
        seed_count: set.seeds.length,
        included_count: set.includedIds.size,
        relation_toggles: relationToggles,
        anonymize_property_sets: toggles.propertySets,
        anonymize_names: toggles.names,
        anonymize_other_names: toggles.otherNames,
        anonymize_guids: toggles.globalIds,
        anonymize_root_placement_position: toggles.rootPlacementPosition,
        anonymize_georeferencing: toggles.georeferencing,
        anonymize_currency: toggles.currency,
      });
      return { success: true, message: msg, warnings };
    } catch (error) {
      const msg = t('anonymizedExport.dialog.exportFailedMessage', {
        message: error instanceof Error ? error.message : t('anonymizedExport.dialog.unknownError'),
      });
      toast.error(msg);
      return { success: false, message: msg };
    }
  }, [set, toggles, fileStem, t, surface, confirmDialog]);

  return (
    <ExportDialogShell
      open={open}
      onOpenStateChange={setOpenState}
      trigger={trigger}
      previewPane={set.hasSelection && (
        <div className="absolute top-2 left-2 rounded-md border bg-background/80 backdrop-blur px-2 py-1 text-xs text-muted-foreground">
          {t('anonymizedExport.dialog.previewCaption', { count: set.includedIds.size })}
        </div>
      )}
      contentClassName="left-2 right-2 top-8 bottom-8 translate-x-0 translate-y-0 w-auto max-w-none h-auto p-0 gap-0 border-0 bg-transparent shadow-none grid grid-cols-1 grid-rows-[minmax(0,1fr)] md:grid-cols-[minmax(420px,40%)_1fr] gap-x-4 pointer-events-none data-[state=open]:zoom-in-100 data-[state=closed]:zoom-out-100 data-[state=open]:slide-in-from-left-0 data-[state=open]:slide-in-from-top-0 data-[state=closed]:slide-out-to-left-0 data-[state=closed]:slide-out-to-top-0"
      optionsClassName="grid auto-rows-max grid-cols-1 gap-4 px-5 py-2"
      icon={<EyeOff className="h-5 w-5" />}
      title={t('anonymizedExport.dialog.title')}
      description={t('anonymizedExport.dialog.description')}
      cancelLabel={t('common.cancel')}
      exportLabel={t('anonymizedExport.dialog.exportButtonLabel')}
      exportingLabel={t('anonymizedExport.dialog.exportingButton')}
      exportIcon={<Download className="h-4 w-4 mr-2" />}
      successTitle={t('anonymizedExport.dialog.successTitle')}
      errorTitle={t('common.error')}
      filenamePreview={`${anonymizedStem(fileStem)}.ifc`}
      exportDisabled={unboundedStreaming || !set.hasSelection || set.includedIds.size === 0}
      onExport={handleExport}
      footerLeading={({ isExporting }) => (
        <div className="flex items-center gap-2 flex-1 sm:mr-auto">
          <Label htmlFor="anon-file-stem" className="text-sm shrink-0">
            {t('anonymizedExport.dialog.fileNameLabel')}
          </Label>
          <Input
            id="anon-file-stem"
            value={fileStem}
            disabled={isExporting}
            onChange={(event) => setFileStem(event.target.value)}
            placeholder={DEFAULT_FILE_STEM}
            className="h-8"
            autoComplete="off"
            spellCheck={false}
          />
          <span className="text-sm text-muted-foreground">
            {t('anonymizedExport.dialog.ifcExtensionSuffix')}
          </span>
        </div>
      )}
    >
      {({ isExporting }) => (
        <>
          {set.otherModelSeedCount > 0 && (
            <p className="text-xs text-muted-foreground">
              {t('anonymizedExport.dialog.otherModelSeedsExcluded', { count: set.otherModelSeedCount })}
            </p>
          )}
          {set.droppedOverlaySeedCount > 0 && (
            <p className="text-xs text-muted-foreground">
              {t('anonymizedExport.dialog.droppedOverlaySeedsExcluded', { count: set.droppedOverlaySeedCount })}
            </p>
          )}
          {!set.hasSelection && (
            <p className="text-sm text-muted-foreground">
              {t('anonymizedExport.dialog.noSelectionPrompt')}
            </p>
          )}
          {set.hasSelection && (
            <>
              <RelationTogglePanel options={set.options} onChange={handleRelationChange} related={set.related} />
              <div className="flex items-center justify-between">
                <div className="text-sm font-medium">
                  {t('anonymizedExport.dialog.resultCount', { count: set.includedIds.size })}
                  {set.related?.truncated && (
                    <Badge variant="destructive" className="ml-2 align-middle">
                      {t('anonymizedExport.dialog.truncatedBadge')}
                    </Badge>
                  )}
                </div>
                {/* Below `md` the panel covers the model, so there is no preview to switch. */}
                <div className="flex items-center gap-2 max-md:hidden">
                  <Label className="text-xs text-muted-foreground">
                    {t('anonymizedExport.dialog.previewIn3dLabel')}
                  </Label>
                  <Switch checked={previewEnabled} onCheckedChange={setPreviewEnabled} />
                </div>
              </div>
              <TypeCategoryBar categories={set.typeCategories} onToggle={set.setTypeExcluded} />
              <RelatedEntityList
                dataStore={set.targetModel?.ifcDataStore ?? null}
                seeds={set.seeds}
                related={set.related}
                excludedIds={set.excludedIds}
                lockedIds={set.lockedIds}
                onSetExcluded={set.setExcluded}
              />
              <AnonymizationOptionsPanel toggles={toggles} onTogglesChange={handleTogglesChange} disabled={isExporting} />
            </>
          )}
          {isExporting && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner size="md" />
              {t('common.exporting')}
            </div>
          )}
        </>
      )}
    </ExportDialogShell>
  );
}
