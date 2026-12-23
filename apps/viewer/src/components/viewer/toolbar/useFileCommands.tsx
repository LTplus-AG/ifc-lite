/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared file-command surface for desktop and mobile. Owns the Open / Add Model / Refresh
 * flows, hidden file inputs, and global `ifc-lite:*` load events. The active toolbar
 * mounts it once, so the window listeners never double-fire.
 */

import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { isFeatureEnabled } from '@/lib/features';
import React, { Suspense, useRef, useState, useCallback, useEffect, useMemo } from 'react';
import { useViewerStore, isIfcxDataStore, type FederatedModel } from '@/store';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { useIfcFederation } from '@/hooks/useIfcFederation';
import { CompositionBusy } from '@/hooks/ingest/federatedIfcxActions';
import { selectCanRefreshModels, selectHasModelsLoaded } from '@/hooks/model-presence';
import { recordRecentFiles, cacheFileBlobs } from '@/lib/recent-files';
import {
  supportsFileSystemAccess,
  openIfcFilesWithHandles,
  readFreshFile,
} from '@/services/file-system-access';
import { toast } from '@/components/ui/toast';
import { publishClosesModels } from '@/lib/layers/publish-scope';
import { refuseWhileWorkflowBusy } from '@/lib/flow/workflow-busy-refusal';
import { startWorkflowRun } from '@/lib/flow/run-session';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useCollabShareReview } from '@/lib/collab/share-review';
import { useTranslation } from '@/i18n';
import { isCollabEnabled } from '@/lib/collab/config';
import { ingestDxfFilesLazily, isDxfFileName, splitDxfFiles } from '@/hooks/ingest/dxfSniff';
import { reportFileOpenRejected } from '@/hooks/ingest/fileOpenRejected';
import { usePreparedModelFileRoute } from '@/hooks/ingest/usePreparedModelFileRoute';
import { useFileHostRegistration } from './useFileHostRegistration';
import { isIfcxModelFile, useAgentModelLoader } from './useAgentModelLoader';
import { FederationSetupControlsHost } from '../FederationSetupControlsHost';

import { FILE_ACCEPT, isModelSidecarFile, isSupportedModelFile } from '@/services/supported-model-files';
import { captureModelTags, restoreModelTags } from '@/lib/model-tags/carry-over';

// Share the import between the lazy UI and the operation that needs its consent surface.
let shareChunkFailed = false;
const importShareDialog = () => import('../ShareDialog').then(module => ({ default: module.ShareDialog }), (error: unknown) => {
  shareChunkFailed = true;
  useCollabShareReview.setState({ dialogOpen: false, candidate: null });
  throw error;
});
let shareDialogLoad: ReturnType<typeof importShareDialog> | undefined;
const loadShareDialog = () => shareDialogLoad ??= importShareDialog();
const ShareDialog = lazyChunk(loadShareDialog);

// FILE_ACCEPT offers `.dxf` while `isSupportedModelFile` rejects it: DXF
// files are 2D reference underlays, not models, and split off to the DXF
// ingest path (issue #1782) before model routing.

/** A refused composition already showed its error card; its rejection is for awaiting callers (#12217). */
const logRefusedComposition = (error: unknown) => console.warn('[toolbar] IFCX composition refused:', error);

class OpenBesideOthers extends Error {}
/** Runs right before the re-composed stack replaces the scene: a model may have opened while the layer was read. */
const refuseBesideOtherModels = () => {
  if (publishClosesModels(useViewerStore.getState())) throw new OpenBesideOthers('Another model was opened in the meantime. Add the file again to open it beside the others.');
};

/** Re-exported so the toolbar's existing call sites keep their import path. */
export { isSupportedModelFile };

export interface FileCommands {
  /**
   * Render once inside the toolbar: the two hidden `<input type="file">`
   * fallbacks plus the Share dialog (when collab is enabled). The dialog
   * lives here — not in a tab panel — so `ifc-lite:open-share-dialog`
   * always has a mounted receiver regardless of the active ribbon tab or
   * collapse state.
   */
  fileInputs: React.ReactNode;
  /** Open the Share dialog (same path the `ifc-lite:open-share-dialog` event takes). */
  openShareDialog: () => void;
  /** Open file(s), replacing the current session (FS Access picker when available). */
  handleOpenClick: () => Promise<void>;
  /** Add model(s) to the current federation (FS Access picker when available). */
  handleAddModelClick: () => Promise<void>;
  /** Re-read every loaded model from disk. Only meaningful when `canRefresh`. */
  handleRefresh: () => Promise<void>;
  /** True when every loaded model has a live FS Access handle. */
  canRefresh: boolean;
  /** True when any model (federated map or legacy single result) is loaded. */
  hasModelsLoaded: boolean;
}

