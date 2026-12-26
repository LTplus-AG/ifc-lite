/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import { toast } from '@/components/ui/toast';
import { prepareModelFiles } from '@/hooks/ingest/usePreparedModelFileRoute';
import { EditedMeanwhile, useAskBeforeReplacing, type ReplaceGuard, type ReplaceModels } from '@/hooks/useAskBeforeReplacing';
import type { useIfcFederation } from '@/hooks/useIfcFederation';
import type { useIfcLoader } from '@/hooks/useIfcLoader';
import { useTranslation } from '@/i18n';
import { refuseWhileWorkflowBusy } from '@/lib/flow/workflow-busy-refusal';
import { recordRecentFiles } from '@/lib/recent-files';
import { refusalFrom, shownRefusal } from '@/lib/refusal';
import { isOneGeoRaster } from '@/lib/terrain-imagery/raster-bundle';
import { useViewerStore } from '@/store';
import { logRefusedComposition } from './useAddIfcxLayer';
import { isIfcxModelFile } from './useAgentModelLoader';

type Handles = (FileSystemFileHandle | undefined)[];
type Loaders = Pick<ReturnType<typeof useIfcLoader>, 'loadFile'>
  & Pick<ReturnType<typeof useIfcFederation>, 'loadFilesSequentially' | 'loadFederatedIfcx'>;

const reportError = (error: unknown) => { toast.error(shownRefusal(refusalFrom(error))); };
/** For files that replace nothing: added ones, and a raster draped on the open terrain. */
const NOTHING_GOES: ReplaceGuard = { beforePrimaryReset: () => {}, onPrimaryReset: () => {} };

/** Read now, not at render: a model that arrived during an await must be added to, not replaced (#4476). */
function hasOpenModels(): boolean {
  const { models, geometryResult } = useViewerStore.getState();
  return models.size > 0 || (geometryResult?.meshes?.length ?? 0) > 0;
}

/**
 * The one way to open files in place of the open models (`scripts/replacing-loads-reviewed-files.txt` lists what goes
 * around it). Each entry asks first when unexported edits would go (#14927), also in an empty viewer, where a
 * schedule can have outlived its model; and so does Retry: after a failed load the old models can be open and
 * edited again.
 */
export function useOpenModels({ loadFile, loadFilesSequentially, loadFederatedIfcx }: Loaders) {
  const { t } = useTranslation();
  const askBeforeReplacing = useAskBeforeReplacing();
  return useMemo(() => {
    /** Resolves to whether the open models were replaced. */
    const ask = async (files: readonly Pick<File, 'name'>[], replace: ReplaceModels): Promise<boolean> =>
      !refuseWhileWorkflowBusy(t) && askBeforeReplacing(files, replace);
    const loadOne = (file: File, handle: FileSystemFileHandle | undefined, guard: ReplaceGuard): Promise<void> =>
      loadFile(file, { kind: 'primary' }, {
        sourceHandle: handle,
        ...guard,
        retryOperation: () => { ask([file], (again) => loadOne(file, handle, again)).catch(reportError); },
      });
    const loadStack = (files: File[], { beforePrimaryReset, onPrimaryReset }: ReplaceGuard): Promise<unknown> =>
      loadFederatedIfcx(files, beforePrimaryReset, undefined, true, { onPrimaryReset, retry: () => openStack(files) }).catch((error: unknown) => {
        if (error instanceof EditedMeanwhile) toast.error(error.message);
        else logRefusedComposition(error);
      });
    /** For files that are then added one after the other. */
    const emptyViewer = ({ beforePrimaryReset, onPrimaryReset }: ReplaceGuard) => {
      beforePrimaryReset();
      const { resetViewerState, clearAllModels } = useViewerStore.getState();
      resetViewerState();
      clearAllModels();
      onPrimaryReset();
    };
    const load = async (files: File[], handles: Handles | undefined, guard: ReplaceGuard, asStack: boolean): Promise<void> => {
      // Every branch's load is refused under a workflow lease; say so before any clear.
      if (refuseWhileWorkflowBusy(t)) return;
      if (files.length === 1) await loadOne(files[0], handles?.[0], guard);
      // A stack is one primary loadFile, which resets the scene itself once it commits (#12217); a stack
      // refused before that (not IFCX, a running workflow) leaves the open model in place.
      else if (asStack && files.every(isIfcxModelFile)) await loadStack(files, guard);
      else {
        emptyViewer(guard);
        await loadFilesSequentially(files, handles);
      }
    };
    /** Open IFCX files as one layer stack. */
    const openStack = (files: File[]): Promise<boolean> => ask(files, (guard) => loadStack(files, guard));
    return {
      openStack,
      /** Open one file as it is, such as a recent one; a sample is not remembered as recent. */
      openFile: (file: File, remember = true): Promise<boolean> => ask([file], (guard) => {
        if (remember) recordRecentFiles([{ name: file.name, size: file.size }]);
        return loadOne(file, undefined, guard);
      }),
      /** Open picked files. `opening` runs once they may be opened, before the first one is read. */
      openPicked: async (files: File[], handles: Handles | undefined, opening: () => void): Promise<void> => {
        const open = async (guard: ReplaceGuard) => {
          opening();
          let loading: Promise<void> | undefined;
          await prepareModelFiles(files, handles, (prepared, aligned) => { loading = load(prepared, aligned, guard, true); });
          await loading;
        };
        try {
          if (!isOneGeoRaster(files)) await ask(files, open);
          else if (!refuseWhileWorkflowBusy(t)) await open(NOTHING_GOES);
        } catch (error) { reportError(error); }
      },
      /** Open prepared files in an empty viewer, or add them to the open models. Resolves to whether they were let in. */
      openOrAdd: async (files: File[], handles?: Handles): Promise<boolean> => {
        const open = async (guard: ReplaceGuard) => {
          if (!hasOpenModels()) { await load(files, handles, guard, false); return; }
          guard.onPrimaryReset(); // also when one arrived while the user was asked
          await loadFilesSequentially(files, handles);
        };
        try {
          if (!hasOpenModels() && !isOneGeoRaster(files)) return await ask(files, open);
          if (refuseWhileWorkflowBusy(t)) return false;
          await open(NOTHING_GOES);
          return true;
        } catch (error) { reportError(error); return false; }
      },
      /** Empty a viewer without models for files that are then added. Resolves to whether they may be. */
      makeRoom: async (files: readonly Pick<File, 'name'>[]): Promise<boolean> => hasOpenModels() || ask(files, async (guard) => {
        if (hasOpenModels()) guard.onPrimaryReset(); // while the user was asked: they are added to it
        else if (!refuseWhileWorkflowBusy(t)) emptyViewer(guard);
      }),
    };
  }, [askBeforeReplacing, loadFile, loadFilesSequentially, loadFederatedIfcx, t]);
}
