/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The body of the Script panel: the script editor, or the parametric
 * definition editor, which loads when it is first chosen. Both stay mounted,
 * the other one hidden: each keeps its undo history, and a script run or a
 * chat reply goes on while the definition editor shows.
 */

import { Suspense, useState } from 'react';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useChanged } from '@/hooks/useChanged';
import { useTranslation } from '@/i18n';
import { registerEnglish } from '@/i18n/registry';
import { paramDefinitionEn } from '@/i18n/catalogues/param-definition.en';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useViewerStore } from '@/store';
import { ScriptPanel } from './ScriptPanel';

registerEnglish(paramDefinitionEn);

const DefinitionPanel = lazyChunk(() => import('./definition/DefinitionPanel').then((m) => ({ default: m.DefinitionPanel })));

export function CodePanel() {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'script' | 'definition'>('script');
  const [definitionOpened, setDefinitionOpened] = useState(false);
  // Nothing in the definition editor touches these, so a change comes from
  // elsewhere (the assistant, a tour, the command palette) and wants to be seen:
  // the script, the start of a run, a request for the panel, a chat prompt.
  const script = useViewerStore((s) => s.scriptEditorContent);
  const scriptId = useViewerStore((s) => s.activeScriptId);
  const runs = useViewerStore((s) => s.scriptRunEpoch);
  const requests = useViewerStore((s) => s.scriptViewRequests);
  const prompt = useViewerStore((s) => s.chatPendingPrompt);
  const repair = useViewerStore((s) => s.chatPendingRepairRequest);
  if (useChanged([script, scriptId, runs, requests, prompt, repair]) && mode !== 'script') setMode('script');
  if (mode === 'definition' && !definitionOpened) setDefinitionOpened(true);

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="shrink-0 border-b px-2 py-1">
        <SegmentedControl
          size="sm"
          label={t('paramDefinition.mode')}
          value={mode}
          onValueChange={setMode}
          options={[
            { value: 'script', label: t('paramDefinition.mode.script') },
            { value: 'definition', label: t('paramDefinition.mode.definition') },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1">
        <div className="h-full" hidden={mode !== 'script'}><ScriptPanel /></div>
        {definitionOpened && (
          <div className="h-full" hidden={mode !== 'definition'}>
            <ChunkErrorBoundary label="Script panel"><Suspense fallback={null}><DefinitionPanel /></Suspense></ChunkErrorBoundary>
          </div>
        )}
      </div>
    </div>
  );
}
