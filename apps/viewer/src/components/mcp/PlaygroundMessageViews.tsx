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
import { PlainButton } from '@/components/ui/plain-button';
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
  const STARTER_PROMPTS = [t('mcp.playgroundChat.starterPrompt1'), t('mcp.playgroundChat.starterPrompt2'), t('mcp.playgroundChat.starterPrompt3'), t('mcp.playgroundChat.starterPrompt4'), t('mcp.playgroundChat.starterPrompt5')];
  return (
    <div className="flex h-full flex-col items-start justify-center gap-4">
      <div>
        <h2
          className="text-3xl leading-none tracking-tight"
          style={{ fontFamily: '"Instrument Serif", serif', fontStyle: 'italic' }}
        >
          {model ? t('mcp.playgroundChat.askAboutModel', { name: model.name }) : t('mcp.playgroundChat.loadModelAskAgent')}
        </h2>
        <p className="mt-2 max-w-md text-sm leading-snug text-stage-light/60">
          {t('mcp.playgroundChat.toolsIntro', { count: anthropicToolDefinitions().length })}
        </p>
      </div>
      {model && (
        <div className="mt-2 flex flex-col gap-1.5">
          <span className="text-2xs uppercase tracking-stage-caps-22 text-stage-light/40" style={{ fontFamily: '"JetBrains Mono", monospace' }}>
            {t('mcp.playgroundChat.try')}
          </span>
          <div className="flex flex-col gap-1.5">
            {STARTER_PROMPTS.map((p) => (
              <PlainButton
                key={p}
                onClick={() => onPickPrompt(p)}
                className="text-left text-xs leading-snug text-stage-light/80 underline-offset-4 hover:text-stage-accent hover:underline"
              >
                ↳ {p}
              </PlainButton>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── message render ────────────────────────────────────────────────────────

export function PlaygroundMessageView({ msg }: { msg: ChatMessage }): ReactNode {
  const { t } = useTranslation();
  if (msg.role === 'user') {
    return (
      <div className="flex flex-col items-end">
        <div className="max-w-17/20 rounded-md border border-stage-light/10 bg-stage-light/4 px-3 py-2 text-sm leading-snug">
          {msg.text}
        </div>
      </div>
    );
  }
  // The auto-staged BCF bundle reuses ONE fileId across many tool calls
  // (topic_create → topic_update → viewpoint_create → bcf_export all bump
  // the same blob). Render the inline `Get .bcf` pill only on the LAST
  // call that produced each fileId, otherwise we get a wall of duplicate
  // download buttons that all point at the same artifact.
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
        <div className="prose-playground max-w-19/20 text-sm leading-relaxed text-stage-light/95">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
            {msg.displayTextKey ? t(msg.displayTextKey) : msg.text}
          </ReactMarkdown>
          {msg.pending && <span className="ml-1 inline-block h-2 w-2 animate-pulse rounded-full bg-stage-accent" />}
        </div>
      )}
      {msg.pending && !msg.text && !msg.displayTextKey && msg.toolCalls && msg.toolCalls.length > 0 && (
        <div className="text-2xs text-stage-light/40">{t('mcp.playgroundChat.composingAnswer')}</div>
      )}
      {msg.pending && !msg.text && !msg.displayTextKey && (!msg.toolCalls || msg.toolCalls.length === 0) && (
        <div className="text-2xs text-stage-light/40">{t('mcp.playgroundChat.thinking')}</div>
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
        isErr ? 'border-stage-danger/40 bg-stage-danger/4' : 'border-stage-light/10 bg-stage-light/2.5',
      )}
    >
      <PlainButton
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Wrench size={12} className={isErr ? 'text-stage-danger-400' : 'text-stage-accent'} />
        <code className="font-mono text-xs" style={{ fontFamily: '"JetBrains Mono", monospace' }}>
          {call.name}
        </code>
        <span className="ml-auto inline-flex items-center gap-2 text-2xs text-stage-light/40">
          {call.result == null ? (
            <Spinner size="xs" />
          ) : (
            <>
              {ms != null && <span style={{ fontFamily: '"JetBrains Mono", monospace' }}>{t('mcp.playgroundChat.msSuffix', { ms })}</span>}
              <span
                className={cn(
                  'rounded px-1 py-px uppercase tracking-stage-caps-15',
                  isErr ? 'bg-stage-danger/15 text-stage-danger-300' : 'bg-stage-accent/15 text-stage-accent',
                )}
                style={{ fontFamily: '"JetBrains Mono", monospace' }}
              >
                {isErr ? call.result.errorCode ?? t('mcp.playgroundChat.statusError') : t('mcp.playgroundChat.statusOk')}
              </span>
            </>
          )}
        </span>
      </PlainButton>
      {/* Inline download offer — present whenever the tool produced an
          artifact. Lives between the header and the collapsible details so
          it's never hidden behind a "click to expand" gesture. The
          download is opt-in: it ONLY fires when this button is clicked. */}
      {download && <InlineDownload download={download} />}
      {open && (
        <div className="border-t border-stage-light/10 px-3 py-2.5">
          {Object.keys(call.args).length > 0 && (
            <>
              <div className="mb-1 text-2xs uppercase tracking-stage-caps-22 text-stage-light/40" style={{ fontFamily: '"JetBrains Mono", monospace' }}>
                {t('mcp.playgroundChat.argsLabel')}
              </div>
              <pre
                className="mb-3 overflow-x-auto rounded bg-stage-shade/40 p-2 text-2xs"
                style={{ fontFamily: '"JetBrains Mono", monospace' }}
              >
                {JSON.stringify(call.args, null, 2)}
              </pre>
            </>
          )}
          {call.result && (
            <>
              <div className="mb-1 text-2xs uppercase tracking-stage-caps-22 text-stage-light/40" style={{ fontFamily: '"JetBrains Mono", monospace' }}>
                {t('mcp.playgroundChat.resultLabel')}
              </div>
              <pre
                className={cn(
                  'overflow-x-auto whitespace-pre-wrap rounded p-2 text-2xs leading-snug',
                  isErr ? 'bg-stage-danger/10 text-stage-danger-200' : 'bg-stage-shade/40 text-stage-light/85',
                )}
                style={{ fontFamily: '"JetBrains Mono", monospace' }}
              >
                {call.result.textKey ? t(call.result.textKey) : call.result.text}
              </pre>
              {(call.result.hint || call.result.hintKey) && (
                <p className="mt-1.5 text-2xs italic text-stage-light/50">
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
