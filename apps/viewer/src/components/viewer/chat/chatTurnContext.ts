/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure turn-preparation helpers for ChatPanel:
 * - Authored extension bundle validation and packing
 * - Attachment capability filtering, viewport screenshot compression,
 *   system prompt assembly, and token-budget message compaction.
 */

import { collectActiveFileAttachments } from '@/lib/attachments';
import { withA2uiPrompt } from '@/lib/llm/a2ui-prompt';
import { getModelContext } from '@/lib/llm/context-builder';
import { buildStreamMessagesForModel, filterAttachmentsForModel } from '@/lib/llm/message-capabilities';
import { getModelById } from '@/lib/llm/models';
import type { ScriptDiagnostic } from '@/lib/llm/script-diagnostics';
import { buildSystemPrompt } from '@/lib/llm/system-prompt';
import { buildErrorFeedbackContent } from '@/store/slices/chatSlice';
import type { ChatMessage, ChatRepairRequest, FileAttachment, ScriptEditorSelection } from '@/lib/llm/types';
import { packBundle, validateBundleResponse } from '@ifc-lite/extensions';
import { MAX_INLINE_IMAGE_DATA_URL_CHARS } from './chatAttachments';
import {
  compressDataUrlImage,
  estimateMessagesTokens,
  estimateTextTokens,
  summarizeDroppedMessages,
} from './chatPanelHelpers';

export const OUTPUT_TOKEN_RESERVE = 9_000;
const INPUT_BUDGET_RATIO = 0.72;
const MIN_INPUT_BUDGET = 8_000;
const MAX_RECENT_MESSAGES = 48;

export interface AuthoringTelemetry {
  intent: 'authoring' | 'fork';
  startedAt: number;
}

export function packAuthoredExtensionBundle(fullText: string): { name: string; bytes: Uint8Array } | null {
  const result = validateBundleResponse(fullText);
  if (!result.ok || !result.manifest || !result.parsed) return null;
  const files = new Map<string, { path: string; bytes: Uint8Array; text?: string }>();
  const encoder = new TextEncoder();
  const manifestText = JSON.stringify(result.manifest, null, 2);
  files.set('manifest.json', { path: 'manifest.json', bytes: encoder.encode(manifestText), text: manifestText });
  for (const [path, text] of Object.entries(result.parsed.files)) {
    files.set(path, { path, bytes: encoder.encode(text), text });
  }
  return { name: result.manifest.name, bytes: packBundle({ manifest: result.manifest, files }) };
}

export interface PrepareTurnInput {
  activeModel: string;
  userText: string;
  attachments: FileAttachment[];
  currentMessages: ChatMessage[];
  pendingViewportScreenshot: string | null;
  liveScriptContext: {
    content: string;
    revision: number;
    selection: ScriptEditorSelection;
  };
  effectiveDiagnostics: ScriptDiagnostic[];
  includeAuthoringContract: boolean;
  getPersonalOverlay: () => Promise<string | undefined>;
}

export interface PreparedTurnPayload {
  userMessage: ChatMessage;
  streamMessages: ReturnType<typeof buildStreamMessagesForModel>['messages'];
  systemPrompt: string;
  warnings: string[];
}

export function buildUserTurnMessage(
  activeModel: string,
  userText: string,
  attachments: FileAttachment[],
): {
  userMessage: ChatMessage;
  acceptedAttachments: FileAttachment[];
  supportsImages: boolean;
  supportsFileAttachments: boolean;
  warning: string | null;
} {
  const activeModelInfo = getModelById(activeModel);
  const supportsImages = activeModelInfo?.supportsImages ?? false;
  const supportsFileAttachments = activeModelInfo?.supportsFileAttachments ?? true;
  const filtered = filterAttachmentsForModel(attachments, supportsImages, supportsFileAttachments);
  const dropped: string[] = [];
  if (filtered.droppedImages > 0) dropped.push('image attachments');
  if (filtered.droppedFiles > 0) dropped.push('file attachments');
  const warning = dropped.length > 0
    ? `Selected model does not support ${dropped.join(' and ')}. Unsupported attachments were skipped.`
    : null;
  const userMessage: ChatMessage = {
    id: crypto.randomUUID(),
    role: 'user',
    content: userText.trim(),
    createdAt: Date.now(),
    attachments: filtered.accepted.length > 0 ? [...filtered.accepted] : undefined,
  };
  return { userMessage, acceptedAttachments: filtered.accepted, supportsImages, supportsFileAttachments, warning };
}

