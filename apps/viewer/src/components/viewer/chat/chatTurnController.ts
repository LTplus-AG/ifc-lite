/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { LLM_PROXY_URL, runModelRequest } from '@/lib/llm/request-service';
import { beginScriptTask, continuationRevision, currentScriptTask, ownsScriptTask, type ScriptTask } from '@/lib/llm/script-task';
import { assembleScriptResponse, createScriptResponse } from '@/lib/llm/script-response';
import { getPrimaryRootCause, type RepairScope, type ScriptDiagnostic } from '@/lib/llm/script-diagnostics';
import { buildRepairSessionKey, getEscalatedRepairScope, pruneMessagesForRepair } from '@/lib/llm/repair-loop';
import type { ChatRepairRequest, FileAttachment } from '@/lib/llm/types';
import type { ScriptMutationIntent } from '@/lib/llm/script-preservation';
import { resolveStreamRoute } from '@/lib/llm/byok-guard';
import { settleTurnAfter, startChatTurnTelemetry } from '@/lib/llm/chat-telemetry';
import { getApiKeys } from '@/services/api-keys';
import type { BYOKProvider } from '@/lib/llm/clipboard-detect';
import { useSandbox } from '@/hooks/useSandbox';
import { useOptionalExtensionHost } from '@/sdk/ExtensionHostProvider';
import { isFeatureEnabled } from '@/lib/features';
import { classifyIntent } from '@ifc-lite/extensions';
import {
  buildUserTurnMessage,
  formatRepairPromptFromState,
  OUTPUT_TOKEN_RESERVE,
  packAuthoredExtensionBundle,
  prepareChatTurnPayload,
  type AuthoringTelemetry,
} from './chatTurnContext';

export type { AuthoringTelemetry };

const CONTINUE_PROMPT = 'Continue from exactly where your last response stopped. Do not repeat previously generated text.';

export interface ChatSendOptions {
  task?: ScriptTask;
  continuationBase?: string;
  intent?: ScriptMutationIntent;
  repairDiagnostics?: ScriptDiagnostic[];
  requestedRepairScope?: RepairScope;
  rootCauseKey?: string;
  modelOverride?: string;
  attachmentsOverride?: FileAttachment[];
}

interface UseChatTurnControllerParams {
  activeModel: string;
  status: string;
  openByokModal: (provider: BYOKProvider) => void;
  setAuthoringTelemetry: (telemetry: AuthoringTelemetry | null) => void;
  setInputText: (text: string) => void;
  setUserScrolledUp: (scrolledUp: boolean) => void;
  setLastFinishReason: (reason: string | null) => void;
  resizeInput: () => void;
  authoringHintShownRef: MutableRefObject<boolean>;
}

