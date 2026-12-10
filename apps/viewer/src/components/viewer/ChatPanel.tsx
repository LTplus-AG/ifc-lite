/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ChatPanel — Interactive LLM chat with live 3D model generation.
 *
 * Orchestrates `useChatTurnController`, `useChatAttachments`, and the
 * `ChatPanelHeader` / `ChatMessageStream` / `ChatComposer` views.
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Paperclip } from 'lucide-react';
import { PromoteToolDialog } from '@/components/extensions/PromoteToolDialog';
import { useMountFocus } from '@/hooks/useMountFocus';
import { useTranslation } from '@/i18n';
import { registerKeyboardCommand } from '@/lib/commands/dispatcher';
import { isFeatureEnabled } from '@/lib/features';
import type { BYOKProvider } from '@/lib/llm/clipboard-detect';
import { getModelById } from '@/lib/llm/models';
import { LLM_PROXY_URL } from '@/lib/llm/request-service';
import { currentScriptTask } from '@/lib/llm/script-task';
import type { UsageInfo } from '@/lib/llm/stream-client';
import { fetchUsageSnapshot } from '@/lib/llm/usage-quota';
import { hasAnthropicKey, hasOpenaiKey, subscribeApiKeys } from '@/services/api-keys';
import { useViewerStore } from '@/store';
import { ByokKeyModal } from './chat/ByokKeyModal';
import { ChatComposer } from './chat/ChatComposer';
import { ChatMessageStream } from './chat/ChatMessageStream';
import { ChatPanelHeader } from './chat/ChatPanelHeader';
import { useChatAttachments } from './chat/chatAttachments';
import { useChatTurnController, type AuthoringTelemetry } from './chat/chatTurnController';

const USAGE_REFRESH_INTERVAL_MS = 15_000;

interface ChatPanelProps {
  onClose?: () => void;
}

