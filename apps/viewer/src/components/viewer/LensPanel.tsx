/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lens panel — rule-based 3D filtering and coloring
 *
 * Shows saved lens presets and allows activating/deactivating them.
 * Users can create, edit, and delete custom lenses with full rule editing.
 * Supports both manual rule-based lenses and auto-color lenses that
 * automatically color entities by distinct values of any IFC data column.
 * When a lens is active, a color legend displays the matched rules/values.
 * Unmatched entities are ghosted (semi-transparent) for visual context.
 *
 * All dropdowns are populated dynamically from the loaded model data
 * via discoveredLensData (IFC types, property sets, quantity sets,
 * classification systems, materials). No hardcoded IFC class lists.
 */

import { trackExportCompleted } from '@/lib/analytics';
import { useCallback, useRef, useState } from 'react';
import { X, EyeOff, Palette, Plus, Download, Upload, SwatchBook } from 'lucide-react';
import { currentNativeLensRuleId, discoverNativeLensData, isolateNativeLensRule, releaseNativeLensRuleIsolation, switchNativeLens } from '@/lib/lens/native-controls';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { EmptyState } from '@/components/ui/empty-state';
import { toast } from '@/components/ui/toast';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { tourAnchor, TOUR_ANCHORS } from '@/lib/tours/anchors';
import { useViewerStore } from '@/store';
import { useLensDiscovery } from '@/hooks/useLensDiscovery';
import { LensEditor } from './LensEditor';
import { cloneLensRules } from './lens-editor-utils';
import { AutoColorEditor } from './AutoColorEditor';
export { AutoColorEditor } from './AutoColorEditor';
import { exportLensFile, importLensFile } from './lens-import';
import type { Lens } from '@/store/slices/lensSlice';
import { useTranslation } from '@/i18n';
import { useLensEditorRequest } from './useArtifactEditorRequest';
import { LensCard } from './LensCard';
import { AssistantAction } from './assistant/AssistantAction';

interface LensPanelProps {
  onClose?: () => void;
}

// ─── Main panel ─────────────────────────────────────────────────────────────

