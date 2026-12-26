/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useRef } from 'react';
import { MessageSquare } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import type { PanelHeaderAction } from '@/components/ui/panel-header';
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
  const pending = useRef<Promise<unknown> | null>(null);
  useEffect(() => () => { pending.current = null; }, [panel]);

  if ((panel !== 'charts' && panel !== 'clash') || !isFeatureEnabled('ai.assistant')) return null;
  return {
    id: 'assistant',
    label: t('assistant.explain'),
    icon: <MessageSquare className="h-4 w-4" />,
    onSelect: () => {
      if (pending.current) return;
      const request = import('./AssistantAction');
      pending.current = request;
      void request.then(({ discussPanel }) => {
        if (pending.current === request) discussPanel(panel);
      }).catch((error: unknown) => handleChunkImportError(error, 'assistant-action'))
        .finally(() => { if (pending.current === request) pending.current = null; });
    },
  };
}

export function DeferredAssistantAction() {
  const action = useDeferredAssistantAction();
  if (!action) return null;
  return <IconButton label={action.label} className="h-7 w-7" onClick={action.onSelect}>{action.icon}</IconButton>;
}
