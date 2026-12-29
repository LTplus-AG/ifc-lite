/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RefObject } from 'react';
import { ArrowDown, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Spinner } from '@/components/ui/spinner';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled } from '@/lib/features';
import { extractCodeBlocks } from '@/lib/llm/code-extractor';
import type { ChatMessage } from '@/lib/llm/types';
import { ChatMessageComponent } from './ChatMessage';

const EXAMPLE_PROMPTS = [
  'Create a 3-story house with walls, slabs, and a gable roof',
  'Color all IfcWalls by their fire rating',
  'Export a quantity takeoff as CSV',
  'Create a skyscraper with 4x4 column grid, 30x40m, concrete shaft',
];

interface ChatToolReady {
  kind: 'bundle' | 'script';
  name?: string;
}

interface ChatMessageStreamProps {
  scrollRef: RefObject<HTMLDivElement | null>;
  messages: ChatMessage[];
  streamingContent: string;
  status: string;
  chatToolReady: ChatToolReady | null;
  showScrollBtn: boolean;
  onExampleClick: (prompt: string) => void;
  onFixError: (code: string, errorMsg: string) => void;
  onInstallToolReady: () => void;
  onDismissToolReady: () => void;
  onScrollToBottom: () => void;
}

export function ChatMessageStream({
  scrollRef,
  messages,
  streamingContent,
  status,
  chatToolReady,
  showScrollBtn,
  onExampleClick,
  onFixError,
  onInstallToolReady,
  onDismissToolReady,
  onScrollToBottom,
}: ChatMessageStreamProps) {
  const { t } = useTranslation();

  return (
    <>
      <div data-chat-messages className="flex-1 min-h-0 overflow-y-auto relative" ref={scrollRef}>
        {messages.length === 0 && !streamingContent && (
          <div className="flex flex-col justify-end min-h-full px-3 pb-2">
            <p className="text-xs text-muted-foreground mb-2">{t('chat.panel.emptyStateHint')}</p>
            <div className="flex flex-col gap-1">
              {EXAMPLE_PROMPTS.map((prompt) => (
                <Button
                  key={prompt}
                  type="button"
                  variant="ghost"
                  onClick={() => onExampleClick(prompt)}
                  className="h-auto justify-start text-xs text-left font-normal px-2.5 py-1.5 rounded border border-transparent hover:border-border hover:bg-muted/50 text-muted-foreground hover:text-foreground whitespace-normal"
                >
                  {prompt}
                </Button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => (
          <ChatMessageComponent key={msg.id} message={msg} onFixError={onFixError} />
        ))}

        {streamingContent && (
          <ChatMessageComponent
            message={{
              id: 'streaming',
              role: 'assistant',
              content: streamingContent,
              createdAt: Date.now(),
              codeBlocks: extractCodeBlocks(streamingContent),
            }}
            isStreaming
          />
        )}

        {status === 'sending' && (
          <div className="flex items-center gap-2 px-3 py-2 text-muted-foreground">
            <Spinner size="sm" />
            <span className="text-xs">{t('chat.panel.sendingIndicator')}</span>
          </div>
        )}

        {isFeatureEnabled('automate.extensions') && chatToolReady && status === 'idle' && (
          <div className="mx-3 my-3 rounded-lg border-2 border-primary bg-primary/10 p-3 shadow-sm ring-2 ring-primary/30">
            <div className="flex items-center gap-2 mb-1">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
                <Wrench className="h-4 w-4" />
              </div>
              <div className="text-sm font-semibold">
                {chatToolReady.kind === 'bundle'
                  ? t('chat.panel.bundleReadyTitle', { name: chatToolReady.name || t('chat.panel.defaultExtensionName') })
                  : t('chat.panel.scriptReadyTitle')}
              </div>
            </div>
            <p className="text-xs text-muted-foreground mb-2.5 pl-9">
              {t('chat.panel.installCtaPrefix')}{' '}
              <span className="font-medium text-foreground">{t('chat.panel.installCtaHighlight')}</span>.
            </p>
            <div className="flex items-center gap-2 pl-9">
              <Button size="sm" onClick={onInstallToolReady}>
                <Wrench className="mr-1 h-3.5 w-3.5" />
                {chatToolReady.kind === 'bundle' ? t('chat.panel.reviewInstallButton') : t('chat.panel.installAsToolButton')}
              </Button>
              <Button size="sm" variant="ghost" onClick={onDismissToolReady}>
                {t('chat.panel.notNowButton')}
              </Button>
            </div>
          </div>
        )}
      </div>

      {showScrollBtn && (
        <div className="absolute bottom-30 right-4 z-20">
          <IconButton
            label={t('chat.panel.scrollToBottomLabel')}
            variant="outline"
            size="icon-xs"
            onClick={onScrollToBottom}
            className="rounded-full shadow-md bg-background"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      )}
    </>
  );
}
