/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light host for `FederationSetupControls` and `ModelTagsCommand`.
 *
 * Keeps the hidden `.federation.json` `<input type="file">` mounted so opening
 * a federation setup still activates the native file picker synchronously
 * inside the user click/keyboard gesture, while deferring the setup parser,
 * matcher, review dialog, and model-tag editor off the initial entry chunk.
 */

import { Suspense, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { isFeatureEnabled } from '@/lib/features';
import { lazyChunk } from '@/lib/lazy-chunk';
import { captureModelTagsRequest, EVENT_EDIT_MODEL_TAGS, type ModelTagsRequest } from '@/lib/model-tags/command-target';
import { useViewerStore } from '@/store';
import type { FederationSetupSnapshot } from '@/hooks/useFederationSetup';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';

const FederationSetupControls = lazyChunk(() =>
  import('./FederationSetupControls').then((m) => ({ default: m.FederationSetupControls })),
);
const ModelTagsCommand = lazyChunk(() =>
  import('./ModelTagsCommand').then((m) => ({ default: m.ModelTagsCommand })),
);

const EVENT_SAVE = 'ifc-lite:save-federation-setup';
const EVENT_OPEN = 'ifc-lite:open-federation-setup';
type SaveHandler = (snapshot: FederationSetupSnapshot) => void;

export function FederationSetupControlsHost() {
  const enabled = isFeatureEnabled('files.federation-setup');
  const setupFileInputRef = useRef<HTMLInputElement>(null);
  const pickSeqRef = useRef(0);
  const [pendingSetupFile, setPendingSetupFile] = useState<{ file: File; seq: number } | null>(null);
  const [saveRequested, setSaveRequested] = useState(false);
  const pendingSaves = useRef<FederationSetupSnapshot[]>([]);
  const saveHandler = useRef<SaveHandler | null>(null);
  const [tagsRequest, setTagsRequest] = useState<ModelTagsRequest | null>(null);

  const registerSaveHandler = useCallback((handler: SaveHandler) => {
    saveHandler.current = handler;
    for (const snapshot of pendingSaves.current.splice(0)) handler(snapshot);
    return () => { saveHandler.current = null; };
  }, []);

  const handleSetupFileSelected = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPendingSetupFile({ file, seq: ++pickSeqRef.current });
  }, []);

  useLayoutEffect(() => {
    const onEditTags = () => setTagsRequest(captureModelTagsRequest());
    window.addEventListener(EVENT_EDIT_MODEL_TAGS, onEditTags);
    if (!enabled) {
      return () => { window.removeEventListener(EVENT_EDIT_MODEL_TAGS, onEditTags); };
    }
    const onSave = () => {
      const { models, anchorModelIdOverride, georefMutations, modelTags, modelTagAssignments } = useViewerStore.getState();
      const snapshot = { models, anchorModelIdOverride, georefMutations, modelTags, modelTagAssignments };
      if (saveHandler.current) {
        saveHandler.current(snapshot);
      } else {
        pendingSaves.current.push(snapshot);
        setSaveRequested(true);
      }
    };
    const onOpen = () => setupFileInputRef.current?.click();
    window.addEventListener(EVENT_SAVE, onSave);
    window.addEventListener(EVENT_OPEN, onOpen);
    return () => {
      window.removeEventListener(EVENT_EDIT_MODEL_TAGS, onEditTags);
      window.removeEventListener(EVENT_SAVE, onSave);
      window.removeEventListener(EVENT_OPEN, onOpen);
    };
  }, [enabled]);

  const federationActive = enabled && (pendingSetupFile !== null || saveRequested);
  return (
    <>
      {enabled && (
        <HiddenFileInput
          ref={setupFileInputRef}
          accept=".json,application/json"
          onChange={handleSetupFileSelected}
        />
      )}
      {federationActive && (
        <Suspense fallback={null}>
          <FederationSetupControls
            hostManaged
            initialSetupFile={pendingSetupFile}
            registerSaveHandler={registerSaveHandler}
          />
        </Suspense>
      )}
      {tagsRequest && (
        <Suspense fallback={null}>
          <ModelTagsCommand request={tagsRequest} />
        </Suspense>
      )}
    </>
  );
}
