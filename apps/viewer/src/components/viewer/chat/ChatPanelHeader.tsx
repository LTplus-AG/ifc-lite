/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { KeyRound, Trash2, X, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { useTranslation } from '@/i18n';
import type { BYOKProvider } from '@/lib/llm/clipboard-detect';
import { ByokStreamingPill } from './ByokStreamingPill';
import { ModelSelector } from './ModelSelector';
import type { AuthoringTelemetry } from './chatTurnContext';

interface ChatPanelHeaderProps {
  activeModel: string;
  messageCount: number;
  authoringTelemetry: AuthoringTelemetry | null;
  hasAnyKey: boolean;
  modelSource: string;
  autoExecute: boolean;
  needsByokKey: boolean;
  needsAnthropicKey: boolean;
  byokModalOpen: boolean;
  showClearConfirm: boolean;
  onClearClick: () => void;
  onConfirmClear: () => void;
  onCancelClear: () => void;
  onOpenByokModal: (provider: BYOKProvider) => void;
  onToggleAutoExecute: () => void;
  onClose?: () => void;
}

export function ChatPanelHeader({
  activeModel,
  messageCount,
  authoringTelemetry,
  hasAnyKey,
  modelSource,
  autoExecute,
  needsByokKey,
  needsAnthropicKey,
  byokModalOpen,
  showClearConfirm,
  onClearClick,
  onConfirmClear,
  onCancelClear,
  onOpenByokModal,
  onToggleAutoExecute,
  onClose,
}: ChatPanelHeaderProps) {
  const { t } = useTranslation();

  return (
    <>
      <div className="flex items-center gap-0.5 px-2 py-1 border-b shrink-0">
        <IconButton
          label={t('common.clear')}
          size="icon-xs"
          onClick={onClearClick}
          disabled={messageCount === 0}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </IconButton>

        <ModelSelector />
        <ByokStreamingPill modelId={activeModel} className="ml-1" />
        {authoringTelemetry && (
          <span
            className="ml-1 text-xs uppercase tracking-wide font-semibold bg-primary/15 text-primary rounded px-1.5 py-0.5"
            title={t('chat.panel.authoringBadgeTooltip', { intent: authoringTelemetry.intent })}
          >
            {t('chat.panel.authoringBadge', {
              label: authoringTelemetry.intent === 'fork'
                ? t('chat.panel.authoringBadgeFork')
                : t('chat.panel.authoringBadgeAuthoring'),
              seconds: Math.round((Date.now() - authoringTelemetry.startedAt) / 1000),
            })}
          </span>
        )}
        <div className="flex-1" />

        <IconButton
          label={hasAnyKey ? t('chat.panel.manageKeysLabel') : t('chat.panel.addKeyLabel')}
          size="icon-xs"
          onClick={() => onOpenByokModal(modelSource === 'openai' ? 'openai' : 'anthropic')}
          className={hasAnyKey ? 'text-ok' : ''}
        >
          <KeyRound className="h-3.5 w-3.5" />
        </IconButton>

        <IconButton
          label={t('chat.panel.autoRunStatus', { state: autoExecute ? t('chat.panel.stateOn') : t('chat.panel.stateOff') })}
          size="icon-xs"
          onClick={onToggleAutoExecute}
          aria-pressed={autoExecute}
          className={autoExecute ? 'bg-foreground text-background hover:bg-foreground/90 hover:text-background' : 'text-muted-foreground'}
        >
          <Zap className="h-3.5 w-3.5" />
        </IconButton>

        {onClose && (
          <IconButton label={t('chat.panel.closeLabel')} size="icon-xs" onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </IconButton>
        )}
      </div>

      {needsByokKey && !byokModalOpen && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => onOpenByokModal(needsAnthropicKey ? 'anthropic' : 'openai')}
          className="h-auto w-full justify-start whitespace-normal rounded-none border-b bg-muted px-3 py-2 text-left text-xs font-normal hover:bg-accent flex items-center gap-2 [&_svg]:size-3.5"
        >
          <KeyRound className="h-3.5 w-3.5 text-warn" />
          <span>
            <strong>
              {t('chat.panel.keyNeededStrong', {
                provider: needsAnthropicKey ? t('chat.panel.providerAnthropic') : t('chat.panel.providerOpenai'),
              })}
            </strong>{' '}
            {t('chat.panel.keyNeededSuffix')}
          </span>
        </Button>
      )}

      {showClearConfirm && (
        <div className="px-3 py-2 bg-destructive/5 border-b flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">
            {t('chat.panel.clearConfirmPrompt', { count: messageCount })}
          </span>
          <Button variant="destructive" size="sm" onClick={onConfirmClear} className="h-5 px-2 text-xs">
            {t('chat.panel.clearConfirmButton')}
          </Button>
          <Button variant="ghost" size="sm" onClick={onCancelClear} className="h-5 px-2 text-xs">
            {t('common.cancel')}
          </Button>
        </div>
      )}
    </>
  );
}
