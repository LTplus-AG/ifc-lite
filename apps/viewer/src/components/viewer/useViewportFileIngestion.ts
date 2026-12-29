/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { downloadedModelFile } from '@/lib/downloaded-model';
import { useCallback, useEffect, useRef } from 'react';
import { ingestDxfFilesLazily, isDxfFileName, splitDxfFiles } from '@/hooks/ingest/dxfSniff';
import { usePreparedModelFileRoute } from '@/hooks/ingest/usePreparedModelFileRoute';
import { reportFileOpenRejected } from '@/hooks/ingest/fileOpenRejected';
import { useReloadResume } from '@/hooks/useReloadResume';
import { startBlankModel } from '@/hooks/startBlankModel';
import { useAskBeforeReplacing } from '@/hooks/useAskBeforeReplacing';
import type { useIfc } from '@/hooks/useIfc';
import type { useWebGpuOpenGuard } from '@/hooks/useWebGpuOpenGuard';
import { useTranslation } from '@/i18n';
import { getViewerStoreApi, useViewerStore } from '@/store';
import {
  supportsFileSystemAccess,
  openIfcFilesWithHandles,
  handlesFromDataTransfer,
} from '@/services/file-system-access';
import { isModelSidecarFile, isSupportedModelFile } from '@/services/supported-model-files';
import {
  SOURCE_DOWNLOAD_EVENT,
  type SourceDownloadEvent,
  type SourceDownloadItem,
} from '@/services/sources/source-host';
import { ensureBuiltInSourceProviders, useOptionalSourceHost } from '@/services/sources/source-host-context';
import { recordDownloadedSourceFile } from '@/lib/sources/persistence';
import { sanitizeModelFilename } from '@/lib/export/download';
import { enqueueSourceLoad } from '@/lib/sources/loadQueue';
import { refuseWhileWorkflowBusy } from '@/lib/flow/workflow-busy-refusal';
import { markLoadIntent } from '@/lib/load-intent';
import { OpenModelsKept } from '@/lib/load-request';
import { toast } from '@/components/ui/toast';
import { useWindowFileDrop } from './useWindowFileDrop';
import { reloadActiveModelInPlace } from './reloadActiveModel';
import { useOpenModels } from './toolbar/useOpenModels';

type IfcLoaderApi = Pick<
  ReturnType<typeof useIfc>,
  'loadFile' | 'loadFilesSequentially' | 'loadFederatedIfcx' | 'addModel'
>;

type WebGpuOpenGuardApi = ReturnType<typeof useWebGpuOpenGuard>;

/**
 * Coordinates every viewport file-ingestion entry point: local picker / `<input>`,
 * full-window drag-and-drop, cloud source-download event batches, stale-reload
 * resume, blank-model creation, and in-place geometry-setting reloads.
 */
