/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MessageSquare } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import type { PanelHeaderAction } from '@/components/ui/panel-header';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled } from '@/lib/features';
import { handleChunkImportError } from '@/lib/lazy-chunk';
import { useAssistantSourcePanel } from './assistant-source-context';

/**
 * #15338: Charts and Clash always have a discussion source. The evidence
 * adapters (including the duplicate-scan choice) are needed only on intent.
 */
export function useDeferredAssistantAction(): PanelHeaderAction | null {
  const panel = useAssistantSourcePanel();
  const { t } = useTranslation();
  const discussion = useAsyncRun({ key: panel });

  if ((panel !== 'charts' && panel !== 'clash') || !isFeatureEnabled('ai.assistant')) return null;
  return {
    id: 'assistant',
    label: t('assistant.explain'),
    icon: <MessageSquare className="h-4 w-4" />,
    onSelect: () => {
      void discussion.start(async ({ isCurrent }) => {
        try {
          const { discussPanel } = await import('./AssistantAction');
          if (isCurrent()) discussPanel(panel);
        } catch (error) {
          handleChunkImportError(error, 'assistant-action');
        }
      });
    },
  };
}

export function DeferredAssistantAction() {
  const action = useDeferredAssistantAction();
  if (!action) return null;
  return <IconButton label={action.label} className="h-7 w-7" onClick={action.onSelect}>{action.icon}</IconButton>;
}
