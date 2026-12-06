/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy host for `FederationSetupControls` and `ModelTagsCommand`. Keeps
 * federation-setup JSON parsing and `ModelTagEditor` (`@ifc-lite/rules`) off
 * the cold boot bundle until the user triggers Save/Open Federation Setup or
 * Model Tags. Preserves synchronous browser file-picker activation for
 * `ifc-lite:open-federation-setup`.
 */

import { Suspense, useCallback, useEffect, useState } from 'react';
import { isFeatureEnabled } from '@/lib/features';
import { lazyChunk } from '@/lib/lazy-chunk';

const EVENT_SAVE = 'ifc-lite:save-federation-setup';
const EVENT_OPEN = 'ifc-lite:open-federation-setup';
const EVENT_EDIT_MODEL_TAGS = 'ifc-lite:edit-model-tags';

export interface FederationSetupPendingTrigger {
  kind: 'save' | 'edit-tags' | 'open-file';
  file?: File;
}

const FederationSetupControls = lazyChunk(() =>
  import('./FederationSetupControls').then((m) => ({ default: m.FederationSetupControls })),
);

export function FederationSetupControlsHost() {
  const enabled = isFeatureEnabled('files.federation-setup');
  const [activated, setActivated] = useState(false);
  const [pending, setPending] = useState<FederationSetupPendingTrigger | null>(null);

  useEffect(() => {
    if (activated) return;
    const onSave = () => {
      if (!enabled) return;
      setPending({ kind: 'save' });
      setActivated(true);
    };
    const onOpen = () => {
      if (!enabled) return;
      // Open synchronously inside the user gesture so the browser allows the file picker.
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.onchange = () => {
        const file = input.files?.[0];
        if (!file) return;
        setPending({ kind: 'open-file', file });
        setActivated(true);
      };
      input.click();
    };
    const onEditTags = () => {
      setPending({ kind: 'edit-tags' });
      setActivated(true);
    };
    window.addEventListener(EVENT_SAVE, onSave);
    window.addEventListener(EVENT_OPEN, onOpen);
    window.addEventListener(EVENT_EDIT_MODEL_TAGS, onEditTags);
    return () => {
      window.removeEventListener(EVENT_SAVE, onSave);
      window.removeEventListener(EVENT_OPEN, onOpen);
      window.removeEventListener(EVENT_EDIT_MODEL_TAGS, onEditTags);
    };
  }, [activated, enabled]);

  const clearPending = useCallback(() => setPending(null), []);

  if (!activated) return null;

  return (
    <Suspense fallback={null}>
      <FederationSetupControls pendingTrigger={pending} onPendingTriggerHandled={clearPending} />
    </Suspense>
  );
}
