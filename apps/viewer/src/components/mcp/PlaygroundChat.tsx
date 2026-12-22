/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Streams the playground conversation and dispatches MCP tool calls. */

import { useChanged } from '@/hooks/useChanged';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { modelSwapNotice, type SwapModelRef } from './playground-model-swap.js';
import { anthropicErrorMessage } from '@/lib/llm/anthropic-client';
import { ArrowUp, Paperclip, RefreshCcw, Square, X } from 'lucide-react';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { PlainButton } from '@/components/ui/plain-button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { resolveLiveMessage, type LiveTranslationMessage } from '@/i18n/live-message';
import { getApiKeys, subscribeApiKeys, type ApiKeyConfig } from '@/services/api-keys';
import { getPlaygroundModel, setPlaygroundModel, subscribePlaygroundModel } from '@/services/playground-model';
import { getByokModelsForSource } from '@/lib/llm/models';
import { ByokKeyModal } from '@/components/viewer/chat/ByokKeyModal';
import { PLAYGROUND_REQUEST_SOURCE } from '@/components/viewer/chat/byok-audit-sources';
import { anthropicToolDefinitions, type DispatchContext, type LoadedPlaygroundModel } from './playground-dispatcher';
import { formatBytes as formatFileBytes } from './playground-files';
import { playgroundUploads, usePlaygroundUploads, mergeAttachmentNames, resolveAttachments, type UploadedFile } from './playground-uploads';
import { runConversation, type ChatMessage } from './playground-conversation';
import { PlaygroundHeader } from './playground-chat-header';
import { PlaygroundMessageView, PlaygroundWelcome } from './PlaygroundMessageViews';
import { describePlaygroundAttachment } from './playground-attachment-describe';

export { InlineDownload } from './playground-inline-download';
export { ToolCallView } from './PlaygroundMessageViews';
export type { ChatToolCall } from './playground-conversation';
export { RefreshCcw };

