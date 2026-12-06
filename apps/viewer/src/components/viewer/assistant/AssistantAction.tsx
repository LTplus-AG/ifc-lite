/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isFeatureEnabled } from '@/lib/features';
import { createContext, useContext, type ReactNode } from 'react';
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
import type { WorkspacePanelId } from '@/lib/panels/registry';

const PanelContext = createContext<WorkspacePanelId | null>(null);
/** Supplies the hosting panel id; the adapter register decides which source it discusses. */
export function AssistantSourceContext({ panel, children }: { panel: WorkspacePanelId; children: ReactNode }) {
  return <PanelContext.Provider value={panel}>{children}</PanelContext.Provider>;
}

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
  const panel = useContext(PanelContext);
  const { t } = useTranslation();
  // Subscribed so a Data validation side switch re-resolves the panel's subject.
  useValidationSourceChoice(s => s.choice);
  const source = useViewerStore(s => explicit ?? panelSource(panel, s));
  // Every panel's "Discuss with AI" entry comes through here, so this one check hides them all.
  if (!source || !isFeatureEnabled('ai.assistant')) return null;
  return {
    id: 'assistant',
    label: t(labelKey),
    icon: <MessageSquare className="h-4 w-4" />,
    onSelect: () => {
      replaceEvidence(captureEvidence(source));
      // The user's placement choice decides the host; the source panel stays visible or becomes the return target.
      openAssistant(panel ?? adapterFor(source).panelIds[0]);
    },
  };
}