export function useChatTurnController({
  activeModel,
  status,
  openByokModal,
  setAuthoringTelemetry,
  setInputText,
  setUserScrolledUp,
  setLastFinishReason,
  resizeInput,
  authoringHintShownRef,
}: UseChatTurnControllerParams) {
  const { t } = useTranslation();
  const extensionHost = useOptionalExtensionHost();
  const { execute } = useSandbox();

  const attachments = useViewerStore((s) => s.chatAttachments);
  const addMessage = useViewerStore((s) => s.addChatMessage);
  const setChatStatus = useViewerStore((s) => s.setChatStatus);
  const finalizeAssistant = useViewerStore((s) => s.finalizeAssistantMessage);
  const setChatError = useViewerStore((s) => s.setChatError);
  const setChatAbortController = useViewerStore((s) => s.setChatAbortController);
  const setChatUsage = useViewerStore((s) => s.setChatUsage);
  const setChatToolReady = useViewerStore((s) => s.setChatToolReady);
  const setPendingAuthoredBundle = useViewerStore((s) => s.setPendingAuthoredBundle);
  const pendingPrompt = useViewerStore((s) => s.chatPendingPrompt);
  const consumePendingPrompt = useViewerStore((s) => s.consumeChatPendingPrompt);
  const pendingRepairRequest = useViewerStore((s) => s.chatPendingRepairRequest);
  const consumePendingRepairRequest = useViewerStore((s) => s.consumeChatPendingRepairRequest);

  const autoRepairAttemptCountsRef = useRef(new Map<string, { attempts: number; lastScope: RepairScope }>());
  const doSendRef = useRef<(text: string, options?: ChatSendOptions) => Promise<void>>(async () => {});

  const handleAuthoringResponse = useCallback(
    async (fullText: string): Promise<boolean> => {
      try {
        const packed = packAuthoredExtensionBundle(fullText);
        if (!packed) return false;
        setPendingAuthoredBundle(packed.bytes);
        setChatToolReady({ kind: 'bundle', name: packed.name });
        return true;
      } catch (err) {
        console.warn('[ChatPanel] authoring response parse failed:', err);
        return false;
      }
    },
    [setPendingAuthoredBundle, setChatToolReady],
  );

  const buildRepairPromptFromLiveState = useCallback(
    (request: ChatRepairRequest) => formatRepairPromptFromState(request, useViewerStore.getState()),
    [],
  );

  const triggerAutoRepair = useCallback((request: ChatRepairRequest, task: ScriptTask, modelOverride: string, attachmentsOverride: FileAttachment[]) => {
    if (!ownsScriptTask(task)) return;
    const state = useViewerStore.getState();
    const diagnostics = request.diagnostics ?? state.scriptLastDiagnostics;
    const primaryRootCause = getPrimaryRootCause(diagnostics);
    const sessionKey = buildRepairSessionKey({ diagnostics, currentCode: state.scriptEditorContent });
    const sessionState = autoRepairAttemptCountsRef.current.get(sessionKey);
    const defaultScope = request.requestedRepairScope ?? primaryRootCause?.repairScope ?? 'local';
    const requestedScope = sessionState
      ? sessionState.attempts >= 1 && sessionState.lastScope === defaultScope
        ? getEscalatedRepairScope(defaultScope) ?? null
        : defaultScope
      : defaultScope;

    if (!requestedScope) {
      setChatError('Auto-repair stopped after the same root cause persisted through escalation. Use Fix with LLM after adjusting the script or make a broader manual change.');
      return;
    }

    autoRepairAttemptCountsRef.current.set(sessionKey, {
      attempts: (sessionState?.attempts ?? 0) + 1,
      lastScope: requestedScope,
    });

    void doSendRef.current(buildRepairPromptFromLiveState({
      ...request, diagnostics, requestedRepairScope: requestedScope, rootCauseKey: primaryRootCause?.rootCauseKey,
    }), {
      intent: 'repair', task, repairDiagnostics: diagnostics,
      requestedRepairScope: requestedScope, rootCauseKey: primaryRootCause?.rootCauseKey,
      modelOverride, attachmentsOverride,
    });
  }, [buildRepairPromptFromLiveState, setChatError]);

  const doSend = useCallback(async (text: string, options?: ChatSendOptions) => {
    const currentStatus = useViewerStore.getState().chatStatus;
    if (!text.trim() || currentStatus === 'streaming' || currentStatus === 'sending' || (options?.task && !ownsScriptTask(options.task))) return;
    setChatToolReady(null);

    const extensionsEnabled = isFeatureEnabled('automate.extensions');
    const classified = options?.intent === 'repair' || !extensionsEnabled
      ? { intent: 'one-shot' as const, confidence: 1, reason: options?.intent === 'repair' ? 'repair turn' : 'extensions disabled' }
      : classifyIntent(text, { hasExistingExtension: false, hasLoadedModel: useViewerStore.getState().models.size > 0 });
    extensionHost?.emitAction('chat.message', {
      intent: classified.intent === 'out-of-scope' ? 'one-shot' : classified.intent,
    });
    if (extensionsEnabled && (classified.intent === 'authoring' || classified.intent === 'fork') && classified.confidence >= 0.75 && !options?.intent) {
      if (!authoringHintShownRef.current) {
        authoringHintShownRef.current = true;
        toast.info(
          classified.intent === 'fork'
            ? 'Heads up: that reads like a fork. Use the Extensions → Ideas panel for diff-based authoring.'
            : 'Heads up: that reads like an authoring request. The Extensions → Ideas panel offers plan-first authoring.',
        );
      }
      setAuthoringTelemetry({ intent: classified.intent, startedAt: Date.now() });
    } else if (!extensionsEnabled || (classified.intent !== 'authoring' && classified.intent !== 'fork')) {
      setAuthoringTelemetry(null);
    }
    if (extensionsEnabled && (classified.intent === 'authoring' || classified.intent === 'fork')) {
      useViewerStore.getState().openPanelInHome('script', 'programmatic');
    }

    const effectiveModel = options?.modelOverride ?? activeModel;
    const turnAttachments = options?.attachmentsOverride ?? attachments;
    const route = resolveStreamRoute(effectiveModel, getApiKeys());
    if (route.kind === 'missing-key') {
      openByokModal(route.provider);
      setChatError(`${route.provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} key required for this model — set it up to continue.`);
      return;
    }

    const task = options?.task ?? beginScriptTask();
    const abortController = new AbortController();
    task.cancel = () => {
      abortController.abort();
      const state = useViewerStore.getState();
      if (state.chatAbortController === abortController) {
        state.setChatAbortController(null);
        state.setChatStatus('idle');
        state.updateLastAssistantMessage('');
      }
    };
    setChatAbortController(abortController);
    const ownsTask = () => ownsScriptTask(task);
    const ownsRequest = () => ownsTask() && !abortController.signal.aborted;
    const continuationBase = options?.continuationBase;
    const responseIntent = options?.intent ?? 'create';
    if (responseIntent !== 'repair') autoRepairAttemptCountsRef.current.clear();

    const liveState = useViewerStore.getState();
    const currentMessages = responseIntent === 'repair' ? pruneMessagesForRepair(liveState.chatMessages) : liveState.chatMessages;
    const liveScriptContext = {
      content: liveState.scriptEditorContent,
      revision: continuationRevision(task, Boolean(continuationBase), liveState),
      selection: liveState.scriptEditorSelection,
    };
    const effectiveDiagnostics = options?.repairDiagnostics ?? liveState.scriptLastDiagnostics;
    const primaryRootCause = options?.rootCauseKey
      ? { rootCauseKey: options.rootCauseKey, repairScope: options.requestedRepairScope ?? 'local' }
      : getPrimaryRootCause(effectiveDiagnostics);
    setLastFinishReason(null);

    const turnMsg = buildUserTurnMessage(effectiveModel, text, turnAttachments);
    if (turnMsg.warning) setChatError(turnMsg.warning);
    addMessage(turnMsg.userMessage);
    setInputText('');
    setChatStatus('sending');
    setUserScrolledUp(false);
    resizeInput();

    const pendingViewportScreenshot = useViewerStore.getState().chatViewportScreenshot;
    if (pendingViewportScreenshot) useViewerStore.getState().setChatViewportScreenshot(null);

    const prepared = await prepareChatTurnPayload({
      activeModel: effectiveModel,
      userText: text,
      attachments: turnAttachments,
      currentMessages,
      pendingViewportScreenshot,
      liveScriptContext,
      effectiveDiagnostics,
      includeAuthoringContract: extensionsEnabled && (classified.intent === 'authoring' || classified.intent === 'fork'),
      userMessage: turnMsg.userMessage,
      acceptedAttachments: turnMsg.acceptedAttachments,
      supportsImages: turnMsg.supportsImages,
      supportsFileAttachments: turnMsg.supportsFileAttachments,
      getPersonalOverlay: async () => {
        if (!extensionHost) return undefined;
        try {
          const activeFlavor = await extensionHost.flavors.getActive();
          return activeFlavor?.promptOverlay?.content?.trim() || undefined;
        } catch (err) {
          console.warn('[Chat] Personal prompt overlay unavailable', err);
          return undefined;
        }
      },
    });
    for (const warning of prepared.warnings) setChatError(warning);
    if (!ownsRequest()) return;
    useViewerStore.getState().beginAssistantScriptTurn();

    const responseBaseRevision = liveScriptContext.revision;
    const responseBaseContent = liveScriptContext.content;
    const editParseOptions = {
      baseRevision: responseBaseRevision,
      baseContent: responseBaseContent,
      intent: responseIntent,
      requestedRepairScope: options?.requestedRepairScope ?? primaryRootCause?.repairScope,
      targetRootCause: options?.rootCauseKey ?? primaryRootCause?.rootCauseKey,
    } as const;
    let pendingAttachmentsCleared = turnAttachments.length === 0;
    const turnTelemetry = startChatTurnTelemetry({
      route: route.kind, modelId: effectiveModel, turnCount: prepared.streamMessages.length, attachmentCount: turnAttachments.length,
      kind: continuationBase ? 'continue' : options?.intent === 'repair' ? 'repair' : 'chat',
    });
    const clearPendingAttachmentsOnce = () => {
      if (pendingAttachmentsCleared) return;
      for (const attachment of turnAttachments) useViewerStore.getState().removeChatAttachment(attachment.id);
      pendingAttachmentsCleared = true;
    };

    const response = createScriptResponse({
      responseBaseRevision, responseBaseContent, editParseOptions, responseIntent, continuationBase,
      clearPendingAttachmentsOnce, onFirstChunk: () => turnTelemetry.noteFirstChunk(), execute,
      triggerAutoRepair: (req) => triggerAutoRepair(req, task, effectiveModel, turnAttachments),
      offerBundle: extensionsEnabled && (classified.intent === 'authoring' || classified.intent === 'fork') && !options?.intent,
      handleAuthoringResponse, ownsRequest, ownsTask,
    });
    const { handleChunk, completeTurn, rollbackAssistantTurnIfNeeded, commitAssistantTurn, responseEditState } = response;
    const cancelEdits = () => {
      if (ownsTask()) { rollbackAssistantTurnIfNeeded(); commitAssistantTurn(); }
    };
    abortController.signal.addEventListener('abort', cancelEdits, { once: true });
    const handleComplete = (fullText: string) => settleTurnAfter(
      turnTelemetry,
      () => completeTurn(fullText),
      () => ({ scriptEdited: responseEditState.appliedAny || responseEditState.fallbackApplied }),
    );
    const outcome = await runModelRequest({
      promptVersion: 'viewer.script-chat.v1', route, proxyUrl: LLM_PROXY_URL, messages: prepared.streamMessages, system: prepared.systemPrompt,
      signal: abortController.signal, maxOutputTokens: OUTPUT_TOKEN_RESERVE, budget: task.budget,
      timeoutMs: 120_000, onChunk: handleChunk,
      onUsageInfo: (info) => { if (ownsRequest()) setChatUsage(info); },
    }).finally(() => {
      abortController.signal.removeEventListener('abort', cancelEdits);
      task.cancel = undefined;
    });
    if (!ownsTask()) return;
    task.truncated = outcome.kind === 'truncated';
    task.continuationText = outcome.kind === 'truncated' ? assembleScriptResponse(outcome.text, continuationBase) : undefined;
    task.continuationScript = outcome.kind === 'truncated' ? { revision: responseBaseRevision, content: responseBaseContent } : undefined;
    if (outcome.kind === 'completed' && ownsRequest()) {
      setLastFinishReason(null);
      await handleComplete(outcome.text);
    } else {
      rollbackAssistantTurnIfNeeded();
      commitAssistantTurn();
      const partial = useViewerStore.getState().chatStreamingContent;
      if (partial) finalizeAssistant(partial);
      else { setChatStatus('idle'); setChatAbortController(null); }
      if (outcome.kind === 'truncated') {
        turnTelemetry.noteFinishReason(outcome.finishReason);
        turnTelemetry.finish('error', { error: new Error('output-limit') });
        setLastFinishReason('length');
        setChatError('Response reached output limit. Click Continue to resume.');
      } else if (outcome.kind === 'cancelled' || abortController.signal.aborted) {
        turnTelemetry.finish('aborted');
      } else {
        const message = outcome.kind === 'refused' ? t('chat.panel.taskBudgetExhausted')
          : outcome.kind === 'timeout' ? t('chat.panel.requestTimeout') : outcome.kind === 'error' ? outcome.message : 'Request cancelled.';
        turnTelemetry.finish('error', { error: new Error(message) });
        setChatError(message);
      }
    }
  }, [
    activeModel, attachments, addMessage, setChatStatus, finalizeAssistant,
    setChatError, setChatAbortController, setChatUsage, resizeInput,
    triggerAutoRepair, execute, extensionHost, setChatToolReady,
    handleAuthoringResponse, openByokModal,
    setAuthoringTelemetry, setInputText, setUserScrolledUp, setLastFinishReason,
    authoringHintShownRef, t,
  ]);
  doSendRef.current = doSend;

  useEffect(() => {
    if (!pendingPrompt || status === 'sending' || status === 'streaming') return;
    consumePendingPrompt();
    const intent: ScriptMutationIntent | undefined = (
      pendingPrompt.startsWith('The script needs a root-cause repair.')
      || pendingPrompt.startsWith('The script needs a targeted fix.')
    ) ? 'repair' : undefined;
    void doSend(pendingPrompt, { intent });
  }, [pendingPrompt, status, consumePendingPrompt, doSend]);

  useEffect(() => {
    if (!pendingRepairRequest || status === 'sending' || status === 'streaming') return;
    consumePendingRepairRequest();
    void doSend(buildRepairPromptFromLiveState(pendingRepairRequest), {
      intent: 'repair',
      repairDiagnostics: pendingRepairRequest.diagnostics,
      requestedRepairScope: pendingRepairRequest.requestedRepairScope,
      rootCauseKey: pendingRepairRequest.rootCauseKey,
    });
  }, [pendingRepairRequest, status, consumePendingRepairRequest, buildRepairPromptFromLiveState, doSend]);

  const handleContinue = useCallback(() => {
    const state = useViewerStore.getState();
    const partial = state.chatStreamingContent.trim();
    const lastAssistant = [...state.chatMessages].reverse().find((m) => m.role === 'assistant');
    const continuationBase = currentScriptTask()?.continuationText || partial || lastAssistant?.content || '';
    if (!continuationBase) return;
    if (partial) finalizeAssistant(partial);
    setChatError(null);
    void doSend(CONTINUE_PROMPT, { continuationBase, task: currentScriptTask() ?? undefined });
  }, [doSend, finalizeAssistant, setChatError]);

  const handleStop = useCallback(() => {
    const controller = useViewerStore.getState().chatAbortController;
    if (controller) {
      controller.abort();
      const partial = useViewerStore.getState().chatStreamingContent;
      if (partial) finalizeAssistant(partial);
      else { setChatStatus('idle'); setChatAbortController(null); }
    }
  }, [finalizeAssistant, setChatStatus, setChatAbortController]);

  const handleFixError = useCallback((code: string, errorMsg: string) => {
    const diagnostics = useViewerStore.getState().scriptLastDiagnostics;
    const liveCode = useViewerStore.getState().scriptEditorContent;
    const staleCode = code.trim() !== liveCode.trim() ? code : undefined;
    void doSend(buildRepairPromptFromLiveState({
      error: errorMsg, diagnostics, staleCodeBlock: staleCode, reason: 'runtime',
    }), {
      intent: 'repair',
      repairDiagnostics: diagnostics,
      requestedRepairScope: getPrimaryRootCause(diagnostics)?.repairScope,
      rootCauseKey: getPrimaryRootCause(diagnostics)?.rootCauseKey,
    });
  }, [buildRepairPromptFromLiveState, doSend]);

  return { doSend, handleContinue, handleStop, handleFixError };
}