export function PlaygroundChat({
  model,
  dispatchContext,
}: {
  model: LoadedPlaygroundModel | null;
  dispatchContext?: () => DispatchContext;
}): ReactNode {
  const { t } = useTranslation(); const [keys, setKeys] = useState<ApiKeyConfig>(() => getApiKeys());
  useEffect(() => subscribeApiKeys(() => setKeys(getApiKeys())), []);

  // Keep the playground model preference separate from the viewer chat.
  const [selectedModel, setSelectedModel] = useState<string>(() => getPlaygroundModel());
  useEffect(() => subscribePlaygroundModel(() => setSelectedModel(getPlaygroundModel())), []);
  const anthropicModels = useMemo(() => getByokModelsForSource('anthropic'), []);

  const [keyModalOpen, setKeyModalOpen] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  // Physical dispatch lifetime outlives a user Stop if the tool cannot abort.
  const dispatchPending = useRef<{ assistantId: string; released: boolean } | null>(null);
  const [dispatching, setDispatching] = useState(false);
  const { busy: isStreaming, start, reset } = useAsyncRun({ key: model, label: 'playground conversation' });
  if (useChanged([model])) {
    setDispatching(false);
    setMessages(prior => prior.map(message => message.pending ? { ...message, pending: false } : message));
  }
  useEffect(() => () => {
    // Retire the old tool's lock only after the model change commits.
    dispatchPending.current = null;
  }, [model]);
  const [error, setError] = useState<LiveTranslationMessage | null>(null); const errorText = resolveLiveMessage(t, error);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  // Resolve pending names from the upload store so re-attaching replaces the chip.
  const uploads = usePlaygroundUploads();
  const [pendingNames, setPendingNames] = useState<string[]>([]);
  const pendingAttachments = useMemo(
    () => resolveAttachments(uploads, pendingNames),
    [uploads, pendingNames],
  );

  // Preserve the transcript and warn about stale expressIds across model swaps (#2471).
  // Keep lastLoaded across unload so the next load still marks the boundary.
  const lastLoaded = useRef<SwapModelRef | null>(null);
  const loadCounter = useRef(0);
  const nextRef = useRef<SwapModelRef | null>(null);
  const currentModelObject = useRef<LoadedPlaygroundModel | null>(null);
  if (model !== currentModelObject.current) {
    currentModelObject.current = model;
    // A replacement file may have the same filename and different expressIds.
    loadCounter.current += 1;
    nextRef.current = model ? { loadId: loadCounter.current, name: model.name } : null;
  }
  const next = nextRef.current;
  useEffect(() => {
    // Read now: React may run the updater after the ref below has moved on.
    const previous = lastLoaded.current;
    if (next !== null) lastLoaded.current = next;
    setMessages((prior) => {
      const notice = modelSwapNotice(previous, next, prior.length);
      return notice ? [...prior, notice] : prior;
    });
  }, [next]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  const tools = useMemo(() => anthropicToolDefinitions(), []);

  const send = useCallback(
    async (prompt: string, attached: UploadedFile[]) => {
      if (!model) {
        setError({ key: 'mcp.playgroundChat.placeholderNoModel' });
        return;
      }
      if (!keys.anthropicKey) {
        setError({ key: 'mcp.playgroundChat.anthropicKeyRequired' });
        return;
      }
      return start(async ({ signal, isCurrent }) => {
        const loadId = loadCounter.current;
        setError(null);

        const attachNote = attached.length > 0
          ? attached.map((u) => describePlaygroundAttachment(u)).join('\n') + '\n\n'
          : '';
        const fullPrompt = attachNote + prompt;

        const userMessage: ChatMessage = { id: rid(), role: 'user', text: fullPrompt };
        const assistantMessage: ChatMessage = {
          id: rid(),
          role: 'assistant',
          text: '',
          toolCalls: [],
          pending: true,
        };
        const attempt = { assistantId: assistantMessage.id, released: false };
        setMessages((m) => [...m, userMessage, assistantMessage]);

        const credentials = { apiKey: keys.anthropicKey, workspaceId: keys.anthropicWorkspaceId };
        try {
          await runConversation({
            credentials,
            signal,
            modelId: selectedModel,
            tools,
            history: [...messages, userMessage],
            model,
            assistantId: assistantMessage.id,
            getDispatchContext: dispatchContext ?? (() => ({})),
            onDispatchChange: pending => {
              if (loadCounter.current !== loadId || attempt.released) return;
              dispatchPending.current = pending ? attempt : null;
              setDispatching(pending);
            },
            onToolResult: call => {
              // loadCounter owns IFC-swap discards; force-release seals cancellation.
              if (loadCounter.current !== loadId || attempt.released) return;
              setMessages(prior => prior.map(message => message.id === assistantMessage.id
                ? { ...message, toolCalls: message.toolCalls?.map(previous => previous.id === call.id ? call : previous) }
                : message));
            },
            onUpdate: (patch) => { if (isCurrent()) setMessages((m) =>
              m.map((msg) => (msg.id === assistantMessage.id ? { ...msg, ...patch } : msg)),
            ); },
          });
        } catch (err) {
          if (!isCurrent()) return;
          setMessages((m) =>
            m.map((msg) =>
              msg.id === assistantMessage.id
                ? msg.text
                  ? { ...msg, pending: false }
                  : {
                      ...msg,
                      pending: false,
                      text: t('mcp.playgroundChat.requestFailed'),
                      displayTextKey: 'mcp.playgroundChat.requestFailed',
                    }
                : msg,
            ),
          );
          setError({ text: anthropicErrorMessage(err, credentials.workspaceId) });
        }
      });
    },
    [start, keys.anthropicKey, keys.anthropicWorkspaceId, selectedModel, model, tools, messages, dispatchContext, t],
  );

  const stop = () => {
    if (!isStreaming && dispatchPending.current) {
      const attempt = dispatchPending.current;
      attempt.released = true;
      dispatchPending.current = null;
      setDispatching(false);
      setMessages(prior => prior.map(message => message.id === attempt.assistantId
        ? { ...message, toolCalls: message.toolCalls?.map(call => call.result ? call : {
            ...call, finishedAt: Date.now(), result: {
              text: 'Cancelled while the tool was still running; outcome unknown. Do not retry mutations automatically.',
              structured: null, isError: true, errorCode: 'CANCELLED',
            },
          }) }
        : message));
      return;
    }
    reset();
    setMessages(prior => prior.map(message => message.pending
      ? { ...message, pending: false, ...(message.text ? {} : { displayTextKey: 'mcp.playgroundChat.stopped' as const }) }
      : message));
  };

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if ((!trimmed && pendingAttachments.length === 0) || isStreaming || dispatchPending.current) return;
    const attachedThisTurn = pendingAttachments;
    setInput('');
    setPendingNames([]);
    void send(trimmed || '(see attached file)', attachedThisTurn);
  };

  const attachFiles = useCallback(async (files: FileList | File[]) => {
    const list: UploadedFile[] = [];
    for (const f of Array.from(files)) {
      // 25 MB cap so a small IFC fits, but blocks rogue gigabyte drops.
      if (f.size > 25 * 1024 * 1024) {
        setError({ key: 'mcp.playgroundChat.fileTooLarge', params: { name: f.name } });
        continue;
      }
      try {
        const entry = await playgroundUploads.add(f);
        list.push(entry);
      } catch (err) {
        setError({ key: 'mcp.playgroundChat.failedToReadFile', params: { name: f.name, error: err instanceof Error ? err.message : String(err) } });
      }
    }
    if (list.length > 0) {
      setPendingNames((prev) => mergeAttachmentNames(prev, list.map((e) => e.name)));
    }
  }, []);

  const canStop = isStreaming || dispatching;
  return (
    <div className="flex h-full min-h-0 flex-col bg-stage-well text-stage-paper">
      <PlaygroundHeader
        hasKey={Boolean(keys.anthropicKey)}
        maskedKey={
          keys.anthropicKey
            ? `${keys.anthropicKey.slice(0, 7)}…${keys.anthropicKey.slice(-4)}`
            : ''
        }
        onOpenKeyModal={() => setKeyModalOpen(true)}
        selectedModel={selectedModel}
        anthropicModels={anthropicModels}
        onChangeModel={setPlaygroundModel}
      />
      <ByokKeyModal open={keyModalOpen} onOpenChange={setKeyModalOpen} initialProvider="anthropic" requestSource={PLAYGROUND_REQUEST_SOURCE} />

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-5 py-5">
        {messages.length === 0 ? (
          <PlaygroundWelcome model={model} onPickPrompt={(p) => setInput(p)} />
        ) : (
          <ul className="flex flex-col gap-5">
            {messages.map((m) => (
              <li key={m.id}>
                <PlaygroundMessageView msg={m} />
              </li>
            ))}
          </ul>
        )}
      </div>

      {error && (
        <div className="mx-5 mb-2 rounded-md border border-stage-danger/40 bg-stage-danger/10 px-3 py-2 text-xs text-stage-danger-200">
          {errorText}
        </div>
      )}

      {/* Dropping files supplements the adjacent keyboard-accessible attach button and file input. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <form
        onSubmit={onSubmit}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files.length > 0) void attachFiles(e.dataTransfer.files);
        }}
        className={cn('relative border-t p-3 transition-colors', dragOver ? 'border-stage-accent/60 bg-stage-accent/5' : 'border-stage-light/10')}
      >
        {/* Pending attachment chips */}
        {pendingAttachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {pendingAttachments.map((f) => (
              <span
                key={f.name}
                className="inline-flex items-center gap-1.5 rounded-full border border-stage-accent/30 bg-stage-accent/10 px-2 py-1 text-2xs text-stage-accent"
                style={{ fontFamily: '"JetBrains Mono", monospace' }}
              >
                <Paperclip size={11} />
                <span className="max-w-45 truncate" title={f.name}>{f.name}</span>
                <span className="text-stage-light/40">{formatFileBytes(f.size)}</span>
                <PlainButton
                  onClick={() => {
                    playgroundUploads.remove(f.name);
                    setPendingNames((prev) => prev.filter((n) => n !== f.name));
                  }}
                  className="ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full text-stage-light/50 hover:bg-stage-light/10 hover:text-stage-light"
                  aria-label={t('mcp.playgroundChat.removeFile', { name: f.name })}
                >
                  <X size={10} />
                </PlainButton>
              </span>
            ))}
          </div>
        )}

        <div className="flex items-end gap-2 rounded-md border border-stage-light/15 bg-stage-light/3 px-2.5 py-2">
          {/* Attach */}
          <PlainButton
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded text-stage-light/55 hover:bg-stage-light/5 hover:text-stage-light"
            title={t('mcp.playgroundChat.attachFileTitle')}
          >
            <Paperclip size={14} />
          </PlainButton>
          <HiddenFileInput
            ref={fileInputRef}
            multiple
            accept=".ids,.xml,.json,.csv,.txt,.ifc,.bcf,.bcfzip,.md"
            onChange={(e) => {
              if (e.target.files) {
                void attachFiles(e.target.files);
                e.target.value = ''; // allow re-attaching the same file
              }
            }}
          />
          <Textarea
            value={input} aria-label={t('mcp.playgroundChat.messageLabel')}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                onSubmit(e);
              }
            }}
            placeholder={
              !model
                ? t('mcp.playgroundChat.placeholderNoModel')
                : !keys.anthropicKey
                  ? t('mcp.playgroundChat.placeholderNoKey')
                  : pendingAttachments.length > 0
                    ? t('mcp.playgroundChat.placeholderAddNote')
                    : t('mcp.playgroundChat.placeholderDefault')
            }
            disabled={!model || isStreaming}
            rows={1}
            className="block min-h-7 max-h-32 w-auto flex-1 resize-none rounded-none border-0 p-0 placeholder:text-stage-light/30 disabled:opacity-100"
            style={{ fontFamily: '"Bricolage Grotesque", system-ui, sans-serif' }}
          />
          <PlainButton
            type={canStop ? 'button' : 'submit'}
            onClick={canStop ? stop : undefined}
            disabled={!canStop && ((!input.trim() && pendingAttachments.length === 0) || !model || !keys.anthropicKey)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-stage-accent text-stage-night transition-opacity disabled:opacity-30"
            aria-label={t(canStop ? 'chat.panel.stopGeneratingTooltip' : 'mcp.playgroundChat.send')}
          >
            {canStop ? <Square size={14} fill="currentColor" /> : <ArrowUp size={14} />}
          </PlainButton>
        </div>
        <p className="mt-1.5 text-2xs text-stage-light/40">
          {!isStreaming && dispatching
            ? t('mcp.playgroundChat.finishingTool')
            : uploads.length > 0
              ? t('mcp.playgroundChat.footerHintWithAttachments', { tools: tools.length, count: uploads.length })
              : t('mcp.playgroundChat.footerHintNoAttachments', { tools: tools.length })}
        </p>
        {dragOver && (
          <div
            className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-md border-2 border-dashed text-xs"
            style={{ borderColor: 'var(--stage-accent)', color: 'var(--stage-accent)', background: 'color-mix(in srgb, var(--stage-accent) 5%, transparent)', fontFamily: '"JetBrains Mono", monospace' }}
          >
            {t('mcp.playgroundChat.releaseToAttach')}
          </div>
        )}
      </form>
    </div>
  );
}

function rid(): string {
  return Math.random().toString(36).slice(2, 11);
}
