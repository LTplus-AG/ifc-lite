/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ChatPanel — Interactive LLM chat with live 3D model generation.
 *
 * Features:
 * - Streaming responses with blinking cursor
 * - Executable code blocks with "Run" and "Fix this" buttons
 * - Drag-and-drop file upload with visual dropzone
 * - Smart auto-scroll with "scroll to bottom" button
 * - Clickable example prompts in empty state
 * - Auto-execute toggle for hands-free workflow
 * - Keyboard shortcuts (Cmd+L focus, Escape close)
 * - Conversation persistence via localStorage
 * - Clear confirmation dialog
 * - Error-to-LLM feedback loop for failed scripts
 */

import { isFeatureEnabled } from '@/lib/features';
import { useCallback, useRef, useEffect, useState, type KeyboardEvent } from 'react';
import { X, Send, Square, Paperclip, ArrowDown, Wrench, Image as ImageIcon } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { PromoteToolDialog } from '@/components/extensions/PromoteToolDialog';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { ChatMessageComponent } from './chat/ChatMessage';
import { ChatPanelHeader } from './chat/ChatPanelHeader';
import { useChatAttachments } from './chat/chatAttachments';
import {
  buildUserTurnMessage,
  formatRepairPromptFromState,
  OUTPUT_TOKEN_RESERVE,
  packAuthoredExtensionBundle,
  prepareChatTurnPayload,
  type AuthoringTelemetry,
} from './chat/chatTurnContext';
import { LLM_PROXY_URL, runModelRequest } from '@/lib/llm/request-service';
import type { UsageInfo } from '@/lib/llm/stream-client';
import { beginScriptTask, continuationRevision, currentScriptTask, ownsScriptTask, type ScriptTask } from '@/lib/llm/script-task';
import { assembleScriptResponse, createScriptResponse } from '@/lib/llm/script-response';
import { extractCodeBlocks } from '@/lib/llm/code-extractor';
import { fetchUsageSnapshot } from '@/lib/llm/usage-quota';
import { getPrimaryRootCause, type RepairScope, type ScriptDiagnostic } from '@/lib/llm/script-diagnostics';
import { shortcutLabel } from '@/lib/commands/shortcut-label';
import { registerKeyboardCommand } from '@/lib/commands/dispatcher';
import { buildRepairSessionKey, getEscalatedRepairScope, pruneMessagesForRepair } from '@/lib/llm/repair-loop';
import type { ChatRepairRequest } from '@/lib/llm/types';
import { type ScriptMutationIntent } from '@/lib/llm/script-preservation';
import { getModelById } from '@/lib/llm/models';
import { resolveStreamRoute } from '@/lib/llm/byok-guard';
import { settleTurnAfter, startChatTurnTelemetry } from '@/lib/llm/chat-telemetry';
import { getApiKeys, hasAnthropicKey, hasOpenaiKey, subscribeApiKeys } from '@/services/api-keys';
import { ByokKeyModal } from './chat/ByokKeyModal';
import type { BYOKProvider } from '@/lib/llm/clipboard-detect';
import { useSandbox } from '@/hooks/useSandbox';
import { useOptionalExtensionHost } from '@/sdk/ExtensionHostProvider';
import { classifyIntent } from '@ifc-lite/extensions';

// Environment variable for the proxy URL
const PROXY_URL = LLM_PROXY_URL;

const EXAMPLE_PROMPTS = [
  'Create a 3-story house with walls, slabs, and a gable roof',
  'Color all IfcWalls by their fire rating',
  'Export a quantity takeoff as CSV',
  'Create a skyscraper with 4x4 column grid, 30x40m, concrete shaft',
];

const CONTINUE_PROMPT = 'Continue from exactly where your last response stopped. Do not repeat previously generated text.';
const USAGE_REFRESH_INTERVAL_MS = 15_000;

