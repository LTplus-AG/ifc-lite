/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as translate } from '@/i18n/registry';
import { useCallback, useMemo, useState } from 'react';
import type { SourceFile } from '@ifc-lite/plugin-api';
import { useIfc } from '@/hooks/useIfc';
import { toast } from '@/components/ui/toast';
import { syncSourceModel } from '@/lib/sources/syncSourceModel';
import { useSourceHost } from '@/services/sources/source-host-context';
import { useViewerStore } from '@/store';
import type { SourceDownloadState } from '@/lib/sources/downloadProgress';
import { useSourceSyncProgress } from './SourceDownloadStatus';

interface UseLoadedSourceModelsOptions {
  /** Manifest name of the provider being browsed. */
  providerName: string;
  /** Project being browsed, or `null` before one is chosen. */
  projectId: string | null;
  /** Called after a successful re-sync so download records can be refreshed. */
  onSynced: () => void;
}

/**
 * Bridges the browser's file listing to the models already loaded in the
 * viewer: which listed files are open (and under what model names), and
 * re-syncing those models against the source's latest revision.
 *
 * Keeping this out of `SourceBrowser` is what lets the browser stay a pure
 * listing UI — the viewer store, the model registry and the source host are
 * reached only from here.
 */
export function useLoadedSourceModels({ providerName, projectId, onSynced }: UseLoadedSourceModelsOptions) {
  const sourceHost = useSourceHost();
  const { models, addModel, removeModel } = useIfc();
  const sourceTags = useViewerStore((s) => s.sourceTags);
  const [syncingFileIds, setSyncingFileIds] = useState<Set<string>>(new Set());

  const loadedModelIdsByFileId = useMemo(() => {
    const next = new Map<string, string[]>();
    if (!projectId) return next;

    for (const [modelId, tag] of sourceTags) {
      if (tag.provider !== providerName || tag.projectId !== projectId) {
        continue;
      }
      const current = next.get(tag.fileId);
      if (current) {
        current.push(modelId);
      } else {
        next.set(tag.fileId, [modelId]);
      }
    }

    return next;
  }, [projectId, providerName, sourceTags]);

  const loadedModelNamesByFileId = useMemo(() => {
    const next = new Map<string, string[]>();
    for (const [fileId, modelIds] of loadedModelIdsByFileId) {
      next.set(
        fileId,
        modelIds.map((modelId) => models.get(modelId)?.name).filter((name): name is string => Boolean(name)),
      );
    }
    return next;
  }, [loadedModelIdsByFileId, models]);

  // A file loaded as several models syncs them one after another, so at
  // most one of them is downloading at a time: that one is the row's ring.
  const syncProgress = useSourceSyncProgress();
  const syncStatesByFileId = useMemo(() => {
    const next = new Map<string, SourceDownloadState>();
    if (syncProgress.size === 0) return next;
    for (const [fileId, modelIds] of loadedModelIdsByFileId) {
      const state = modelIds.map((modelId) => syncProgress.get(modelId)).find((s) => s !== undefined);
      if (state) next.set(fileId, state);
    }
    return next;
  }, [loadedModelIdsByFileId, syncProgress]);

  const syncLoadedFile = useCallback(async (file: SourceFile) => {
    const loadedModelIds = loadedModelIdsByFileId.get(file.id);
    if (!loadedModelIds || loadedModelIds.length === 0) return;

    setSyncingFileIds((previous) => new Set(previous).add(file.id));
    try {
      let synced = 0;
      let lastLatestFileName: string | undefined;
      let lastProviderTitle: string | undefined;
      for (const modelId of loadedModelIds) {
        const tag = sourceTags.get(modelId);
        if (!tag) continue;

        const { latestFile } = await syncSourceModel({
          modelId,
          tag,
          sourceHost,
          addModel,
          removeModel,
        });
        synced += 1;
        lastLatestFileName = latestFile.name;
        lastProviderTitle = sourceHost.get(tag.provider)?.manifest.title ?? tag.provider;
      }
      onSynced();
      if (synced > 0 && lastLatestFileName && lastProviderTitle) {
        toast.success(
          synced === 1
            ? translate('notices.sources.synced', { file: lastLatestFileName, provider: lastProviderTitle })
            : translate('notices.sources.syncedModels', { count: synced, provider: lastProviderTitle }),
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : translate('notices.sources.syncFailed'));
    } finally {
      setSyncingFileIds((previous) => {
        const next = new Set(previous);
        next.delete(file.id);
        return next;
      });
    }
  }, [
    addModel,
    loadedModelIdsByFileId,
    onSynced,
    removeModel,
    sourceHost,
    sourceTags,
  ]);

  return { loadedModelNamesByFileId, syncingFileIds, syncStatesByFileId, syncLoadedFile };
}
