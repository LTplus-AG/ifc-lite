/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `FlavorDialog` — manage flavors: list, switch, export, import, reset.
 *
 * The export side serialises the active (or selected) flavor to an
 * `.iflv` file via `FlavorService.exportFlavor`. The import side
 * accepts an `.iflv`, previews + validates it, and offers replace /
 * save-as-new strategies. Strategy choice is explicit so users don't
 * silently overwrite a flavor they've been iterating on.
 *
 * Phase 3 scope. The merge UI (T13) lives in a separate component.
 *
 * Spec: docs/architecture/ai-customization/05-flavors-and-sharing.md §6.
 */

import { captureFlavorLenses, captureNativeFlavor, countUncapturedLensDrift, createNativeFlavor } from '@/services/extensions/flavor-capture';
import { trackExportCompleted } from '@/lib/analytics';
import { useMemo, useRef, useState } from 'react';
import { Palette } from 'lucide-react';
import { DEFAULT_FLAVOR_ID, type Flavor } from '@ifc-lite/extensions';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useExtensionHost } from '@/sdk/ExtensionHostProvider';
import { toast } from '@/components/ui/toast';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { downloadFile } from '@/lib/export/download';
import { FlavorMergeDialog } from './FlavorMergeDialog';
import { FlavorListView } from './FlavorListView';
import { useFlavorDialogLibrary } from './useFlavorDialogLibrary';
import { useFlavorImportReview } from './useFlavorImportReview';
import { FlavorImportPreview } from './FlavorImportPreview';
import { flavorFailure, flavorSwitchPartial } from './flavor-dialog-feedback';
import { HelpHint } from './HelpHint';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { localizedFlavorName } from './localized-flavor-metadata';

interface FlavorDialogProps {
  open: boolean;
  onClose: () => void;
}

