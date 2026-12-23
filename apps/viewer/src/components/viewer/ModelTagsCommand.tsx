/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Model Tags" from the command palette (#4215): the tag editor for the
 * active model, so tags can be put on a model in a ONE-model session too.
 * The hierarchy's Models section — where the row chips and the tag button
 * live — only exists once a federation has two models, and a coordinator
 * who tags "Structure" before adding the second file, or who reopens a
 * one-slot setup file, must still be able to see and edit it.
 *
 * Mounted once from `FederationSetupControls` (the tags travel in that
 * setup file) and driven by a window event, `ShareDialog`'s pattern, so the
 * palette entry stays a one-liner in the capped `CommandPalette`.
 */

import { resolve as translate } from '@/i18n/registry';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { captureModelTagsRequest, EVENT_EDIT_MODEL_TAGS, type ModelTagsRequest } from '@/lib/model-tags/command-target';
import { toast } from '@/components/ui/toast';
import { ModelTagEditor } from './hierarchy/ModelTagEditor';

export interface ModelTagsCommandProps {
  /** The target captured by the host when the window event fired. */
  request?: ModelTagsRequest;
}

export function ModelTagsCommand({ request }: ModelTagsCommandProps = {}) {
  const [target, setTarget] = useState<ModelTagsRequest['target']>(null);
  const handledRequest = useRef<ModelTagsRequest | undefined>(undefined);
  const hostManaged = request !== undefined;

  const openEditor = useCallback(({ target }: ModelTagsRequest) => {
    if (!target) {
      toast.error(translate('notices.tags.noModel'));
      return;
    }
    setTarget(target);
  }, []);

  useEffect(() => {
    if (hostManaged) return;
    const onEditTags = () => openEditor(captureModelTagsRequest());
    window.addEventListener(EVENT_EDIT_MODEL_TAGS, onEditTags);
    return () => window.removeEventListener(EVENT_EDIT_MODEL_TAGS, onEditTags);
  }, [hostManaged, openEditor]);

  useLayoutEffect(() => {
    if (request && request !== handledRequest.current) {
      handledRequest.current = request;
      openEditor(request);
    }
  }, [request, openEditor]);

  if (!target) return null;
  return <ModelTagEditor modelIds={[target.modelId]} modelName={target.modelName} onClose={() => setTarget(null)} />;
}
