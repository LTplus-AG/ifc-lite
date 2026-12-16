/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Key } from 'lucide-react';
import type { BYOKProvider } from '@/lib/llm/clipboard-detect';
import { useTranslation } from '@/i18n';
import { ApiKeysSection } from '../settings/ApiKeysSection';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface ByokKeyModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialProvider?: BYOKProvider;
  /**
   * Per provider, the file that sends that provider's key on this surface,
   * relative to `apps/viewer/src`. The audit link is this modal's whole point,
   * so it has to name the code that actually runs — and a surface can differ
   * for one provider and not another: the MCP playground drives its own
   * Anthropic loop but never issues an OpenAI request at all, so its OpenAI tab
   * must keep the default. Unlisted providers fall back to `stream-direct.ts`.
   */
  requestSource?: Partial<Record<BYOKProvider, string>>;
}

export function ByokKeyModal({
  open,
  onOpenChange,
  initialProvider = 'anthropic',
  requestSource,
}: ByokKeyModalProps) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Key className="h-4 w-4" />
            {t('chatByok.keyModal.title')}
          </DialogTitle>
          <DialogDescription>
            {t('chatByok.keyModal.description')}
          </DialogDescription>
        </DialogHeader>

        <ApiKeysSection key={initialProvider} initialProvider={initialProvider} requestSource={requestSource} playground />
      </DialogContent>
    </Dialog>
  );
}
