/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useState } from 'react';
import type { ParametricOccurrence, ParametricScene } from '@ifc-lite/ifcx';
import { ifcxParamEvaluator } from '@/hooks/ingest/ifcxParamEvaluation';
import { createViewerDraftActions } from '@/lib/param-draft/viewer';
import { openPanelDraft } from '@/lib/param-panel/local-draft';
import { createOccurrencePreview } from '@/lib/param-panel/occurrence-preview';
import { openPanelSession, type PanelServices, type PanelSession } from '@/lib/param-panel/session';
import { createValuesClient } from '@/lib/param-panel/values-client';

export interface ParamPanelProps { modelId: string; expressId: number; scene: ParametricScene; services?: OpenServices }

/** What the panel works with, ended by `dispose`. A test passes its own. */
type OpenServices = (modelId: string, expressId: number, scene: ParametricScene) => Omit<PanelServices, 'draft'> & {
  draftActions?: ReturnType<typeof createViewerDraftActions>;
  dispose(): void;
};

// Shared across panel mounts. Draft actions forget the overlay when its store goes away.
let pageDraft: ReturnType<typeof createViewerDraftActions> | undefined;

const pageServices: OpenServices = (modelId, expressId, scene) => {
  const checker = createValuesClient();
  pageDraft ??= createViewerDraftActions();
  return {
    checker, evaluator: ifcxParamEvaluator, preview: createOccurrencePreview(modelId, expressId, scene),
    draftActions: pageDraft, dispose: checker.dispose,
  };
};

interface Opened { modelId: string; expressId: number; scene: ParametricScene; occurrence: ParametricOccurrence; session?: PanelSession; error?: string }

export function useParamPanelSession({ modelId, expressId, scene, services = pageServices }: ParamPanelProps) {
  const [opened, setOpened] = useState<Opened>();
  useEffect(() => {
    const occurrence = scene.occurrence(expressId);
    if (!occurrence) return undefined;
    const next: Opened = { modelId, expressId, scene, occurrence };
    const used = occurrence.definitionJson ? services(modelId, expressId, scene) : undefined;
    try {
      if (used) {
        const draft = used.draftActions && openPanelDraft(used.draftActions, modelId, expressId, scene);
        next.session = openPanelSession(scene, occurrence, { ...used, draft });
      }
    } catch (error) {
      next.error = error instanceof Error ? error.message : String(error);
    }
    // A session holds a worker and what the 3D view draws, so it is opened and ended with the effect.
    // eslint-disable-next-line react/set-state-in-effect
    setOpened(next);
    return () => {
      if (next.session) next.session.dispose();
      else used?.preview.dispose();
      used?.dispose();
    };
  }, [modelId, expressId, scene, services]);

  // The session of the selection before this one has ended.
  if (!opened || opened.modelId !== modelId || opened.expressId !== expressId || opened.scene !== scene) return undefined;
  return opened;
}
