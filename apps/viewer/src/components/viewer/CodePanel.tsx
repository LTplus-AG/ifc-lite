/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The body of the Script panel: the script editor, or the parametric
 * definition editor, which loads when it is first chosen. Both stay mounted,
 * the other one hidden: each keeps its undo history, and a script run or a
 * chat reply goes on while the definition editor shows.
 *
 * The body never gets lower than an editor can be used in: a lower host (the
 * bottom strip at its minimum, a small floating window) scrolls the panel.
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
import { CODE_PANEL_BAR_CLASS, CodePanelBarSlot } from './code-panel-bar';
import { ScriptPanel } from './ScriptPanel';

registerEnglish(paramDefinitionEn);

const DefinitionPanel = lazyChunk(() => import('./definition/DefinitionPanel').then((m) => ({ default: m.DefinitionPanel })));

export function CodePanel() {
  const { t } = useTranslation();
  const request = useViewerStore((s) => s.scriptViewRequest);
  const [mode, setMode] = useState(request.mode);
  const [definitionOpened, setDefinitionOpened] = useState(false);
  const [scriptBar, setScriptBar] = useState<HTMLElement | null>(null);
  const [definitionBar, setDefinitionBar] = useState<HTMLElement | null>(null);
  // Nothing in the definition editor touches these, so a change comes from
  // elsewhere (the assistant, a tour, the command palette) and wants to be seen:
  // the script, the start of a run, a chat prompt.
  const script = useViewerStore((s) => s.scriptEditorContent);
  const scriptId = useViewerStore((s) => s.activeScriptId);
  const runs = useViewerStore((s) => s.scriptRunEpoch);
  const prompt = useViewerStore((s) => s.chatPendingPrompt);
  const repair = useViewerStore((s) => s.chatPendingRepairRequest);
  const scriptChanged = useChanged([script, scriptId, runs, prompt, repair]);
  if (useChanged([request])) setMode(request.mode);
  else if (scriptChanged && mode !== 'script') setMode('script');
  if (mode === 'definition' && !definitionOpened) setDefinitionOpened(true);

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-background">
      <div className={CODE_PANEL_BAR_CLASS}>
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
        <div ref={setScriptBar} className="contents" hidden={mode !== 'script'} />
        <div ref={setDefinitionBar} className="contents" hidden={mode !== 'definition'} />
      </div>
      {/* Six lines of code (`min-h-34` in both editors) and an open Output (`min-h-16`). */}
      <div className="relative min-h-50 flex-1">
        <div className="absolute inset-0" hidden={mode !== 'script'}>
          {scriptBar && <CodePanelBarSlot value={scriptBar}><ScriptPanel /></CodePanelBarSlot>}
        </div>
        {definitionOpened && (
          <div className="absolute inset-0" hidden={mode !== 'definition'}>
            <CodePanelBarSlot value={definitionBar}>
              <ChunkErrorBoundary label="Script panel"><Suspense fallback={null}><DefinitionPanel /></Suspense></ChunkErrorBoundary>
            </CodePanelBarSlot>
          </div>
        )}
      </div>
    </div>
  );
}
