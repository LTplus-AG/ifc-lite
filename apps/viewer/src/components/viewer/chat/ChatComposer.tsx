/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ChangeEvent, ClipboardEvent, KeyboardEvent, RefCallback, RefObject } from 'react';
import { Image as ImageIcon, Paperclip, Send, Square, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/i18n';
import { shortcutLabel } from '@/lib/commands/shortcut-label';
import type { UsageInfo } from '@/lib/llm/stream-client';
import type { FileAttachment } from '@/lib/llm/types';

interface ChatComposerProps {
  inputRef: RefCallback<HTMLTextAreaElement>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  inputText: string;
  error: string | null;
  canContinue: boolean;
  showSupportEmail: boolean;
  attachments: FileAttachment[];
  attachmentAccept: string;
  canAttachInput: boolean;
  isActive: boolean;
  needsByokKey: boolean;
  needsAnthropicKey: boolean;
  displayUsage: UsageInfo | null;
  usageResetLabel: string;
  onInputChange: (value: string) => void;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste: (e: ClipboardEvent) => void;
  onFileUpload: (e: ChangeEvent<HTMLInputElement>) => void;
  onRemoveAttachment: (id: string) => void;
  onContinue: () => void;
  onStop: () => void;
  onSend: () => void;
}

export function ChatComposer({
  inputRef,
  fileInputRef,
  inputText,
  error,
  canContinue,
  showSupportEmail,
  attachments,
  attachmentAccept,
  canAttachInput,
  isActive,
  needsByokKey,
  needsAnthropicKey,
  displayUsage,
  usageResetLabel,
  onInputChange,
  onKeyDown,
  onPaste,
  onFileUpload,
  onRemoveAttachment,
  onContinue,
  onStop,
  onSend,
}: ChatComposerProps) {
  const { t } = useTranslation();

  return (
    <>
      {error && (
        <div className="px-3 py-1.5 bg-destructive/10 text-destructive text-xs border-t flex items-center justify-between gap-2">
          <span>{error}</span>
          <div className="flex items-center gap-2">
            {canContinue && (
              <Button variant="outline" size="sm" className="h-5 px-2 text-xs" onClick={onContinue}>
                {t('chat.panel.continueButton')}
              </Button>
            )}
            {showSupportEmail && (
              <a className="underline text-xs" href="mailto:louis@ltplus.com">
                {t('chat.panel.contactSupportLink')}
              </a>
            )}
          </div>
        </div>
      )}

      {attachments.length > 0 && (
        <div className="px-2 py-1 border-t flex flex-wrap gap-1">
          {attachments.map((a) => (
            <span key={a.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-muted text-xs">
              {a.isImage ? (
                <>
                  {a.imageBase64 && (
                    <img src={a.imageBase64} alt={a.name} className="h-6 w-6 object-cover rounded" />
                  )}
                  <ImageIcon className="h-3 w-3" />
                </>
              ) : (
                <Paperclip className="h-3 w-3" />
              )}
              {a.name}
              <IconButton
                label={t('chat.panel.removeAttachment', { name: a.name })}
                size="icon-xs"
                className="ml-0.5 h-4 w-4 p-0 hover:text-destructive"
                onClick={() => onRemoveAttachment(a.id)}
              >
                <X className="h-3 w-3" />
              </IconButton>
            </span>
          ))}
        </div>
      )}

      <div className="shrink-0 border-t p-2">
        <div className="flex items-end gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept={attachmentAccept}
            multiple
            onChange={onFileUpload}
            className="hidden"
          />
          <IconButton
            label={canAttachInput ? t('chat.panel.attachTooltipEnabled') : t('chat.panel.attachTooltipDisabled')}
            size="icon-xs"
            onClick={() => fileInputRef.current?.click()}
            disabled={!canAttachInput}
            className="shrink-0 mb-0.5"
          >
            <Paperclip className="h-3.5 w-3.5" />
          </IconButton>

          <textarea
            ref={inputRef}
            value={inputText}
            aria-label={t('chat.panel.messageLabel')}
            onChange={(e) => onInputChange(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder={needsByokKey
              ? t('chat.panel.placeholderNeedsKey', {
                  provider: needsAnthropicKey ? t('chat.panel.providerAnthropic') : t('chat.panel.providerOpenai'),
                })
              : t('chat.panel.placeholderDefault')}
            rows={1}
            className="flex-1 resize-none rounded-md border border-input bg-background text-foreground placeholder:text-muted-foreground px-3 py-1.5 text-sm min-h-8 max-h-30 focus:outline-none focus:ring-1 focus:ring-ring"
            style={{ height: 'auto', overflow: 'hidden' }}
            disabled={needsByokKey}
          />

          {isActive ? (
            <IconButton
              label={t('chat.panel.stopGeneratingTooltip')}
              size="icon-xs"
              onClick={onStop}
              className="shrink-0 mb-0.5"
            >
              <Square className="h-3.5 w-3.5" />
            </IconButton>
          ) : (
            <IconButton
              label={t('chat.panel.sendTooltip')}
              variant="default"
              size="icon-xs"
              onClick={onSend}
              disabled={!inputText.trim() || needsByokKey}
              className="shrink-0 mb-0.5"
            >
              <Send className="h-3.5 w-3.5" />
            </IconButton>
          )}
        </div>
        <div className="flex items-center justify-between mt-1 px-0.5">
          {isActive ? (
            <span className="text-xs text-muted-foreground">{t('chat.panel.streamingIndicator')}</span>
          ) : displayUsage ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="flex items-center gap-1.5 cursor-default">
                  <div className="w-12 h-1 bg-muted rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${displayUsage.pct >= 90 ? 'bg-danger-solid' : displayUsage.pct >= 70 ? 'bg-warn-solid' : 'bg-ok-solid'}`}
                      style={{ width: `${Math.min(100, displayUsage.pct)}%` }}
                    />
                  </div>
                  <span className="text-xs text-muted-foreground tabular-nums">{displayUsage.pct}%</span>
                </div>
              </TooltipTrigger>
              <TooltipContent>
                {displayUsage.type === 'credits'
                  ? t('chat.panel.usageCredits', { used: displayUsage.used, limit: displayUsage.limit, resetLabel: usageResetLabel })
                  : t('chat.panel.usageRequests', { used: displayUsage.used, limit: displayUsage.limit, resetLabel: usageResetLabel })}
              </TooltipContent>
            </Tooltip>
          ) : (
            <span className="text-xs text-muted-foreground">{t('chat.panel.shiftEnterHint')}</span>
          )}
          <span className="text-xs text-muted-foreground">{shortcutLabel('chat.focusInput')}</span>
        </div>
      </div>
    </>
  );
}