export async function prepareChatTurnPayload(
  input: PrepareTurnInput & {
    userMessage: ChatMessage;
    acceptedAttachments: FileAttachment[];
    supportsImages: boolean;
    supportsFileAttachments: boolean;
  },
): Promise<Omit<PreparedTurnPayload, 'userMessage'>> {
  const warnings: string[] = [];
  let viewportScreenshot: string | null = null;
  if (input.pendingViewportScreenshot && input.supportsImages) {
    const normalized = await compressDataUrlImage(input.pendingViewportScreenshot);
    if (normalized.length <= MAX_INLINE_IMAGE_DATA_URL_CHARS) viewportScreenshot = normalized;
    else warnings.push('Auto-captured screenshot was too large and was skipped.');
  }

  const allMessages = [...input.currentMessages, input.userMessage];
  const modelContext = getModelContext();
  const fileAttachments = input.supportsFileAttachments
    ? collectActiveFileAttachments(allMessages, input.acceptedAttachments)
    : [];
  const personalOverlay = await input.getPersonalOverlay();

  const systemPrompt = await withA2uiPrompt(buildSystemPrompt(modelContext, fileAttachments, input.liveScriptContext, {
    userPrompt: input.userText.trim(),
    diagnostics: input.effectiveDiagnostics,
    includeAuthoringContract: input.includeAuthoringContract,
    personalOverlay,
  }));

  const contextWindow = getModelById(input.activeModel)?.contextWindow ?? 128_000;
  const inputBudget = Math.max(MIN_INPUT_BUDGET, Math.floor(contextWindow * INPUT_BUDGET_RATIO) - OUTPUT_TOKEN_RESERVE);
  let compactedMessages = [...allMessages];
  let droppedMessages: ChatMessage[] = [];
  let streamBuild = buildStreamMessagesForModel(compactedMessages, viewportScreenshot, input.supportsImages);
  let streamMessages = streamBuild.messages;
  let estimatedInputTokens = estimateTextTokens(systemPrompt) + estimateMessagesTokens(streamMessages);

  while (estimatedInputTokens > inputBudget && compactedMessages.length > 2) {
    const dropCount = Math.min(4, Math.max(1, compactedMessages.length - 2));
    droppedMessages = [...droppedMessages, ...compactedMessages.slice(0, dropCount)];
    compactedMessages = compactedMessages.slice(dropCount);
    if (compactedMessages.length > MAX_RECENT_MESSAGES) {
      const over = compactedMessages.length - MAX_RECENT_MESSAGES;
      droppedMessages = [...droppedMessages, ...compactedMessages.slice(0, over)];
      compactedMessages = compactedMessages.slice(over);
    }
    streamBuild = buildStreamMessagesForModel(compactedMessages, viewportScreenshot, input.supportsImages);
    streamMessages = streamBuild.messages;
    estimatedInputTokens = estimateTextTokens(systemPrompt) + estimateMessagesTokens(streamMessages);
  }

  if (streamBuild.droppedInlineImages > 0 || streamBuild.droppedViewportScreenshot) {
    warnings.push('Selected model does not support image input. Screenshot/image payload was omitted.');
  }

  if (droppedMessages.length > 0) {
    const summary = summarizeDroppedMessages(droppedMessages);
    if (summary) {
      streamMessages = [
        { role: 'system' as const, content: `Conversation summary of earlier turns (for continuity only):\n${summary}` },
        ...streamMessages,
      ];
      estimatedInputTokens = estimateTextTokens(systemPrompt) + estimateMessagesTokens(streamMessages);
    }
  }

  if (estimatedInputTokens > inputBudget && import.meta.env.DEV) {
    console.info('[llm-budget]', {
      model: input.activeModel,
      contextWindow,
      inputBudget,
      estimatedInputTokens,
      droppedMessages: droppedMessages.length,
    });
  }

  return { streamMessages, systemPrompt, warnings };
}

export function formatRepairPromptFromState(
  request: ChatRepairRequest,
  state: {
    scriptEditorContent: string;
    scriptLastDiagnostics: ScriptDiagnostic[];
    scriptEditorRevision: number;
    scriptEditorSelection: ScriptEditorSelection;
  },
): string {
  return buildErrorFeedbackContent(state.scriptEditorContent, request.error, {
    diagnostics: request.diagnostics ?? state.scriptLastDiagnostics,
    currentRevision: state.scriptEditorRevision,
    currentSelection: request.includeSelection ? state.scriptEditorSelection : undefined,
    staleCodeBlock: request.staleCodeBlock,
    reason: request.reason,
    requestedRepairScope: request.requestedRepairScope,
  });
}