export function useFileCommands(): FileCommands {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const addModelInputRef = useRef<HTMLInputElement>(null);
  // Narrow selectors (#6232 perf): `useIfc()` subscribes to `models` and
  // `geometryResult`, re-rendering the toolbar on every geometry update.
  const { loadFile } = useIfcLoader();
  const { loadFilesSequentially, loadFederatedIfcx, addIfcxOverlays, addModel } = useIfcFederation(loadFile);
  const ifcDataStore = useViewerStore((s) => s.ifcDataStore);
  const clearAllModels = useViewerStore((s) => s.clearAllModels);
  const resetViewerState = useViewerStore((state) => state.resetViewerState);

  // Share dialog host. Owned here (not by a toolbar or tab panel) because
  // this hook is mounted by the active toolbar for the whole session, while its
  // tab panels unmount on tab switch/collapse — the
  // `ifc-lite:open-share-dialog` event (RoomPanel's "Create a room") must
  // always find a live listener.
  const collabEnabled = useMemo(() => isCollabEnabled(), []);
  // Defer the first mount until a user or agent requests sharing. Keep the
  // dialog mounted after that so its close effects and room state still run.
  const [shareDialogOpen, setShareDialogOpen] = useState<boolean | null>(null);
  // Mark Share open at the request, before the lazy dialog mounts, so collab.prepareRoom refuses meanwhile.
  // Set at the request itself, so an unmount before the next render still clears what this instance opened.
  const shareRequestedRef = useRef(false); if (shareDialogOpen === false) shareRequestedRef.current = false;
  const requestShareDialog = useCallback(() => { shareRequestedRef.current = true; if (!shareChunkFailed) useCollabShareReview.setState({ dialogOpen: true }); setShareDialogOpen(true); }, []);
  const openShareDialog = requestShareDialog;
  // This instance's dialog mounts under its component: a request it made must not stay open after it unmounts.
  useEffect(() => () => { if (shareRequestedRef.current) useCollabShareReview.setState({ dialogOpen: false }); }, []);
  useEffect(() => {
    if (!collabEnabled) return;
    const shareHandler = requestShareDialog;
    window.addEventListener('ifc-lite:open-share-dialog', shareHandler);
    return () => window.removeEventListener('ifc-lite:open-share-dialog', shareHandler);
  }, [collabEnabled, requestShareDialog]);

  // Listen for programmatic file-load requests (from command palette recent files)
  useEffect(() => {
    const handler = (e: Event) => {
      const file = (e as CustomEvent<File>).detail;
      if (file) {
        // Belt-and-suspenders: don't kick off a second primary load while one
        // is in flight. The definitive fix lives in useIfcLoader's
        // stale-session guard, but starting a superseded load at all is
        // wasteful, so skip it here. Read live from the store (not the effect
        // closure) to avoid a stale `loading` value.
        if (useViewerStore.getState().loading) {
          console.warn('[useFileCommands] ifc-lite:load-file ignored - a load is already in progress');
          return;
        }
        if (refuseWhileWorkflowBusy(t)) return;
        recordRecentFiles([{ name: file.name, size: file.size }]);
        void loadFile(file);
      }
    };
    // Federation variant: ADD the file to the current set instead of
    // replacing it (the compare tour loads demo revision B this way).
    const addHandler = (e: Event) => {
      const file = (e as CustomEvent<unknown>).detail;
      if (file instanceof File && !refuseWhileWorkflowBusy(t)) void addModel(file);
    };
    // Layer-stack variant: load a File[] as a composed .ifcx federation
    // (the Layers panel demo + tour dispatch this, see lib/layers/demo-stack).
    const stackHandler = (e: Event) => {
      const files = (e as CustomEvent<unknown>).detail;
      if (Array.isArray(files) && files.every((f) => f instanceof File) && files.length > 0 && !refuseWhileWorkflowBusy(t)) {
        loadFederatedIfcx(files as File[]).catch(logRefusedComposition);
      }
    };
    window.addEventListener('ifc-lite:load-file', handler);
    window.addEventListener('ifc-lite:add-model', addHandler);
    window.addEventListener('ifc-lite:load-layer-stack', stackHandler);
    return () => {
      window.removeEventListener('ifc-lite:load-file', handler);
      window.removeEventListener('ifc-lite:add-model', addHandler);
      window.removeEventListener('ifc-lite:load-layer-stack', stackHandler);
    };
  }, [loadFile, addModel, loadFederatedIfcx, t]);

  useAgentModelLoader(loadFile, addModel, loadFederatedIfcx);

  const hasModelsLoaded = useViewerStore(selectHasModelsLoaded);

  const routeOpenedFiles = useCallback((supportedFiles: File[], handles?: (FileSystemFileHandle | undefined)[]) => {
    // Every branch's load is refused under a workflow lease; say so before any clear.
    if (refuseWhileWorkflowBusy(t)) return;
    if (supportedFiles.length === 1) {
      void loadFile(supportedFiles[0], { kind: 'primary' }, { sourceHandle: handles?.[0] });
      return;
    }
    // A stack is one primary loadFile, which resets the scene itself once it commits (#12217); a stack
    // refused before that (not IFCX, a running workflow) leaves the open model in place.
    if (supportedFiles.every(isIfcxModelFile)) { loadFederatedIfcx(supportedFiles).catch(logRefusedComposition); return; }
    resetViewerState();
    clearAllModels();
    void loadFilesSequentially(supportedFiles, handles);
  }, [loadFile, loadFilesSequentially, loadFederatedIfcx, resetViewerState, clearAllModels, t]);

  const prepareAndOpen = usePreparedModelFileRoute(routeOpenedFiles);

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    // DXF reference underlays split off before model routing (issue #1782).
    const { dxfFiles, modelFiles } = splitDxfFiles(Array.from(files));
    if (dxfFiles.length > 0) ingestDxfFilesLazily(dxfFiles);

    // Filter to supported files (IFC, IFCX, GLB, point clouds)
    const supportedFiles = modelFiles.filter(file => isSupportedModelFile(file) || isModelSidecarFile(file));

    if (supportedFiles.length === 0) {
      if (modelFiles.length > 0) reportFileOpenRejected(modelFiles);
      e.target.value = '';
      return;
    }

    prepareAndOpen(supportedFiles);

    // Reset input so same files can be selected again
    e.target.value = '';
  }, [prepareAndOpen]);

  // Shared Add-Model routing. `handles` is positionally aligned with
  // `supportedFiles`, carrying a live FS Access handle per file (Chromium) so
  // each added model stays part of a refreshable federation.
  const addSupportedFiles = useCallback((
    supportedFiles: File[],
    handles?: (FileSystemFileHandle | undefined)[],
  ) => {
    if (supportedFiles.length === 0) return;
    // Every branch's load is refused under a workflow lease; an IFCX overlay would also reset the scene first.
    if (refuseWhileWorkflowBusy(t)) return;
    const newFilesAreIfcx = supportedFiles.every(isIfcxModelFile);
    const existingIsIfcx = isIfcxDataStore(ifcDataStore);

    // The re-composed stack is loaded as the only model, so beside others the file becomes a model of its own.
    if (newFilesAreIfcx && existingIsIfcx && !publishClosesModels(useViewerStore.getState())) {
      // Adding IFCX overlay(s) to existing IFCX model - re-compose with new layers
      console.log(`[toolbar] Adding ${supportedFiles.length} IFCX overlay(s) to existing IFCX model - re-composing`);
      // One that is still loading, or opened meanwhile, would be dropped: the file joins it as a model of its own.
      addIfcxOverlays(supportedFiles, { requireIdle: true, beforePrimaryReset: refuseBesideOtherModels, offerRetry: true }).catch((error: unknown) => {
        if (!(error instanceof CompositionBusy || error instanceof OpenBesideOthers)) return logRefusedComposition(error);
        toast.info(t('viewerShell.file.ifcxAddedAsModel'));
        return loadFilesSequentially(supportedFiles, handles);
      });
    } else if (newFilesAreIfcx && !existingIsIfcx && ifcDataStore) {
      // User trying to add IFCX to IFC4 model - won't work
      console.warn('[toolbar] Cannot add IFCX files to non-IFCX model');
      toast.error(t('viewerShell.file.ifcxOverlayRequiresIfcx'));
    } else {
      // Standard case - add as independent models (IFC4, GLB, or mixed)
      void loadFilesSequentially(supportedFiles, handles);
    }
  }, [loadFilesSequentially, addIfcxOverlays, ifcDataStore, t]);

  const prepareAndAdd = usePreparedModelFileRoute(addSupportedFiles);

  const handleAddModelSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    // DXF reference underlays split off before model routing (issue #1782).
    const { dxfFiles, modelFiles } = splitDxfFiles(Array.from(files));
    if (dxfFiles.length > 0) ingestDxfFilesLazily(dxfFiles);
    // <input> yields no live handle, so models added this way aren't refreshable.
    const supportedFiles = modelFiles.filter(file => isSupportedModelFile(file) || isModelSidecarFile(file));
    if (supportedFiles.length === 0 && modelFiles.length > 0) reportFileOpenRejected(modelFiles);
    else prepareAndAdd(supportedFiles);
    // Reset input so same files can be selected again
    e.target.value = '';
  }, [prepareAndAdd]);

  // Preferred Add-Model path: the picker captures a handle per file so the
  // resulting federation can be refreshed. Falls back to the hidden <input>.
  const handleAddModelClick = useCallback(async () => {
    if (useViewerStore.getState().loading) return;
    if (!supportsFileSystemAccess()) {
      addModelInputRef.current?.click();
      return;
    }
    const opened = await openIfcFilesWithHandles();
    if (!opened) return;
    // DXF reference underlays split off before model routing (issue #1782).
    const dxfPicked = opened.filter(o => isDxfFileName(o.file.name));
    if (dxfPicked.length > 0) ingestDxfFilesLazily(dxfPicked.map(o => o.file));
    const supported = opened.filter(o => isSupportedModelFile(o.file) || isModelSidecarFile(o.file));
    prepareAndAdd(supported.map(o => o.file), supported.map(o => o.handle));
  }, [prepareAndAdd]);

  // Open via the File System Access API when available (Chromium) so we capture
  // a live FileSystemFileHandle for each file — that handle is what lets the
  // Refresh button re-read the same file from disk later (issue #1345). Browsers
  // without the API fall back to the hidden <input type="file">.
  const handleOpenClick = useCallback(async () => {
    if (useViewerStore.getState().loading) return;
    if (!supportsFileSystemAccess()) {
      fileInputRef.current?.click();
      return;
    }
    const picked = await openIfcFilesWithHandles();
    if (!picked) return; // cancelled, unavailable, or picker failed
    // DXF reference underlays split off before model routing (issue #1782).
    const dxfPicked = picked.filter(o => isDxfFileName(o.file.name));
    if (dxfPicked.length > 0) ingestDxfFilesLazily(dxfPicked.map(o => o.file));
    // The picker keeps an "all files" option, so drop anything unsupported
    // before it reaches the load pipeline (matches the <input> + Add Model paths).
    const opened = picked.filter(o => isSupportedModelFile(o.file) || isModelSidecarFile(o.file));
    if (opened.length === 0) return;

    prepareAndOpen(opened.map(o => o.file), opened.map(o => o.handle));
  }, [prepareAndOpen]);

  // Refresh re-reads files from disk and re-parses them. Offered when EVERY
  // loaded model has a live FS Access handle (a single model, or a federation
  // fully opened via the picker/drag this session). Drag-drop on non-Chromium,
  // <input type="file">, cache-restored, and IFCX-composed models have no
  // handle, so a mixed session hides the button rather than risk dropping the
  // handle-less models during the rebuild.
  const canRefresh = useViewerStore(selectCanRefreshModels);

  const handleRefresh = useCallback(async () => {
    const targets = (Array.from(useViewerStore.getState().models.values()) as FederatedModel[])
      .filter((m): m is FederatedModel & { sourceHandle: FileSystemFileHandle } => Boolean(m.sourceHandle))
      .sort((a, b) => (a.loadedAt ?? 0) - (b.loadedAt ?? 0));
    if (targets.length === 0) return;
    if (refuseWhileWorkflowBusy(t)) return;

    // Re-read every handle BEFORE clearing anything, so a failed read never
    // leaves the viewer empty.
    const reads = await Promise.all(
      targets.map(async (m) => ({ model: m, fresh: await readFreshFile(m.sourceHandle) })),
    );
    const ok = reads.filter((r) => r.fresh) as { model: typeof targets[number]; fresh: File }[];
    const failedNames = reads.filter((r) => !r.fresh).map((r) => `"${r.model.name}"`);

    if (ok.length === 0) {
      toast.error(`Couldn't re-read ${failedNames.join(', ')}. Files may have moved, been deleted, or access was denied.`);
      return;
    }

    // A federation rebuild starts with clearAllModels(), so a partial read
    // would silently drop every failed model from the scene. Refuse instead:
    // the user keeps the loaded (stale) federation and gets told why.
    if (targets.length > 1 && failedNames.length > 0) {
      toast.error(`Refresh cancelled: couldn't re-read ${failedNames.join(', ')}. Keeping the loaded models.`);
      return;
    }

    // A workflow may have started while the reads (and any permission prompt) were pending.
    if (refuseWhileWorkflowBusy(t)) return;

    // Model tags die with the model; an explicit reload must keep them (#4215).
    const carry = captureModelTags(useViewerStore.getState());
    recordRecentFiles(ok.map((r) => ({ name: r.fresh.name, size: r.fresh.size })));
    void cacheFileBlobs(ok.map((r) => r.fresh));

    if (targets.length === 1) {
      // Await so the success toast only fires once the reload has completed.
      await loadFile(ok[0].fresh, { kind: 'primary' }, { sourceHandle: ok[0].model.sourceHandle });
      const reloadedId = useViewerStore.getState().activeModelId;
      if (reloadedId) restoreModelTags(useViewerStore.getState(), carry, ok[0].model.id, reloadedId);
    } else {
      // Rebuild from fresh bytes (id + order + state kept), holding the lease like Re-align so a flow run cannot refuse the remaining adds.
      const lease = startWorkflowRun('refresh');
      try {
        clearAllModels();
        for (const { fresh, model } of ok) {
          const { id, name, loadedAt, visible, collapsed, sourceHandle } = model;
          const reloadedId = await addModel(fresh, { name, modelId: id, loadedAt, visible, collapsed, sourceHandle, workflowOwner: lease.id });
          if (reloadedId) restoreModelTags(useViewerStore.getState(), carry, id, reloadedId);
          if (reloadedId && visible === false) useViewerStore.getState().setModelVisibility(id, false);
        }
      } finally { lease.release(); }
    }

    // Any failed read returned early above, so reaching here means every
    // targeted model was re-read and reloaded.
    toast.success(ok.length === 1 ? `Refreshed "${ok[0].fresh.name}"` : `Refreshed ${ok.length} models`);
  }, [loadFile, addModel, clearAllModels, t]);

  useFileHostRegistration({ handleOpenClick, handleAddModelClick, handleRefresh,
    openShareDialog: collabEnabled ? openShareDialog : undefined,
    preloadShareDialog: collabEnabled ? loadShareDialog : undefined, loadFile });

  const fileInputs = (
    <>
      {isFeatureEnabled('files.local') && <><HiddenFileInput
        id="file-input-open"
        ref={fileInputRef}
        accept={FILE_ACCEPT}
        multiple
        onChange={handleFileSelect}
      />
      <HiddenFileInput
        id="file-input-add"
        ref={addModelInputRef}
        accept={FILE_ACCEPT}
        multiple
        onChange={handleAddModelSelect}
      /></>}
      {collabEnabled && shareDialogOpen !== null && (
        <Suspense fallback={null}>
          <ShareDialog open={shareDialogOpen} onOpenChange={setShareDialogOpen} />
        </Suspense>
      )}
      <FederationSetupControlsHost />
    </>
  );

  return {
    fileInputs,
    openShareDialog,
    handleOpenClick,
    handleAddModelClick,
    handleRefresh,
    canRefresh,
    hasModelsLoaded,
  };
}