export function useViewportFileIngestion(
  { loadFile, loadFilesSequentially, loadFederatedIfcx, addModel }: IfcLoaderApi,
  { webgpu, guard: guardWebGpu }: WebGpuOpenGuardApi,
) {
  const { t } = useTranslation();
  const sourceHost = useOptionalSourceHost();
  const askBeforeReplacing = useAskBeforeReplacing();
  const viewerStoreApi = getViewerStoreApi();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { openFile, openOrAdd, makeRoom } = useOpenModels({ loadFile, loadFilesSequentially, loadFederatedIfcx });
  const prepareAndRoute = usePreparedModelFileRoute(openOrAdd);
  const loadWelcomeFile = useCallback(async (file: File) => {
    if (!await openFile(file, false)) throw new OpenModelsKept('The welcome screen stays open');
  }, [openFile]);

  // Cloud source providers (Dalux Build, etc.) download bytes outside the
  // viewer and hand them off via this event rather than calling addModel()
  // directly — keeps the sources UI decoupled from viewer internals.
  //
  // Batches are SERIALIZED through the shared source-load queue: a second
  // batch arriving while the first is still loading must not run
  // `resetViewerState()` / `clearAllModels()` mid-finalize, and two
  // `addModel` loops must never interleave (the WASM parser is not
  // thread-safe). Per-model syncs (syncSourceModel) route through the same
  // queue, so a Sync clicked mid-batch waits its turn too. "Are models
  // loaded?" is read from the store at run time, not from a closure captured
  // at dispatch time. Each item's buffer reference is dropped as soon as its
  // model has loaded so a large batch is not held in memory wholesale.
  useEffect(() => {
    const handleSourceDownload = (event: Event) => {
      const detail = (event as SourceDownloadEvent).detail;
      if (detail.items.length === 0) return;
      markLoadIntent();
      // Take ownership of the items and drop the event's own reference so
      // consumed buffers become collectable as the queue works through them.
      const batch: Array<SourceDownloadItem | null> = [...detail.items];
      detail.items.length = 0;

      void enqueueSourceLoad(async () => {
        try {
          if (refuseWhileWorkflowBusy(t)) return;
          if (!await makeRoom(batch.flatMap((item) => item ? [{ name: sanitizeModelFilename(item.name) }] : []))) return;

          if (sourceHost) {
            await ensureBuiltInSourceProviders(sourceHost).catch((error: unknown) => {
              console.warn('[sources] Failed to load built-in cloud providers for download batch:', error);
            });
          }
          for (let i = 0; i < batch.length; i++) {
            const item = batch[i];
            if (!item) continue;
            if (refuseWhileWorkflowBusy(t)) break; // a workflow took the lease between items
            batch[i] = null; // release the buffer once this iteration owns it
            // `item.name` comes from a remote provider's file listing — it is
            // untrusted input reaching a filename position (the File
            // constructor, the model name, and every toast below). Sanitize
            // once and use the sanitized value everywhere downstream.
            const safeName = sanitizeModelFilename(item.name);
            const file = downloadedModelFile(item.buffer, safeName);
            const providerTitle =
              sourceHost?.get(item.tag.provider)?.manifest.title ?? item.tag.provider;
            // Isolate per-item failures so one bad download never aborts remaining items in the batch.
            try {
              const modelId = await addModel(file, { name: safeName });
              if (modelId) {
                useViewerStore.getState().setSourceTag(modelId, item.tag);
                recordDownloadedSourceFile(item.tag, item.sourceFile);
                toast.success(t('notices.sources.loaded', { file: safeName, provider: providerTitle }));
              } else {
                toast.error(t('notices.sources.loadFailed', { file: safeName, provider: providerTitle }));
              }
            } catch (itemError) {
              console.error(`[sources] Failed to load ${safeName}:`, itemError);
              toast.error(t('notices.sources.loadFailed', { file: safeName, provider: providerTitle }));
            }
          }
        } catch (error) {
          console.error('[sources] Failed to load a source download batch:', error);
          toast.error(
            t('notices.sources.batchFailed', { reason: error instanceof Error ? error.message : t('bulkPropertyEditor.unknownError') }),
          );
        }
      });
    };

    window.addEventListener(SOURCE_DOWNLOAD_EVENT, handleSourceDownload);
    return () => window.removeEventListener(SOURCE_DOWNLOAD_EVENT, handleSourceDownload);
  }, [addModel, makeRoom, sourceHost, t]);

  // Window drops on any viewer chrome route through the same guarded loader.
  // Unsupported WebGPU reports through the shared load-error card (#5851).
  const handleDrop = useCallback((dataTransfer: DataTransfer) => {
    markLoadIntent(); // before any await: start-screen idle work stands down (load-intent.ts)
    // Capture live handles synchronously — the DataTransferItemList is neutered
    // once the drop event returns, so this must run before any await.
    const handlesPromise = handlesFromDataTransfer(dataTransfer);
    const droppedFiles = Array.from(dataTransfer.files);
    const attempt = () => {
      if (!guardWebGpu(attempt, { replay: 'free' })) return;
      const { dxfFiles, modelFiles: allDropped } = splitDxfFiles(droppedFiles);
      if (dxfFiles.length > 0) ingestDxfFilesLazily(dxfFiles);
      if (allDropped.length === 0) return;

      const supportedFiles = allDropped.filter(file => isSupportedModelFile(file) || isModelSidecarFile(file));
      if (supportedFiles.length === 0) {
        reportFileOpenRejected(allDropped);
        return;
      }

      void handlesPromise.then((opened) => {
        const supportedOpened = (opened ?? []).filter((o) => isSupportedModelFile(o.file) || isModelSidecarFile(o.file));
        const useHandles = supportedOpened.length > 0;
        const files = useHandles ? supportedOpened.map((o) => o.file) : supportedFiles;
        const handles = useHandles ? supportedOpened.map((o) => o.handle) : undefined;
        void prepareAndRoute(files, handles);
      });
    };
    attempt();
  }, [prepareAndRoute, guardWebGpu]);

  const isDragging = useWindowFileDrop(handleDrop, webgpu.supported);

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    markLoadIntent();
    e.target.value = '';
    const attempt = () => {
      if (!guardWebGpu(attempt, { replay: 'free' })) return;
      const { dxfFiles, modelFiles } = splitDxfFiles(files);
      if (dxfFiles.length > 0) ingestDxfFilesLazily(dxfFiles);
      const supportedFiles = modelFiles.filter(file => isSupportedModelFile(file) || isModelSidecarFile(file));
      if (supportedFiles.length > 0) void prepareAndRoute(supportedFiles);
      else reportFileOpenRejected(modelFiles);
    };
    attempt();
  }, [prepareAndRoute, guardWebGpu]);

  const handleOpenClick = useCallback(async () => {
    markLoadIntent();
    if (!guardWebGpu(() => { void handleOpenClick(); })) return;
    if (!supportsFileSystemAccess()) {
      fileInputRef.current?.click();
      return;
    }
    const opened = await openIfcFilesWithHandles();
    if (!opened) return;
    const dxfPicked = opened.filter((o) => isDxfFileName(o.file.name));
    if (dxfPicked.length > 0) ingestDxfFilesLazily(dxfPicked.map((o) => o.file));
    const supported = opened.filter((o) => isSupportedModelFile(o.file) || isModelSidecarFile(o.file));
    if (supported.length === 0) {
      reportFileOpenRejected(opened.map((o) => o.file));
      return;
    }
    prepareAndRoute(supported.map((o) => o.file), supported.map((o) => o.handle));
  }, [prepareAndRoute, guardWebGpu]);

  useReloadResume(webgpu.supported && !webgpu.checking, openOrAdd, () => { void handleOpenClick(); });

  const handleStartBlank = useCallback(async () => {
    markLoadIntent();
    if (!guardWebGpu(() => { void handleStartBlank(); }, { replay: 'on-retry' })) return;
    try { await startBlankModel(loadFile, askBeforeReplacing); }
    catch (error) {
      console.error('[ViewportContainer] Start blank failed', error);
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }, [guardWebGpu, loadFile, askBeforeReplacing]);

  const serverProcessedNotice = useCallback(() => toast.info(t('mergeLayersBanner.serverProcessed')), [t]);
  const handleGeometrySettingsReload = useCallback(() => {
    const reload = (file: File) => askBeforeReplacing([file], (guard) => reloadActiveModelInPlace((source, onReplaced) => loadFile(source, { kind: 'primary' }, {
      ...guard,
      onPrimaryReset: () => { onReplaced(); guard.onPrimaryReset(); },
      retryOperation: () => { void reload(file); },
    }), serverProcessedNotice, file));
    const file = viewerStoreApi.getState().getActiveModel()?.sourceFile;
    // Without it nothing is loaded in place of the model: the page is, and it has a question of its own.
    void (file ? reload(file) : reloadActiveModelInPlace(async () => {}, serverProcessedNotice));
  }, [askBeforeReplacing, loadFile, serverProcessedNotice, viewerStoreApi]);

  return {
    fileInputRef,
    isDragging,
    loadWelcomeFile,
    handleFileSelect,
    handleOpenClick,
    handleStartBlank,
    handleGeometrySettingsReload,
  };
}