export function FlavorDialog({ open, onClose }: FlavorDialogProps) {
  const { t, locale } = useTranslation();
  const { confirmDialog } = useDialogs();
  const host = useExtensionHost();
  const { flavors, activeId, phase, refresh } = useFlavorDialogLibrary(host, open);
  const [actionBusy, setBusy] = useState(false);
  const { preview, clearPreview, handleFiles, busy: previewBusy, startImport } = useFlavorImportReview(host, open);
  const busy = actionBusy || previewBusy;
  const [mergeTarget, setMergeTarget] = useState<Flavor | null>(null);
  const savedLenses = useViewerStore((s) => s.savedLenses);
  const liveLenses = useMemo(() => captureFlavorLenses(savedLenses), [savedLenses]);
  const activeFlavor = useMemo(() => flavors.find((f) => f.id === activeId), [flavors, activeId]);
  const uncapturedLensCount = useMemo(
    () => (activeFlavor ? countUncapturedLensDrift(savedLenses, activeFlavor.lenses) : 0),
    [activeFlavor, savedLenses],
  );

  const enabledExtensions = async (): Promise<Flavor['extensions']> => {
    const installed = await host.listInstalled();
    return installed
      .filter((rec) => rec.enabled)
      .map((rec) => ({
        id: rec.id,
        version: rec.version,
        source: rec.source,
        bundleHash: rec.bundleHash,
        grantedCapabilities: [...rec.grantedCapabilities],
        enabled: true,
      }));
  };

  const reportSwitchOutcome = (id: string, outcome: Awaited<ReturnType<typeof host.switchFlavor>>): boolean => {
    if (outcome.unapplied.length > 0) {
      toast.error(flavorSwitchPartial(t, locale, id, outcome.unapplied));
      return false;
    }
    return true;
  };
  const fileInputRef = useRef<HTMLInputElement>(null);
  const failure = (operation: string, err: unknown) => flavorFailure(t, operation, err);

  if (!open && mergeTarget) setMergeTarget(null);
  const handleExport = async (id: string) => {
    setBusy(true);
    try {
      const bytes = await host.flavors.exportFlavor(id);
      // downloadFile copies the (possibly ArrayBufferLike / Shared) bytes into a
      // fresh ArrayBuffer-backed view, so DOM Blob typings accept them.
      downloadFile(bytes, `${id || 'flavor'}.iflv`, 'application/octet-stream');
      trackExportCompleted({ format: 'iflv', surface: 'extension_panel' });
      toast.success(t('extensionsFlavors.flavorDialog.toast.exported', { filename: `${id}.iflv` }));
    } catch (err) {
      toast.error(failure(t('extensionsFlavors.flavorDialog.operation.export'), err));
    } finally {
      setBusy(false);
    }
  };
  const handleActivate = async (id: string) => {
    setBusy(true);
    try {
      // Drive the full switcher: enable/disable extensions to match
      // the target flavor, then move the active pointer. Falls back
      // to the bare pointer set on failure so the user can still
      // recover.
      const outcome = await host.switchFlavor(id);
      // The switch can land while parts of the flavor's saved state do not —
      // a browser that refuses localStorage writes is the reachable cause. The
      // host used to swallow that into a console.warn and this toasted an
      // unqualified success over a flavor whose clash config never applied.
      // `toast.error`, not `info`: something the user asked for did not
      // happen, and the longer dwell is what gets the reason read. (#3002)
      if (outcome.unapplied.length > 0) {
        toast.error(flavorSwitchPartial(t, locale, id, outcome.unapplied));
      } else {
        toast.success(t('extensionsFlavors.flavorDialog.toast.switched', { id }));
      }
    } catch (err) {
      toast.error(failure(t('extensionsFlavors.flavorDialog.operation.activate'), err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!await confirmDialog({ description: t('extensionsFlavors.flavorDialog.confirmDelete', { id }), destructive: true })) return;
    setBusy(true);
    try {
      await host.flavors.delete(id);
      toast.success(t('extensionsFlavors.flavorDialog.toast.deleted', { id }));
    } catch (err) {
      toast.error(failure(t('extensionsFlavors.flavorDialog.operation.delete'), err));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Snapshot the current viewer state into a SPECIFIC flavor (not
   * just the active one). Powers the per-row Capture button, so a
   * user can keep two flavors side-by-side and update each from the
   * same viewer session without switching first.
   *
   * v1 scope: saved lenses. The flavor schema also reserves slots
   * for savedQueries / keybindings / layout / settings — those land
   * as the viewer surfaces them in stores we can read deterministically.
   */
  const handleCaptureInto = async (flavorId: string) => {
    setBusy(true);
    try {
      const extensions = await enabledExtensions();
      const next = await host.flavors.update(flavorId, (latest) => captureNativeFlavor(latest, extensions), 'capture current state');
      if (!next) {
        toast.error(t('extensionsFlavors.flavorDialog.toast.notFound', { id: flavorId }));
        return;
      }
      toast.success(t('extensionsFlavors.flavorDialog.toast.captured', { count: next.lenses.length, countDisplay: formatLocaleNumber(locale, next.lenses.length), name: localizedFlavorName(next, t) }));
    } catch (err) {
      toast.error(failure(t('extensionsFlavors.flavorDialog.operation.capture'), err));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Create a brand-new flavor. `snapshot=true` seeds it with the
   * current viewer lenses; otherwise it starts empty. The new flavor
   * is activated so the user can immediately start working in it.
   */
  const handleCreate = async (opts: { name: string; snapshot: boolean }) => {
    setBusy(true);
    try {
      const extensions = opts.snapshot ? await enabledExtensions() : [];
      const flavor = createNativeFlavor(opts.name, t(opts.snapshot ? 'extensionsFlavors.flavorDialog.snapshotDescription' : 'extensionsFlavors.flavorDialog.emptyDescription'), opts.snapshot, extensions); const id = flavor.id, lenses = flavor.lenses;
      await host.flavors.put(flavor, opts.snapshot ? 'created from current state' : 'created empty');
      let switchedCleanly = true;
      if (opts.snapshot) {
        await host.flavors.activate(id);
      } else {
        switchedCleanly = reportSwitchOutcome(id, await host.switchFlavor(id));
      }
      if (switchedCleanly) toast.success(opts.snapshot
        ? t('extensionsFlavors.flavorDialog.toast.createdSnapshot', { name: opts.name, count: lenses.length, countDisplay: formatLocaleNumber(locale, lenses.length) })
        : t('extensionsFlavors.flavorDialog.toast.createdEmpty', { name: opts.name }));
    } catch (err) {
      toast.error(failure(t('extensionsFlavors.flavorDialog.operation.create'), err));
    } finally {
      setBusy(false);
    }
  };

  /** Rename a flavor in place. Keeps the id stable — only `name` changes. */
  const handleRename = async (id: string, name: string) => {
    setBusy(true);
    try {
      let unchanged = false;
      const updated = await host.flavors.update(id, (latest) => {
        unchanged = latest.name === name;
        return unchanged ? null : { ...latest, name, updatedAt: new Date().toISOString() };
      }, `renamed to "${name}"`);
      if (!updated) { toast.error(t('extensionsFlavors.flavorDialog.toast.notFound', { id })); return; }
      if (!unchanged) toast.success(t('extensionsFlavors.flavorDialog.toast.renamed', { name }));
    } catch (err) {
      toast.error(failure(t('extensionsFlavors.flavorDialog.operation.rename'), err));
    } finally {
      setBusy(false);
    }
  };

  /** Duplicate a flavor with a fresh id and "(copy)" suffix. */
  const handleDuplicate = async (id: string) => {
    setBusy(true);
    try {
      const target = await host.flavors.list().then((list) => list.find((f) => f.id === id));
      if (!target) {
        toast.error(t('extensionsFlavors.flavorDialog.toast.notFound', { id }));
        return;
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').toLowerCase();
      const newId = `${target.id}.copy.${stamp}`;
      const now = new Date().toISOString();
      const clone: Flavor = {
        ...target,
        id: newId,
        name: t('extensionsFlavors.flavorDialog.duplicateName', { name: localizedFlavorName(target, t) }),
        createdAt: now,
        updatedAt: now,
      };
      await host.flavors.put(clone, `duplicated from ${target.id}`);
      toast.success(t('extensionsFlavors.flavorDialog.toast.duplicated', { name: clone.name }));
    } catch (err) {
      toast.error(failure(t('extensionsFlavors.flavorDialog.operation.duplicate'), err));
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    if (!await confirmDialog({ description: t('extensionsFlavors.flavorDialog.confirmReset'), destructive: true })) return;
    setBusy(true);
    try {
      await host.flavors.resetToDefaults();
      const outcome = await host.switchFlavor(DEFAULT_FLAVOR_ID);
      if (reportSwitchOutcome(DEFAULT_FLAVOR_ID, outcome)) {
        toast.success(t('extensionsFlavors.flavorDialog.toast.reset'));
      }
    } catch (err) {
      toast.error(failure(t('extensionsFlavors.flavorDialog.operation.reset'), err));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmImport = async (strategy: 'replace' | 'save-as-new') => {
    if (!preview) return;
    await startImport(async ({ isCurrent }) => {
      try {
        const flavor = await host.flavors.importFlavor(preview.unpacked, { strategy });
        if (!isCurrent()) return;
        let switchedCleanly = true;
        if (strategy === 'replace') {
          const currentActiveId = await host.flavors.activeId();
          if (!isCurrent()) return;
          if (flavor.id === currentActiveId) {
            const outcome = await host.switchFlavor(flavor.id);
            if (!isCurrent()) return;
            switchedCleanly = reportSwitchOutcome(flavor.id, outcome);
          }
        }
        if (switchedCleanly) toast.success(t('extensionsFlavors.flavorDialog.toast.imported', { name: localizedFlavorName(flavor, t) }));
        clearPreview();
      } catch (err) {
        if (!isCurrent()) return;
        if (err && (err as { name?: string }).name === 'ExtensionStorageQuotaError') {
          toast.error(t('extensionsFlavors.flavorDialog.toast.storageFull'));
        } else {
          toast.error(failure(t('extensionsFlavors.flavorDialog.operation.import'), err));
        }
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Palette className="h-4 w-4" />
            {t('extensionsFlavors.flavorDialog.title')}
            <HelpHint label={t('extensionsFlavors.flavorDialog.title')} side="bottom-start">
              <p>{t('extensionsFlavors.flavorDialog.helpHint.p1')}</p>
              <p>{t('extensionsFlavors.flavorDialog.helpHint.p2')}</p>
              <p>{t('extensionsFlavors.flavorDialog.helpHint.p3')}</p>
              <p>{t('extensionsFlavors.flavorDialog.helpHint.p4')}</p>
            </HelpHint>
          </DialogTitle>
        </DialogHeader>

        {preview ? (
          <FlavorImportPreview
            unpacked={preview.unpacked}
            busy={busy}
            onCancel={clearPreview}
            onMerge={() => {
              setMergeTarget(preview.unpacked.flavor);
              clearPreview();
            }}
            onSaveAsNew={() => void handleConfirmImport('save-as-new')}
            onReplace={() => void handleConfirmImport('replace')}
          />
        ) : (
          <>
            <FlavorListView
              flavors={flavors}
              readPhase={phase}
              activeId={activeId}
              busy={busy}
              liveLenses={liveLenses}
              uncapturedLensCount={uncapturedLensCount}
              onActivate={(id) => void handleActivate(id)}
              onExport={(id) => void handleExport(id)}
              onDelete={(id) => void handleDelete(id)}
              onImportClick={() => fileInputRef.current?.click()}
              onReset={() => void handleReset()}
              onCaptureInto={(id) => void handleCaptureInto(id)}
              onRename={(id, name) => void handleRename(id, name)}
              onDuplicate={(id) => void handleDuplicate(id)}
              onCreate={(opts) => void handleCreate(opts)}
            />
            <input
              ref={fileInputRef}
              type="file"
              accept=".iflv"
              className="hidden"
              onChange={(e) => {
                void handleFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </>
        )}
        <FlavorMergeDialog
          open={!!mergeTarget}
          theirs={mergeTarget}
          onClose={() => setMergeTarget(null)}
          onMerged={() => void refresh()}
        />
      </DialogContent>
    </Dialog>
  );
}
