/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isFeatureEnabled } from '@/lib/features';
import type { WorkspacePanelId } from '@/lib/panels/registry';
import { MessageSquare } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import type { PanelHeaderAction } from '@/components/ui/panel-header';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useViewerStore } from '@/store';
import { useValidationSourceChoice } from '@/lib/validation/validation-source-choice';
import { captureEvidence, type AssistantSource } from '@/lib/assistant/evidence';
import { adapterFor, panelSource } from '@/lib/assistant/adapters/registry';
import { replaceEvidence } from '@/lib/assistant/conversation';
import { openAssistant } from '@/lib/assistant/placement';
import { useAssistantSourcePanel } from './assistant-source-context';

export { AssistantSourceContext } from './assistant-source-context';

/**
 * Discuss with AI for the panel's current source, or for an explicit `source`
 * when a panel hosts a second one (Flow's last run beside its graph).
 */
export function AssistantAction({ source, labelKey = 'assistant.explain' }: { source?: AssistantSource; labelKey?: TranslationKey } = {}) {
  const action = useAssistantAction({ source, labelKey });
  if (!action) return null;
  return <IconButton label={action.label} className="h-7 w-7" onClick={action.onSelect}>{action.icon}</IconButton>;
}

/** The same action as a shared panel header entry (`PanelHeader`); null while the panel has no source to discuss. */
export function useAssistantAction({ source: explicit, labelKey = 'assistant.explain' }: { source?: AssistantSource; labelKey?: TranslationKey } = {}): PanelHeaderAction | null {
  const panel = useAssistantSourcePanel();
  const { t } = useTranslation();
  // Subscribed so a Data validation side switch re-resolves the panel's subject.
  useValidationSourceChoice(s => s.choice);
  const source = useViewerStore(s => explicit ?? panelSource(panel, s));
  if (!source || !isFeatureEnabled('ai.assistant')) return null;
  return {
    id: 'assistant',
    label: t(labelKey),
    icon: <MessageSquare className="h-4 w-4" />,
    onSelect: () => discuss(source, panel),
  };
}

function discuss(source: AssistantSource, panel: WorkspacePanelId | null): void {
  replaceEvidence(captureEvidence(source));
  openAssistant(panel ?? adapterFor(source).panelIds[0]);
}

/** Resolve Clash vs duplicate scan from the same live state that supplies the evidence. */
export function discussPanel(panel: 'charts' | 'clash'): void {
  const source = panelSource(panel, useViewerStore.getState());
  if (source && isFeatureEnabled('ai.assistant')) discuss(source, panel);
}
