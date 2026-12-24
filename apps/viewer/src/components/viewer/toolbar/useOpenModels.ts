/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import { toast } from '@/components/ui/toast';
import { prepareModelFiles } from '@/hooks/ingest/usePreparedModelFileRoute';
import { EditedMeanwhile, useAskBeforeReplacing } from '@/hooks/useAskBeforeReplacing';
import type { useIfcFederation } from '@/hooks/useIfcFederation';
import type { useIfcLoader } from '@/hooks/useIfcLoader';
import { useTranslation } from '@/i18n';
import { refuseWhileWorkflowBusy } from '@/lib/flow/workflow-busy-refusal';
import { recordRecentFiles } from '@/lib/recent-files';
import { useViewerStore } from '@/store';
import { logRefusedComposition } from './useAddIfcxLayer';
import { isIfcxModelFile } from './useAgentModelLoader';

type Handles = (FileSystemFileHandle | undefined)[];
type Loaders = Pick<ReturnType<typeof useIfcLoader>, 'loadFile'>
  & Pick<ReturnType<typeof useIfcFederation>, 'loadFilesSequentially' | 'loadFederatedIfcx'>;

const reportError = (error: unknown) => { toast.error(error instanceof Error ? error.message : String(error)); };

/**
 * Open files in place of the open models. Each way in asks first when unexported edits would go (#14927), and so
 * does Retry: after a failed load the old models can be open and edited again.
 */
export function useOpenModels({ loadFile, loadFilesSequentially, loadFederatedIfcx }: Loaders) {
  const { t } = useTranslation();
  const askBeforeReplacing = useAskBeforeReplacing();
  return useMemo(() => {
    const loadStack = (files: File[], keepNewEdits: () => void) => {
      loadFederatedIfcx(files, keepNewEdits, undefined, true, { retry: () => openStack(files) }).catch((error: unknown) => {
        if (error instanceof EditedMeanwhile) toast.error(error.message);
        else logRefusedComposition(error);
      });
    };
    const load = (files: File[], handles: Handles | undefined, keepNewEdits: () => void) => {
      // Every branch's load is refused under a workflow lease; say so before any clear.
      if (refuseWhileWorkflowBusy(t)) return;
      if (files.length === 1) {
        void loadFile(files[0], { kind: 'primary' }, {
          sourceHandle: handles?.[0],
          beforePrimaryReset: keepNewEdits,
          retryOperation: () => { void askBeforeReplacing(files, (keep) => load(files, handles, keep)); },
        });
        return;
      }
      // A stack is one primary loadFile, which resets the scene itself once it commits (#12217); a stack
      // refused before that (not IFCX, a running workflow) leaves the open model in place.
      if (files.every(isIfcxModelFile)) { loadStack(files, keepNewEdits); return; }
      try { keepNewEdits(); } catch (error) { reportError(error); return; } // while the files were prepared
      const { resetViewerState, clearAllModels } = useViewerStore.getState();
      resetViewerState();
      clearAllModels();
      void loadFilesSequentially(files, handles);
    };
    /** Open IFCX files as one layer stack. */
    const openStack = async (files: File[]): Promise<void> => {
      if (!refuseWhileWorkflowBusy(t)) await askBeforeReplacing(files, (keepNewEdits) => loadStack(files, keepNewEdits));
    };
    return {
      openStack,
      /** Open one file as it is, such as a recent or a sample one. */
      openFile: async (file: File): Promise<void> => {
        if (refuseWhileWorkflowBusy(t)) return;
        await askBeforeReplacing([file], (keepNewEdits) => {
          recordRecentFiles([{ name: file.name, size: file.size }]);
          load([file], undefined, keepNewEdits);
        });
      },
      /** Open picked files. `opening` runs once they may be opened, before the first one is read. */
      openPicked: async (files: File[], handles: Handles | undefined, opening: () => void): Promise<void> => {
        if (refuseWhileWorkflowBusy(t)) return;
        await askBeforeReplacing(files, (keepNewEdits) => {
          opening();
          prepareModelFiles(files, handles, (prepared, aligned) => load(prepared, aligned, keepNewEdits)).catch(reportError);
        });
      },
    };
  }, [askBeforeReplacing, loadFile, loadFilesSequentially, loadFederatedIfcx, t]);
}