export function ChatPanel({ onClose }: ChatPanelProps) {
  const { t } = useTranslation();
  const [authoringTelemetry, setAuthoringTelemetry] = useState<AuthoringTelemetry | null>(null);
  const [promoteFromChat, setPromoteFromChat] = useState<{ open: boolean; source: string }>({ open: false, source: '' });
  const authoringHintShownRef = useRef(false);

  const setExtensionsPanelVisible = useViewerStore((s) => s.setExtensionsPanelVisible);
  const setExtensionsRequestedView = useViewerStore((s) => s.setExtensionsRequestedView);
  const chatToolReady = useViewerStore((s) => s.chatToolReady);
  const setChatToolReady = useViewerStore((s) => s.setChatToolReady);
  const messages = useViewerStore((s) => s.chatMessages);
  const status = useViewerStore((s) => s.chatStatus);
  const streamingContent = useViewerStore((s) => s.chatStreamingContent);
  const activeModel = useViewerStore((s) => s.chatActiveModel);
  const autoExecute = useViewerStore((s) => s.chatAutoExecute);
  const error = useViewerStore((s) => s.chatError);
  const attachments = useViewerStore((s) => s.chatAttachments);
  const setAutoExecute = useViewerStore((s) => s.setChatAutoExecute);
  const removeAttachment = useViewerStore((s) => s.removeChatAttachment);
  const clearMessages = useViewerStore((s) => s.clearChatMessages);
  const resetScriptEditorForNewChat = useViewerStore((s) => s.resetScriptEditorForNewChat);
  const setChatHasByokKey = useViewerStore((s) => s.setChatHasByokKey);
  const usage = useViewerStore((s) => s.chatUsage);
  const setChatUsage = useViewerStore((s) => s.setChatUsage);

  const [keyStateAnthropic, setKeyStateAnthropic] = useState(hasAnthropicKey);
  const [keyStateOpenai, setKeyStateOpenai] = useState(hasOpenaiKey);
  useEffect(() => {
    const refresh = () => {
      const a = hasAnthropicKey();
      const o = hasOpenaiKey();
      setKeyStateAnthropic(a);
      setKeyStateOpenai(o);
      setChatHasByokKey(a || o);
    };
    refresh();
    return subscribeApiKeys(refresh);
  }, [setChatHasByokKey]);

  const [byokModal, setByokModal] = useState<{ open: boolean; provider: BYOKProvider }>({ open: false, provider: 'anthropic' });
  const openByokModal = useCallback((provider: BYOKProvider) => setByokModal({ open: true, provider }), []);
  const closeByokModal = useCallback(() => setByokModal((s) => ({ ...s, open: false })), []);

  const [inputText, setInputText] = useState('');
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [userScrolledUp, setUserScrolledUp] = useState(false);
  const [lastFinishReason, setLastFinishReason] = useState<string | null>(null);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const mountFocus = useMountFocus<HTMLTextAreaElement>();
  const setInputEl = useCallback((el: HTMLTextAreaElement | null) => {
    inputRef.current = el;
    mountFocus(el);
  }, [mountFocus]);

  const resizeInput = useCallback(() => {
    const target = inputRef.current;
    if (!target) return;
    target.style.height = 'auto';
    target.style.height = `${Math.min(target.scrollHeight, 120)}px`;
  }, []);

  useEffect(() => {
    resizeInput();
  }, [inputText, resizeInput]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && !userScrolledUp) el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingContent, userScrolledUp]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const handleScroll = () => {
      const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      setUserScrolledUp(!isNearBottom);
      setShowScrollBtn(!isNearBottom && (messages.length > 0 || !!streamingContent));
    };
    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => el.removeEventListener('scroll', handleScroll);
  }, [messages.length, streamingContent]);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      setUserScrolledUp(false);
      setShowScrollBtn(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const refreshUsage = async () => {
      const snapshot = await fetchUsageSnapshot(LLM_PROXY_URL);
      if (!cancelled && snapshot.ok) setChatUsage(snapshot.usage);
    };
    void refreshUsage();
    const timer = window.setInterval(() => { void refreshUsage(); }, USAGE_REFRESH_INTERVAL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [setChatUsage]);

  useEffect(() => {
    const removeFocus = registerKeyboardCommand('chat.focusInput', () => { inputRef.current?.focus(); }, { allowInTextEntry: true });
    const removeClose = registerKeyboardCommand('chat.close', () => {
      if (!onClose) return false;
      if (document.activeElement === inputRef.current && inputText) return false;
      onClose();
    }, { allowInTextEntry: true, layer: 'popover' });
    return () => { removeFocus(); removeClose(); };
  }, [onClose, inputText]);

  const {
    fileInputRef,
    isDragging,
    cancelUploads,
    handleFileUpload,
    handleDragEnter,
    handleDragLeave,
    handleDragOver,
    handleDrop,
    handlePaste,
  } = useChatAttachments(activeModel);

  const { doSend, handleContinue, handleStop, handleFixError } = useChatTurnController({
    activeModel,
    status,
    openByokModal,
    setAuthoringTelemetry,
    setInputText,
    setUserScrolledUp,
    setLastFinishReason,
    resizeInput,
    authoringHintShownRef,
  });

  const handleSend = useCallback(() => { void doSend(inputText); }, [doSend, inputText]);
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }, [handleSend]);
  const handleExampleClick = useCallback((prompt: string) => {
    setInputText(prompt);
    inputRef.current?.focus();
  }, []);

  const resetSessionState = useCallback(() => {
    cancelUploads();
    clearMessages();
    resetScriptEditorForNewChat();
    setChatToolReady(null);
    authoringHintShownRef.current = false;
    setInputText('');
    setLastFinishReason(null);
  }, [cancelUploads, clearMessages, resetScriptEditorForNewChat, setChatToolReady]);

  const handleClearClick = useCallback(() => {
    if (messages.length <= 2) resetSessionState();
    else { cancelUploads(); setShowClearConfirm(true); }
  }, [messages.length, resetSessionState, cancelUploads]);

  const confirmClear = useCallback(() => {
    resetSessionState();
    setShowClearConfirm(false);
  }, [resetSessionState]);

  const isActive = status === 'streaming' || status === 'sending';
  const modelForUi = getModelById(activeModel);
  const modelSource = modelForUi?.source ?? 'proxy';
  const displayUsage: UsageInfo | null = modelSource === 'proxy' ? usage : null;
  const usageResetLabel = displayUsage?.resetAt && displayUsage.resetAt > 0
    ? new Date(displayUsage.resetAt * 1000).toLocaleDateString()
    : '—';
  const modelSupportsImages = modelForUi?.supportsImages ?? false;
  const modelSupportsFiles = modelForUi?.supportsFileAttachments ?? true;
  const attachmentAccept = [
    modelSupportsFiles
      ? '.csv,.json,.txt,.tsv,.md,.markdown,text/markdown,.pdf,application/pdf,.xlsx,.xls,.ods,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/vnd.oasis.opendocument.spreadsheet'
      : '',
    modelSupportsImages ? 'image/*' : '',
  ].filter(Boolean).join(',');
  const needsAnthropicKey = modelSource === 'anthropic' && !keyStateAnthropic;
  const needsOpenaiKey = modelSource === 'openai' && !keyStateOpenai;
  const needsByokKey = needsAnthropicKey || needsOpenaiKey;

  const prevNeedsByokRef = useRef(false);
  useEffect(() => {
    if (needsByokKey && !prevNeedsByokRef.current) openByokModal(needsAnthropicKey ? 'anthropic' : 'openai');
    prevNeedsByokRef.current = needsByokKey;
  }, [needsByokKey, needsAnthropicKey, openByokModal]);

  const handleInstallToolReady = useCallback(() => {
    if (!chatToolReady) return;
    if (chatToolReady.kind === 'bundle') {
      setExtensionsRequestedView('installed');
      setExtensionsPanelVisible(true);
    } else {
      setPromoteFromChat({ open: true, source: useViewerStore.getState().scriptEditorContent });
    }
    setChatToolReady(null);
  }, [chatToolReady, setExtensionsRequestedView, setExtensionsPanelVisible, setChatToolReady]);

  return (
    <div
      className="h-full flex flex-col bg-background relative"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {isDragging && (
        <div className="absolute inset-0 z-50 bg-active-surface border-2 border-dashed border-active-border rounded-md flex items-center justify-center pointer-events-none">
          <div className="flex flex-col items-center gap-2 text-active">
            <Paperclip className="h-8 w-8" />
            <span className="text-sm font-medium">{t('chat.panel.dropOverlay')}</span>
          </div>
        </div>
      )}

      <ChatPanelHeader
        activeModel={activeModel}
        messageCount={messages.length}
        authoringTelemetry={authoringTelemetry}
        hasAnyKey={keyStateAnthropic || keyStateOpenai}
        modelSource={modelSource}
        autoExecute={autoExecute}
        needsByokKey={needsByokKey}
        needsAnthropicKey={needsAnthropicKey}
        byokModalOpen={byokModal.open}
        showClearConfirm={showClearConfirm}
        onClearClick={handleClearClick}
        onConfirmClear={confirmClear}
        onCancelClear={() => setShowClearConfirm(false)}
        onOpenByokModal={openByokModal}
        onToggleAutoExecute={() => setAutoExecute(!autoExecute)}
        onClose={onClose}
      />

      <ChatMessageStream
        scrollRef={scrollRef}
        messages={messages}
        streamingContent={streamingContent}
        status={status}
        chatToolReady={chatToolReady}
        showScrollBtn={showScrollBtn}
        onExampleClick={handleExampleClick}
        onFixError={handleFixError}
        onInstallToolReady={handleInstallToolReady}
        onDismissToolReady={() => setChatToolReady(null)}
        onScrollToBottom={scrollToBottom}
      />

      <PromoteToolDialog
        open={isFeatureEnabled('automate.extensions') && promoteFromChat.open}
        source={promoteFromChat.source}
        onClose={() => setPromoteFromChat((p) => ({ ...p, open: false }))}
      />

      <ChatComposer
        inputRef={setInputEl}
        fileInputRef={fileInputRef}
        inputText={inputText}
        error={error}
        canContinue={Boolean(!isActive && (streamingContent.trim().length > 0 || lastFinishReason === 'length' || currentScriptTask()?.truncated))}
        showSupportEmail={Boolean(error && error.includes('louis@ltplus.com'))}
        attachments={attachments}
        attachmentAccept={attachmentAccept}
        canAttachInput={modelSupportsFiles || modelSupportsImages}
        isActive={isActive}
        needsByokKey={needsByokKey}
        needsAnthropicKey={needsAnthropicKey}
        displayUsage={displayUsage}
        usageResetLabel={usageResetLabel}
        onInputChange={(val) => { setInputText(val); resizeInput(); }}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onFileUpload={handleFileUpload}
        onRemoveAttachment={removeAttachment}
        onContinue={handleContinue}
        onStop={handleStop}
        onSend={handleSend}
      />

      <ByokKeyModal
        open={byokModal.open}
        onOpenChange={(open) => (open ? openByokModal(byokModal.provider) : closeByokModal())}
        initialProvider={byokModal.provider}
      />
    </div>
  );
}