export function LensPanel({ onClose }: LensPanelProps) {
  const { t } = useTranslation();
  const activeLensId = useViewerStore((s) => s.activeLensId);
  const savedLenses = useViewerStore((s) => s.savedLenses);
  // Discovery feeds this panel's rule pickers only; evaluation is the
  // always-mounted `LensRuntimeHost`'s.
  useLensDiscovery();
  const setActiveLens = useViewerStore((s) => s.setActiveLens);
  const createLens = useViewerStore((s) => s.createLens);
  const updateLens = useViewerStore((s) => s.updateLens);
  const deleteLens = useViewerStore((s) => s.deleteLens);
  const duplicateLens = useViewerStore((s) => s.duplicateLens);
  const importLenses = useViewerStore((s) => s.importLenses);
  const exportLenses = useViewerStore((s) => s.exportLenses);
  // Rule-isolation ownership lives in the STORE (not component state/refs) so
  // a panel unmount/remount cannot strand an isolation it can no longer release.
  const isolatedRuleId = useViewerStore(currentNativeLensRuleId);
  // Footer count only: useLens pushes colours via pendingColorUpdates, so no effect keys off this and `.size` is safe (#5206).
  const lensColorMapSize = useViewerStore((s) => s.lensColorMap.size);
  const lensHiddenCount = useViewerStore((s) => s.lensHiddenIds.size); // footer count only
  const lensRuleCounts = useViewerStore((s) => s.lensRuleCounts);
  const lensAutoColorLegend = useViewerStore((s) => s.lensAutoColorLegend);
  // Discovered data from loaded models (classes = instant, rest = lazy)
  const discoveredLensData = useViewerStore((s) => s.discoveredLensData);

  // Track which categories are currently being discovered (prevent double-fire)
  const discoveringRef = useRef(new Set<string>());

  /** Trigger lazy discovery for expensive data categories (psets, quantities, etc.) */
  const handleRequestDiscovery = useCallback((categories: { properties?: boolean; quantities?: boolean; classifications?: boolean; materials?: boolean }) => {
    // Skip categories already discovered or in-flight
    const toDiscover: typeof categories = {};
    const current = useViewerStore.getState().discoveredLensData;
    if (!current) return;

    if (categories.properties && !current.propertySets && !discoveringRef.current.has('properties')) {
      toDiscover.properties = true;
      discoveringRef.current.add('properties');
    }
    if (categories.quantities && !current.quantitySets && !discoveringRef.current.has('quantities')) {
      toDiscover.quantities = true;
      discoveringRef.current.add('quantities');
    }
    if (categories.classifications && !current.classificationSystems && !discoveringRef.current.has('classifications')) {
      toDiscover.classifications = true;
      discoveringRef.current.add('classifications');
    }
    if (categories.materials && !current.materials && !discoveringRef.current.has('materials')) {
      toDiscover.materials = true;
      discoveringRef.current.add('materials');
    }

    if (Object.keys(toDiscover).length === 0) return;

    // Run discovery async to not block the UI
    setTimeout(() => {
      // No longer waiting. From here the store says what is discovered, and an
      // edit or a new model resets it, so the same category can be asked again.
      for (const category of Object.keys(toDiscover)) discoveringRef.current.delete(category);
      const { models, ifcDataStore } = useViewerStore.getState();
      if (models.size === 0 && !ifcDataStore) return;
      discoverNativeLensData(toDiscover);
    }, 0);
  }, []);

  // Editor state: null = not editing, Lens object = editing/creating
  const [editingLens, setEditingLens] = useState<Lens | null>(null);
  const [creatingAutoColor, setCreatingAutoColor] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Rule isolation applied by the lens (persisted in the store so it survives
  // panel remounts). Only the ruleId is needed for the card highlight.

  /**
   * Release the lens's rule isolation. Clears the shared isolation channel
   * ONLY if the lens still owns it (the channel still holds exactly the ids
   * the rule click applied) — if the user or the basket has isolated something
   * else since, their isolation is left alone and only the stale claim drops.
   */
  const releaseRuleIsolation = releaseNativeLensRuleIsolation;

  const handleToggle = useCallback((id: string) => {
    // Release any rule-isolation this lens applied (both when turning it off
    // and when switching to another lens). The sync effect below restores the
    // lens-owned hidden ids — so no showAll(), which would nuke the user's
    // own visibility.
    switchNativeLens(activeLensId === id ? null : id);
  }, [activeLensId]);

  /** Click a rule/value row in the active lens to isolate matching entities */
  const handleIsolateRule = isolateNativeLensRule;

  const handleNewLens = useCallback(() => {
    setCreatingAutoColor(false);
    setEditingLens({
      id: `lens-${Date.now()}`,
      name: '',
      rules: [],
    });
  }, []);

  const handleNewAutoColorLens = useCallback(() => {
    setEditingLens(null);
    setCreatingAutoColor(true);
  }, []);

  // `lens` is the SAME object the store holds in `savedLenses` - a shallow
  // `{ ...r }` per rule would still alias a compound rule's `conditions`
  // array with the store's copy, so an edit-then-cancel-elsewhere sequence
  // (or a future in-place mutation) could corrupt the saved lens.
  const handleEditLens = useCallback((lens: Lens | null) => {
    setCreatingAutoColor(false);
    setEditingLens(lens ? { ...lens, rules: cloneLensRules(lens.rules) } : null);
  }, []);
  const { version: editorRequestVersion, canSave } = useLensEditorRequest(handleEditLens, editingLens?.id);
  /** Duplicate a lens (incl. a builtin) and open the editable copy for editing. */
  const handleDuplicateLens = useCallback((id: string) => {
    const result = duplicateLens(id);
    if (!result.ok) {
      toast.error(result.message);
      return;
    }
    const copy = result.lens;
    if (!copy) return;
    setCreatingAutoColor(false);
    setEditingLens({ ...copy, rules: cloneLensRules(copy.rules) });
  }, [duplicateLens]);

  const handleSaveLens = useCallback((lens: Lens) => {
    if (!canSave(lens.id)) return;
    const exists = savedLenses.some(l => l.id === lens.id);
    const result = exists
      ? updateLens(lens.id, { name: lens.name, rules: lens.rules, autoColor: lens.autoColor })
      : createLens(lens);
    if (!result.ok) {
      // The store rejected the edit because it could not be persisted. Keep the
      // editor open so the user's work is still there to retry or export,
      // rather than closing over a lens that was never saved.
      toast.error(result.message);
      return;
    }
    setEditingLens(null);
    setCreatingAutoColor(false);
  }, [savedLenses, createLens, updateLens, canSave]);

  const handleDeleteLens = useCallback((id: string) => {
    if (activeLensId === id) {
      // Deactivate first — the sync effect below un-hides the lens-owned
      // hidden ids. Release only the lens's own rule-isolation, never a
      // global showAll().
      releaseRuleIsolation();
      setActiveLens(null);
    }
    // A delete that could not be persisted is not applied: the lens stays in
    // the list (merely deactivated, which is not persisted state anyway) so it
    // cannot reappear out of nowhere on the next reload.
    const result = deleteLens(id);
    if (!result.ok) toast.error(result.message);
  }, [activeLensId, setActiveLens, deleteLens, releaseRuleIsolation]);

  const handleExport = useCallback(() => {
    exportLensFile(exportLenses());
    trackExportCompleted({ format: 'json', surface: 'lens_panel' });
  }, [exportLenses]);
  const handleImport = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    // Upsert-by-id happens in the store (mergeImportedGroupLenses), so this just
    // hands it the parsed value normalized to an array. Re-importing an
    // edited export updates lenses in place instead of no-op'ing. (#1403)
    // `importLensFile` wires BOTH `FileReader#onload` and `#onerror` — a read
    // that fails (removed/unreadable file) reports a failure here instead of
    // never resolving at all (PR #2091 review).
    void importLensFile(file, importLenses).then((result) => {
      if (!result.ok) toast.error(result.message);
    });
  }, [importLenses]);

  return (
    <div className="h-full flex flex-col bg-card">
      {/* Header */}
      <div className="flex items-center justify-between p-3 border-b-2 border-border bg-muted">
        <div className="flex items-center gap-2">
          <Palette className="h-4 w-4 text-primary" />
          <h2 className="font-bold uppercase tracking-wider text-xs text-foreground">
            {t('lensPanel.title')}
          </h2>
        </div>
        <div className="flex items-center gap-1">
          <IconButton
            label={t('lensPanel.exportTooltip')}
            size="icon-xs"
            className="h-7 w-7 p-0 rounded-sm"
            onClick={handleExport}
          >
            <Download className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton
            label={t('lensPanel.importTooltip')}
            size="icon-xs"
            className="h-7 w-7 p-0 rounded-sm"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="h-3.5 w-3.5" />
          </IconButton>
          <HiddenFileInput ref={fileInputRef} accept=".json" onChange={handleImport} />
          {activeLensId && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-2xs uppercase tracking-wider rounded-sm"
              onClick={() => {
                // Release the lens's own rule-isolation; the sync effect
                // restores the lens-owned hidden ids. No showAll() — keep
                // the user's hides.
                releaseRuleIsolation();
                setActiveLens(null);
              }}
              {...tourAnchor(TOUR_ANCHORS.lensClear)}
            >
              <EyeOff className="h-3 w-3 mr-1" />
              {t('common.clear')}
            </Button>
          )}
          <AssistantAction />
          {onClose && (
            <IconButton
              label={t('common.close')}
              size="icon-xs"
              className="h-7 w-7 p-0 rounded-sm"
              onClick={onClose}
            >
              <X className="h-4 w-4" />
            </IconButton>
          )}
        </div>
      </div>

      {/* Lens list + editor */}
      <div className="flex-1 overflow-auto p-3 space-y-2" {...tourAnchor(TOUR_ANCHORS.lensList)}>
        {savedLenses.length === 0 && !editingLens && !creatingAutoColor && (
          <EmptyState icon={<Palette className="size-8" />} title={t('lensPanel.emptyTitle')} description={t('lensPanel.emptyDescription')} />
        )}
        {savedLenses.map(lens => (
          editingLens?.id === lens.id ? (
            editingLens.autoColor ? (
              <AutoColorEditor
                key={`${lens.id}:${editorRequestVersion}`}
                initial={{ id: editingLens.id, name: editingLens.name, autoColor: editingLens.autoColor, capturedScope: editingLens.capturedScope }}
                onSave={handleSaveLens}
                onCancel={() => setEditingLens(null)}
                discovered={discoveredLensData}
                onRequestDiscovery={handleRequestDiscovery}
              />
            ) : (
              <LensEditor
                key={`${lens.id}:${editorRequestVersion}`}
                initial={editingLens}
                onSave={handleSaveLens}
                onCancel={() => setEditingLens(null)}
              />
            )
          ) : (
            <LensCard
              key={lens.id}
              lens={lens}
              isActive={activeLensId === lens.id}
              onToggle={handleToggle}
              onEdit={handleEditLens}
              onDuplicate={handleDuplicateLens}
              onDelete={handleDeleteLens}
              isolatedRuleId={activeLensId === lens.id ? isolatedRuleId : null}
              onIsolateRule={activeLensId === lens.id ? handleIsolateRule : undefined}
              ruleCounts={activeLensId === lens.id ? lensRuleCounts : undefined}
              autoColorLegend={activeLensId === lens.id ? lensAutoColorLegend : undefined}
            />
          )
        ))}

        {/* New lens editor (when creating rule-based lens) */}
        {editingLens && !savedLenses.some(l => l.id === editingLens.id) && (
          <LensEditor
            initial={editingLens}
            onSave={handleSaveLens}
            onCancel={() => setEditingLens(null)}
          />
        )}

        {/* Auto-color editor (when creating auto-color lens) */}
        {creatingAutoColor && (
          <AutoColorEditor
            initial={{ name: 'Color by IFC Class', autoColor: { source: 'ifcType' } }}
            onSave={handleSaveLens}
            onCancel={() => setCreatingAutoColor(false)}
            discovered={discoveredLensData}
            onRequestDiscovery={handleRequestDiscovery}
          />
        )}

        {/* New lens buttons */}
        {!editingLens && !creatingAutoColor && (
          <div className="space-y-1.5">
            <Button
              variant="outline"
              onClick={handleNewLens}
              className="w-full h-auto border-2 border-dashed border-input hover:border-primary py-2.5 flex items-center justify-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-primary transition-colors rounded-sm"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('lensPanel.newRuleLensButton')}
            </Button>
            <Button
              variant="outline"
              onClick={handleNewAutoColorLens}
              className="w-full h-auto border-2 border-dashed border-input hover:border-primary py-2.5 flex items-center justify-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-primary transition-colors rounded-sm"
            >
              <SwatchBook className="h-3.5 w-3.5" />
              {t('lensPanel.newAutoColorLensButton')}
            </Button>
          </div>
        )}
      </div>

      {/* Status footer */}
      <div className="p-2 border-t-2 border-border text-2xs uppercase tracking-wide text-muted-foreground text-center bg-muted font-mono">
        {activeLensId
          ? t('lensPanel.footer.active', {
              colored: lensColorMapSize,
              hidden: lensHiddenCount > 0
                ? t('lensPanel.footer.hiddenCount', { count: lensHiddenCount })
                : t('lensPanel.footer.ghosted'),
            })
          : t('lensPanel.footer.clickToActivate')}
      </div>
    </div>
  );
}
