/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The body of the Script panel: the script editor, or the parametric
 * definition editor, which loads when it is first chosen.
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
  // Only the script editor writes the script while it shows, so a change made
  // elsewhere (the assistant, a tour, a script opened from a list) wants to be seen.
  const script = useViewerStore((s) => s.scriptEditorContent);
  const scriptId = useViewerStore((s) => s.activeScriptId);
  const runs = useViewerStore((s) => s.scriptRunSeq);
  if (useChanged([script, scriptId, runs]) && mode !== 'script') setMode('script');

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
        {mode === 'script'
          ? <ScriptPanel />
          : <ChunkErrorBoundary label="Script panel"><Suspense fallback={null}><DefinitionPanel /></Suspense></ChunkErrorBoundary>}
      </div>
    </div>
  );
}