interface ChatSendOptions {
  task?: ScriptTask;
  continuationBase?: string;
  intent?: ScriptMutationIntent;
  repairDiagnostics?: ScriptDiagnostic[];
  requestedRepairScope?: RepairScope;
  rootCauseKey?: string;
}

interface ChatPanelProps {
  onClose?: () => void;
}

export function ChatPanel({ onClose }: ChatPanelProps) {
  const { t } = useTranslation();
  const extensionHost = useOptionalExtensionHost();
  /** Most recent chat classification; surfaced in the status bar as authoring telemetry. */
  const [authoringTelemetry, setAuthoringTelemetry] = useState<AuthoringTelemetry | null>(null);
  const setPendingAuthoredBundle = useViewerStore((s) => s.setPendingAuthoredBundle);
  const setExtensionsPanelVisible = useViewerStore((s) => s.setExtensionsPanelVisible);
  const setExtensionsRequestedView = useViewerStore((s) => s.setExtensionsRequestedView);
  const setScriptPanelVisible = useViewerStore((s) => s.setScriptPanelVisible);
  const chatToolReady = useViewerStore((s) => s.chatToolReady);
  const setChatToolReady = useViewerStore((s) => s.setChatToolReady);
  /**
   * Local: the inline Promote-to-tool dialog (script path). `source`
   * is snapshotted from the live editor when the dialog opens — the
   * dialog is modal so the script can't change underneath it, and
   * snapshotting avoids re-rendering ChatPanel on every keystroke.
   */
  const [promoteFromChat, setPromoteFromChat] = useState<{ open: boolean; source: string }>({
    open: false,
    source: '',
  });
  /** One-shot guard for the "use the Ideas panel" authoring hint toast. */
  const authoringHintShownRef = useRef(false);

  /**
   * Try to parse an authoring response as an extension bundle. If it
   * validates, pack it and surface a toast linking to the Extensions
   * panel for the user to review and install. Failures stay silent —
   * the regular chat flow already showed the response.
   */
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
  const messages = useViewerStore((s) => s.chatMessages);
  const status = useViewerStore((s) => s.chatStatus);
  const streamingContent = useViewerStore((s) => s.chatStreamingContent);
  const activeModel = useViewerStore((s) => s.chatActiveModel);
  const autoExecute = useViewerStore((s) => s.chatAutoExecute);
  const error = useViewerStore((s) => s.chatError);
  const attachments = useViewerStore((s) => s.chatAttachments);
  const addMessage = useViewerStore((s) => s.addChatMessage);
  const setChatStatus = useViewerStore((s) => s.setChatStatus);
  const finalizeAssistant = useViewerStore((s) => s.finalizeAssistantMessage);
  const setChatError = useViewerStore((s) => s.setChatError);
  const setChatAbortController = useViewerStore((s) => s.setChatAbortController);
  const setAutoExecute = useViewerStore((s) => s.setChatAutoExecute);
  const removeAttachment = useViewerStore((s) => s.removeChatAttachment);
  const clearMessages = useViewerStore((s) => s.clearChatMessages);
  const resetScriptEditorForNewChat = useViewerStore((s) => s.resetScriptEditorForNewChat);
  const pendingPrompt = useViewerStore((s) => s.chatPendingPrompt);
  const consumePendingPrompt = useViewerStore((s) => s.consumeChatPendingPrompt);
  const pendingRepairRequest = useViewerStore((s) => s.chatPendingRepairRequest);
  const consumePendingRepairRequest = useViewerStore((s) => s.consumeChatPendingRepairRequest);
  const setChatHasByokKey = useViewerStore((s) => s.setChatHasByokKey);
  const usage = useViewerStore((s) => s.chatUsage);
  const setChatUsage = useViewerStore((s) => s.setChatUsage);
  const { execute } = useSandbox();

  // Sync BYOK key availability into the store and track per-provider state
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

  // BYOK key modal — controlled state for both auto-open (on locked-model pick)
  // and manual open via the header 🔑 button. `provider` selects the initial tab.
  const [byokModal, setByokModal] = useState<{ open: boolean; provider: BYOKProvider }>({
    open: false,
    provider: 'anthropic',
  });
  const openByokModal = useCallback((provider: BYOKProvider) => {
    setByokModal({ open: true, provider });
  }, []);
  const closeByokModal = useCallback(() => {
    setByokModal((s) => ({ ...s, open: false }));
  }, []);

  // The usage indicator tracks the free-tier proxy quota we enforce server-side.
  // BYOK routes go directly from the browser to the provider, so the user's
  // own provider account is what gates them — our quota doesn't apply, and
  // showing it here is misleading. Hide it whenever the active model is
  // direct-to-provider.
  const activeModelSource = getModelById(activeModel)?.source ?? 'proxy';
  const displayUsage: UsageInfo | null = activeModelSource === 'proxy' ? usage : null;
  const usageResetLabel = displayUsage?.resetAt && displayUsage.resetAt > 0
    ? new Date(displayUsage.resetAt * 1000).toLocaleDateString()
    : '—';

  const [inputText, setInputText] = useState('');
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [userScrolledUp, setUserScrolledUp] = useState(false);
  const [lastFinishReason, setLastFinishReason] = useState<string | null>(null);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const autoRepairAttemptCountsRef = useRef(new Map<string, { attempts: number; lastScope: RepairScope }>());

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

  const resizeInput = useCallback(() => {
    const target = inputRef.current;
    if (!target) return;
    target.style.height = 'auto';
    target.style.height = `${Math.min(target.scrollHeight, 120)}px`;
  }, []);

  useEffect(() => {
    resizeInput();
  }, [inputText, resizeInput]);

  // ── Smart auto-scroll ──
  // Only auto-scroll if user hasn't scrolled up to read old messages
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!userScrolledUp) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, streamingContent, userScrolledUp]);

  // Detect whether user has scrolled up from the bottom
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

  // Focus input on mount
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Keep usage meter hydrated even before first prompt and refresh periodically.
  useEffect(() => {
    let cancelled = false;
    const refreshUsage = async () => {
      const snapshot = await fetchUsageSnapshot(PROXY_URL);
      if (!cancelled && snapshot.ok) {
        setChatUsage(snapshot.usage);
      }
    };

    void refreshUsage();
    const timer = window.setInterval(() => {
      void refreshUsage();
    }, USAGE_REFRESH_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [setChatUsage]);

  // ── Keyboard shortcuts ──
  useEffect(() => {
    const removeFocus = registerKeyboardCommand('chat.focusInput', () => {
      inputRef.current?.focus();
    }, { allowInTextEntry: true });
    const removeClose = registerKeyboardCommand('chat.close', () => {
      if (!onClose) return false;
      const isChatFocused = document.activeElement === inputRef.current;
      if (isChatFocused && inputText) return false;
      onClose();
    }, { allowInTextEntry: true, layer: 'popover' });
    return () => { removeFocus(); removeClose(); };
  }, [onClose, inputText]);

  const buildRepairPromptFromLiveState = useCallback(
    (request: ChatRepairRequest) => formatRepairPromptFromState(request, useViewerStore.getState()),
    [],
  );

  const triggerAutoRepair = (request: ChatRepairRequest, task: ScriptTask) => {
    if (!ownsScriptTask(task)) return;
    const state = useViewerStore.getState();
    const diagnostics = request.diagnostics ?? state.scriptLastDiagnostics;
    const primaryRootCause = getPrimaryRootCause(diagnostics);
    const sessionKey = buildRepairSessionKey({
      diagnostics,
      currentCode: state.scriptEditorContent,
    });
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

    void doSend(buildRepairPromptFromLiveState({
      ...request,
      diagnostics,
      requestedRepairScope: requestedScope,
      rootCauseKey: primaryRootCause?.rootCauseKey,
    }), {
      intent: 'repair',
      task,
      repairDiagnostics: diagnostics,
      requestedRepairScope: requestedScope,
      rootCauseKey: primaryRootCause?.rootCauseKey,
    });
  };

  // ── Core send logic ──
  const doSend = useCallback(async (text: string, options?: ChatSendOptions) => {
    const currentStatus = useViewerStore.getState().chatStatus;
    if (!text.trim() || currentStatus === 'streaming' || currentStatus === 'sending' || (options?.task && !ownsScriptTask(options.task))) return;
    // Clear any stale post-authoring CTA — this turn re-establishes it
    // on completion if it's another authoring turn.
    setChatToolReady(null);

    // Classify the prompt for the action log and to nudge the user
    // toward plan-first authoring when appropriate. The classifier is
    // rule-based and content-free metadata only — we record the coarse
    // intent the message looks like, never the prompt text itself.
    const classified = options?.intent === 'repair'
      ? { intent: 'one-shot' as const, confidence: 1, reason: 'repair turn' }
      : classifyIntent(text, {
          hasExistingExtension: false,
          hasLoadedModel: useViewerStore.getState().models.size > 0,
        });
    extensionHost?.emitAction('chat.message', {
      intent: classified.intent === 'out-of-scope' ? 'one-shot' : classified.intent,
    });
    // For high-confidence authoring/fork intents, suggest the
    // plan-first path. Non-blocking — we still send through the
    // existing chat pipeline so the user always gets a response.
    if (
      (classified.intent === 'authoring' || classified.intent === 'fork')
      && classified.confidence >= 0.75
      && !options?.intent
    ) {
      // Show the "use the Ideas panel" hint at most once per chat
      // session — a multi-turn authoring conversation shouldn't
      // re-toast it on every message.
      if (!authoringHintShownRef.current) {
        authoringHintShownRef.current = true;
        toast.info(
          classified.intent === 'fork'
            ? 'Heads up: that reads like a fork. Use the Extensions → Ideas panel for diff-based authoring.'
            : 'Heads up: that reads like an authoring request. The Extensions → Ideas panel offers plan-first authoring.',
        );
      }
      setAuthoringTelemetry({ intent: classified.intent, startedAt: Date.now() });
    } else if (classified.intent !== 'authoring' && classified.intent !== 'fork') {
      setAuthoringTelemetry(null);
    }

    // Authoring turns write code into the Script Editor — open it so
    // the user watches the tool take shape instead of only seeing
    // chat text. Chat is *part* of the authoring surface, not a
    // detour away from it.
    if (classified.intent === 'authoring' || classified.intent === 'fork') {
      setScriptPanelVisible(true);
    }

    // Resolve the stream route BEFORE any user-visible side effects (adding
    // the user message, clearing attachments, setting sending state). If the
    // selected BYOK model has no key, bail out now so the chat transcript
    // doesn't stack orphaned user messages on repeated sends.
    const route = resolveStreamRoute(activeModel, getApiKeys());
    if (route.kind === 'missing-key') {
      openByokModal(route.provider);
      setChatError(
        `${route.provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} key required for this model — set it up to continue.`,
      );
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
    if (responseIntent !== 'repair') {
      autoRepairAttemptCountsRef.current.clear();
    }
    const liveState = useViewerStore.getState();
    const currentMessages = responseIntent === 'repair'
      ? pruneMessagesForRepair(liveState.chatMessages)
      : liveState.chatMessages;
    const liveScriptContext = {
      content: liveState.scriptEditorContent,
      revision: continuationRevision(task, Boolean(continuationBase), liveState),
      selection: liveState.scriptEditorSelection,
    };
    const liveDiagnostics = liveState.scriptLastDiagnostics;
    const effectiveDiagnostics = options?.repairDiagnostics ?? liveDiagnostics;
    const primaryRootCause = options?.rootCauseKey
      ? { rootCauseKey: options.rootCauseKey, repairScope: options.requestedRepairScope ?? 'local' }
      : getPrimaryRootCause(effectiveDiagnostics);
    setLastFinishReason(null);

    const turnMsg = buildUserTurnMessage(activeModel, text, attachments);
    if (turnMsg.warning) setChatError(turnMsg.warning);
    addMessage(turnMsg.userMessage);
    setInputText('');
    setChatStatus('sending');
    setUserScrolledUp(false);

    // Reset textarea height
    resizeInput();

    // Check for auto-captured viewport screenshot to include
    const pendingViewportScreenshot = useViewerStore.getState().chatViewportScreenshot;
    if (pendingViewportScreenshot) {
      useViewerStore.getState().setChatViewportScreenshot(null);
    }

    const prepared = await prepareChatTurnPayload({
      activeModel,
      userText: text,
      attachments,
      currentMessages,
      pendingViewportScreenshot,
      liveScriptContext,
      effectiveDiagnostics,
      includeAuthoringContract:
        classified.intent === 'authoring' || classified.intent === 'fork',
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
    const { streamMessages, systemPrompt } = prepared;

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
    let pendingAttachmentsCleared = attachments.length === 0;
    const turnTelemetry = startChatTurnTelemetry({
      route: route.kind, modelId: activeModel, turnCount: streamMessages.length, attachmentCount: attachments.length,
      kind: continuationBase ? 'continue' : options?.intent === 'repair' ? 'repair' : 'chat',
    });

    const clearPendingAttachmentsOnce = () => {
      if (pendingAttachmentsCleared) return;
      for (const attachment of attachments) useViewerStore.getState().removeChatAttachment(attachment.id);
      pendingAttachmentsCleared = true;
    };

    const response = createScriptResponse({ responseBaseRevision, responseBaseContent, editParseOptions, responseIntent,
      continuationBase, clearPendingAttachmentsOnce, onFirstChunk: () => turnTelemetry.noteFirstChunk(), execute,
      triggerAutoRepair: request => triggerAutoRepair(request, task),
      offerBundle: (classified.intent === 'authoring' || classified.intent === 'fork') && !options?.intent,
      handleAuthoringResponse, ownsRequest, ownsTask,
    });
    const { handleChunk, completeTurn, rollbackAssistantTurnIfNeeded, commitAssistantTurn, responseEditState } = response;
    const cancelEdits = () => {
      if (ownsTask()) { rollbackAssistantTurnIfNeeded(); commitAssistantTurn(); }
    };
    abortController.signal.addEventListener('abort', cancelEdits, { once: true });
    const handleComplete = (fullText: string) => settleTurnAfter(turnTelemetry, () => completeTurn(fullText),
      () => ({ scriptEdited: responseEditState.appliedAny || responseEditState.fallbackApplied }));
    const outcome = await runModelRequest({ promptVersion: 'viewer.script-chat.v1', route, proxyUrl: PROXY_URL, messages: streamMessages, system: systemPrompt,
      signal: abortController.signal, maxOutputTokens: OUTPUT_TOKEN_RESERVE, budget: task.budget,
      timeoutMs: 120_000, onChunk: handleChunk,
      onUsageInfo: info => { if (ownsRequest()) setChatUsage(info); },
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
      // Partial requests never run completion-only script, installation or repair effects.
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
    status, activeModel, attachments,
    addMessage, setChatStatus, finalizeAssistant,
    setChatError, setChatAbortController, setChatUsage, resizeInput,
    buildRepairPromptFromLiveState, triggerAutoRepair, execute, extensionHost,
    setChatToolReady, handleAuthoringResponse, setScriptPanelVisible,
    t,
  ]);

  const handleSend = useCallback(() => {
    doSend(inputText);
  }, [doSend, inputText]);

  // Allow other panels (e.g. ScriptPanel errors) to trigger a chat repair turn.
  useEffect(() => {
    if (!pendingPrompt) return;
    if (status === 'sending' || status === 'streaming') return;
    consumePendingPrompt();
    const intent: ScriptMutationIntent | undefined = (
      pendingPrompt.startsWith('The script needs a root-cause repair.')
      || pendingPrompt.startsWith('The script needs a targeted fix.')
    )
      ? 'repair'
      : undefined;
    void doSend(pendingPrompt, { intent });
  }, [pendingPrompt, status, consumePendingPrompt, doSend]);

  useEffect(() => {
    if (!pendingRepairRequest) return;
    if (status === 'sending' || status === 'streaming') return;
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
    // Preserve the partial completion in history, then request continuation.
    if (partial) {
      finalizeAssistant(partial);
    }
    setChatError(null);
    doSend(CONTINUE_PROMPT, { continuationBase, task: currentScriptTask() ?? undefined });
  }, [doSend, finalizeAssistant, setChatError]);

  const handleStop = useCallback(() => {
    const controller = useViewerStore.getState().chatAbortController;
    if (controller) {
      controller.abort();
      const partial = useViewerStore.getState().chatStreamingContent;
      if (partial) {
        finalizeAssistant(partial);
      } else {
        setChatStatus('idle');
        setChatAbortController(null);
      }
    }
  }, [finalizeAssistant, setChatStatus, setChatAbortController]);

  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }, [handleSend]);

  // ── Error feedback (Fix this) ──
  const handleFixError = useCallback((code: string, errorMsg: string) => {
    const diagnostics = useViewerStore.getState().scriptLastDiagnostics;
    const liveCode = useViewerStore.getState().scriptEditorContent;
    const staleCode = code.trim() !== liveCode.trim() ? code : undefined;
    void doSend(buildRepairPromptFromLiveState({
      error: errorMsg,
      diagnostics,
      staleCodeBlock: staleCode,
      reason: 'runtime',
    }), {
      intent: 'repair',
      repairDiagnostics: diagnostics,
      requestedRepairScope: getPrimaryRootCause(diagnostics)?.repairScope,
      rootCauseKey: getPrimaryRootCause(diagnostics)?.rootCauseKey,
    });
  }, [buildRepairPromptFromLiveState, doSend]);

  // ── Clickable example prompts ──
  const handleExampleClick = useCallback((prompt: string) => {
    setInputText(prompt);
    inputRef.current?.focus();
  }, []);

  // ── Clear with confirmation ──
  const handleClearClick = useCallback(() => {
    cancelUploads();
    if (messages.length <= 2) {
      clearMessages();
      resetScriptEditorForNewChat();
      setChatToolReady(null);
      authoringHintShownRef.current = false;
      setInputText('');
      setLastFinishReason(null);
    } else {
      setShowClearConfirm(true);
    }
  }, [messages.length, clearMessages, resetScriptEditorForNewChat, setChatToolReady, cancelUploads]);

  const confirmClear = useCallback(() => {
    cancelUploads();
    clearMessages();
    resetScriptEditorForNewChat();
    setChatToolReady(null);
    authoringHintShownRef.current = false;
    setInputText('');
    setLastFinishReason(null);
    setShowClearConfirm(false);
  }, [clearMessages, resetScriptEditorForNewChat, setChatToolReady, cancelUploads]);

  const isActive = status === 'streaming' || status === 'sending';
  const modelForUi = getModelById(activeModel);
  const modelSupportsImages = modelForUi?.supportsImages ?? false;
  const modelSupportsFiles = modelForUi?.supportsFileAttachments ?? true;
  const attachmentAccept = [
    modelSupportsFiles
      ? '.csv,.json,.txt,.tsv,.md,.markdown,text/markdown,.pdf,application/pdf,.xlsx,.xls,.ods,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/vnd.oasis.opendocument.spreadsheet'
      : '',
    modelSupportsImages ? 'image/*' : '',
  ].filter(Boolean).join(',');
  const canAttachInput = modelSupportsFiles || modelSupportsImages;
  // Detect when selected model needs a missing BYOK key (reactive state, not raw reads)
  const modelSource = modelForUi?.source ?? 'proxy';
  const needsAnthropicKey = modelSource === 'anthropic' && !keyStateAnthropic;
  const needsOpenaiKey = modelSource === 'openai' && !keyStateOpenai;
  const needsByokKey = needsAnthropicKey || needsOpenaiKey;

  // Auto-open the BYOK modal when the user picks a locked model. We only fire on
  // the *transition* into needsByokKey so the modal doesn't keep popping back up
  // after the user dismisses it without entering a key.
  const prevNeedsByokRef = useRef(false);
  useEffect(() => {
    if (needsByokKey && !prevNeedsByokRef.current) {
      openByokModal(needsAnthropicKey ? 'anthropic' : 'openai');
    }
    prevNeedsByokRef.current = needsByokKey;
  }, [needsByokKey, needsAnthropicKey, openByokModal]);
  const showSupportEmail = Boolean(error && error.includes('louis@ltplus.com'));
  const canContinue = Boolean(
    !isActive && (streamingContent.trim().length > 0 || lastFinishReason === 'length' || currentScriptTask()?.truncated),
  );
  return (
    <div
      className="h-full flex flex-col bg-background relative"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {/* Drag overlay */}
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

      {/* Messages */}
      <div className="flex-1 min-h-0 overflow-y-auto relative" ref={scrollRef}>
        {/* Empty state */}
        {messages.length === 0 && !streamingContent && (
          <div className="flex flex-col justify-end h-full px-3 pb-2">
            <p className="text-xs text-muted-foreground mb-2">{t('chat.panel.emptyStateHint')}</p>
            <div className="flex flex-col gap-1">
              {EXAMPLE_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  onClick={() => handleExampleClick(prompt)}
                  className="text-xs text-left px-2.5 py-1.5 rounded border border-transparent hover:border-border hover:bg-muted/50 text-muted-foreground hover:text-foreground transition-colors"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Message list */}
        {messages.map((msg) => (
          <ChatMessageComponent
            key={msg.id}
            message={msg}
            onFixError={handleFixError}
          />
        ))}

        {/* Streaming assistant response */}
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

        {/* Sending indicator */}
        {status === 'sending' && (
          <div className="flex items-center gap-2 px-3 py-2 text-muted-foreground">
            <Spinner size="sm" />
            <span className="text-xs">{t('chat.panel.sendingIndicator')}</span>
          </div>
        )}

        {/* Extension installation stays beside authored code when the host
            enables extensions. Both the CTA and dialog honour that gate. */}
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
              <Button
                size="sm"
                onClick={() => {
                  if (chatToolReady.kind === 'bundle') {
                    setExtensionsRequestedView('installed');
                    setExtensionsPanelVisible(true);
                  } else {
                    setPromoteFromChat({
                      open: true,
                      source: useViewerStore.getState().scriptEditorContent,
                    });
                  }
                  setChatToolReady(null);
                }}
              >
                <Wrench className="mr-1 h-3.5 w-3.5" />
                {chatToolReady.kind === 'bundle' ? t('chat.panel.reviewInstallButton') : t('chat.panel.installAsToolButton')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setChatToolReady(null)}
              >
                {t('chat.panel.notNowButton')}
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Scroll to bottom button */}
      {showScrollBtn && (
        <div className="absolute bottom-[120px] right-4 z-20">
          <IconButton
            label={t('chat.panel.scrollToBottomLabel')}
            variant="outline"
            size="icon-xs"
            onClick={scrollToBottom}
            className="rounded-full shadow-md bg-background"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      )}

      {/* Error display */}
      {error && (
        <div className="px-3 py-1.5 bg-destructive/10 text-destructive text-xs border-t flex items-center justify-between gap-2">
          <span>{error}</span>
          <div className="flex items-center gap-2">
            {canContinue && (
              <Button
                variant="outline"
                size="sm"
                className="h-5 px-2 text-xs"
                onClick={handleContinue}
              >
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

      {/* Attachments preview */}
      {attachments.length > 0 && (
        <div className="px-2 py-1 border-t flex flex-wrap gap-1">
          {attachments.map((a) => (
            <span
              key={a.id}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-muted text-xs"
            >
              {a.isImage ? (
                <>
                  {a.imageBase64 && (
                    <img
                      src={a.imageBase64}
                      alt={a.name}
                      className="h-6 w-6 object-cover rounded"
                    />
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
                onClick={() => removeAttachment(a.id)}
              >
                <X className="h-3 w-3" />
              </IconButton>
            </span>
          ))}
        </div>
      )}

      {/* Promote-to-tool dialog, opened from the post-authoring CTA.
          `source` was snapshotted from the editor at open time. */}
      <PromoteToolDialog
        open={isFeatureEnabled('automate.extensions') && promoteFromChat.open}
        source={promoteFromChat.source}
        onClose={() => setPromoteFromChat((p) => ({ ...p, open: false }))}
      />

      {/* Input area */}
      <div className="shrink-0 border-t p-2">
        <div className="flex items-end gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept={attachmentAccept}
            multiple
            onChange={handleFileUpload}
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
            onChange={(e) => {
              setInputText(e.target.value);
              resizeInput();
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={needsByokKey
              ? t('chat.panel.placeholderNeedsKey', {
                  provider: needsAnthropicKey ? t('chat.panel.providerAnthropic') : t('chat.panel.providerOpenai'),
                })
              : t('chat.panel.placeholderDefault')}
            rows={1}
            className="flex-1 resize-none rounded-md border border-input bg-background text-foreground placeholder:text-muted-foreground px-3 py-1.5 text-sm min-h-[32px] max-h-[120px] focus:outline-none focus:ring-1 focus:ring-ring"
            style={{ height: 'auto', overflow: 'hidden' }}
            disabled={needsByokKey}
          />

          {isActive ? (
            <IconButton
              label={t('chat.panel.stopGeneratingTooltip')}
              size="icon-xs"
              onClick={handleStop}
              className="shrink-0 mb-0.5"
            >
              <Square className="h-3.5 w-3.5" />
            </IconButton>
          ) : (
            <IconButton
              label={t('chat.panel.sendTooltip')}
              variant="default"
              size="icon-xs"
              onClick={handleSend}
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
                      className={`h-full rounded-full transition-all ${displayUsage.pct >= 90 ? 'bg-danger-solid' : displayUsage.pct >= 70 ? 'bg-warn-solid' : 'bg-ok-solid'
                        }`}
                      style={{ width: `${Math.min(100, displayUsage.pct)}%` }}
                    />
                  </div>
                  <span className="text-xs text-muted-foreground tabular-nums">{displayUsage.pct}%</span>
                </div>
              </TooltipTrigger>
              <TooltipContent>
                {displayUsage.type === 'credits'
                  ? t('chat.panel.usageCredits', { used: displayUsage.used, limit: displayUsage.limit, resetLabel: usageResetLabel })
                  : t('chat.panel.usageRequests', { used: displayUsage.used, limit: displayUsage.limit, resetLabel: usageResetLabel })
                }
              </TooltipContent>
            </Tooltip>
          ) : (
            <span className="text-xs text-muted-foreground">{t('chat.panel.shiftEnterHint')}</span>
          )}
          <span className="text-xs text-muted-foreground">{shortcutLabel('chat.focusInput')}</span>
        </div>
      </div>

      <ByokKeyModal
        open={byokModal.open}
        onOpenChange={(open) => (open ? openByokModal(byokModal.provider) : closeByokModal())}
        initialProvider={byokModal.provider}
      />
    </div>
  );
}
