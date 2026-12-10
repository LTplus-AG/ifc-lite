/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Presentation views for `PlaygroundChat`: empty-state welcome prompts,
 * assistant/user message bubbles, and collapsible MCP tool-call cards.
 */

import { useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ChevronDown, ChevronRight, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { anthropicToolDefinitions, type LoadedPlaygroundModel } from './playground-dispatcher';
import type { ChatMessage, ChatToolCall } from './playground-conversation';
import { MARKDOWN_COMPONENTS } from './playground-markdown';
import { InlineDownload } from './playground-inline-download';

export function PlaygroundWelcome({
  model,
  onPickPrompt,
}: {
  model: LoadedPlaygroundModel | null;
  onPickPrompt: (p: string) => void;
}): ReactNode {
  const { t } = useTranslation();
  const starterPrompts = [
    t('mcp.playgroundChat.starterPrompt1'),
    t('mcp.playgroundChat.starterPrompt2'),
    t('mcp.playgroundChat.starterPrompt3'),
    t('mcp.playgroundChat.starterPrompt4'),
    t('mcp.playgroundChat.starterPrompt5'),
  ];
  return (
    <div className="flex h-full flex-col items-start justify-center gap-4">
      <div>
        <h2
          className="text-3xl leading-none tracking-tight"
          style={{ fontFamily: '"Instrument Serif", serif', fontStyle: 'italic' }}
        >
          {model ? t('mcp.playgroundChat.askAboutModel', { name: model.name }) : t('mcp.playgroundChat.loadModelAskAgent')}
        </h2>
        <p className="mt-2 max-w-md text-sm leading-snug text-scrim-foreground/60">
          {t('mcp.playgroundChat.toolsIntro', { count: anthropicToolDefinitions().length })}
        </p>
      </div>
      {model && (
        <div className="mt-2 flex flex-col gap-1.5">
          <span className="text-2xs uppercase tracking-widest text-scrim-foreground/40" style={{ fontFamily: '"JetBrains Mono", monospace' }}>
            {t('mcp.playgroundChat.try')}
          </span>
          <div className="flex flex-col gap-1.5">
            {starterPrompts.map((p) => (
              <Button
                key={p}
                type="button"
                variant="ghost"
                onClick={() => onPickPrompt(p)}
                className="h-auto justify-start p-0 text-left text-xs font-normal leading-snug text-scrim-foreground/80 underline-offset-4 hover:bg-transparent hover:text-ok hover:underline whitespace-normal"
              >
                ↳ {p}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function PlaygroundMessageView({ msg }: { msg: ChatMessage }): ReactNode {
  const { t } = useTranslation();
  if (msg.role === 'user') {
    return (
      <div className="flex flex-col items-end">
        <div className="max-w-5/6 rounded-md border border-scrim-foreground/10 bg-scrim-foreground/5 px-3 py-2 text-sm leading-snug">
          {msg.text}
        </div>
      </div>
    );
  }
  const lastDownloadIdx = new Map<string, number>();
  msg.toolCalls?.forEach((tc, i) => {
    const fid = tc.result?.download?.fileId;
    if (fid) lastDownloadIdx.set(fid, i);
  });
  return (
    <div className="flex flex-col items-start gap-2">
      {msg.toolCalls && msg.toolCalls.length > 0 && (
        <ul className="flex w-full flex-col gap-1.5">
          {msg.toolCalls.map((tc, i) => {
            const fid = tc.result?.download?.fileId;
            const showDownload = !fid || lastDownloadIdx.get(fid) === i;
            return (
              <li key={tc.id}>
                <ToolCallView call={tc} showDownload={showDownload} />
              </li>
            );
          })}
        </ul>
      )}
      {(msg.text || msg.displayTextKey) && (
        <div className="prose-playground max-w-full text-sm leading-relaxed text-scrim-foreground/95">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
            {msg.displayTextKey ? t(msg.displayTextKey) : msg.text}
          </ReactMarkdown>
          {msg.pending && <span className="ml-1 inline-block h-2 w-2 animate-pulse rounded-full bg-ok-solid" />}
        </div>
      )}
      {msg.pending && !msg.text && !msg.displayTextKey && msg.toolCalls && msg.toolCalls.length > 0 && (
        <div className="text-2xs text-scrim-foreground/40">{t('mcp.playgroundChat.composingAnswer')}</div>
      )}
      {msg.pending && !msg.text && !msg.displayTextKey && (!msg.toolCalls || msg.toolCalls.length === 0) && (
        <div className="text-2xs text-scrim-foreground/40">{t('mcp.playgroundChat.thinking')}</div>
      )}
    </div>
  );
}

export function ToolCallView({ call, showDownload = true }: { call: ChatToolCall; showDownload?: boolean }): ReactNode {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const isErr = call.result?.isError;
  const ms = call.finishedAt ? call.finishedAt - call.startedAt : null;
  const download = showDownload ? call.result?.download : undefined;
  return (
    <div
      className={cn(
        'rounded-md border text-xs',
        isErr ? 'border-danger-border/40 bg-danger-surface' : 'border-scrim-foreground/10 bg-scrim-foreground/5',
      )}
    >
      <Button
        type="button"
        variant="ghost"
        onClick={() => setOpen((o) => !o)}
        className="flex h-auto w-full items-center justify-start gap-2 rounded-none px-3 py-2 text-left font-normal hover:bg-scrim-foreground/5"
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Wrench size={12} className={isErr ? 'text-brand-red' : 'text-ok'} />
        <code className="font-mono text-xs" style={{ fontFamily: '"JetBrains Mono", monospace' }}>
          {call.name}
        </code>
        <span className="ml-auto inline-flex items-center gap-2 text-2xs text-scrim-foreground/40">
          {call.result == null ? (
            <Spinner size="xs" />
          ) : (
            <>
              {ms != null && <span style={{ fontFamily: '"JetBrains Mono", monospace' }}>{t('mcp.playgroundChat.msSuffix', { ms })}</span>}
              <span
                className={cn(
                  'rounded px-1 py-px uppercase tracking-widest',
                  isErr ? 'bg-brand-red/20 text-brand-red' : 'bg-ok-surface text-ok',
                )}
                style={{ fontFamily: '"JetBrains Mono", monospace' }}
              >
                {isErr ? call.result.errorCode ?? t('mcp.playgroundChat.statusError') : t('mcp.playgroundChat.statusOk')}
              </span>
            </>
          )}
        </span>
      </Button>
      {download && <InlineDownload download={download} />}
      {open && (
        <div className="border-t border-scrim-foreground/10 px-3 py-2.5">
          {Object.keys(call.args).length > 0 && (
            <>
              <div className="mb-1 text-2xs uppercase tracking-widest text-scrim-foreground/40" style={{ fontFamily: '"JetBrains Mono", monospace' }}>
                {t('mcp.playgroundChat.argsLabel')}
              </div>
              <pre
                className="mb-3 overflow-x-auto rounded bg-scrim/40 p-2 text-2xs"
                style={{ fontFamily: '"JetBrains Mono", monospace' }}
              >
                {JSON.stringify(call.args, null, 2)}
              </pre>
            </>
          )}
          {call.result && (
            <>
              <div className="mb-1 text-2xs uppercase tracking-widest text-scrim-foreground/40" style={{ fontFamily: '"JetBrains Mono", monospace' }}>
                {t('mcp.playgroundChat.resultLabel')}
              </div>
              <pre
                className={cn(
                  'overflow-x-auto whitespace-pre-wrap rounded p-2 text-2xs leading-snug',
                  isErr ? 'bg-brand-red/15 text-scrim-foreground' : 'bg-scrim/40 text-scrim-foreground/85',
                )}
                style={{ fontFamily: '"JetBrains Mono", monospace' }}
              >
                {call.result.textKey ? t(call.result.textKey) : call.result.text}
              </pre>
              {(call.result.hint || call.result.hintKey) && (
                <p className="mt-1.5 text-2xs italic text-scrim-foreground/50">
                  {call.result.hintKey ? t(call.result.hintKey) : call.result.hint}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
