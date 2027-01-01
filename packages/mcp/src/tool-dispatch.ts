/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { AuthScope } from './auth/scope.js';
import type { Logger, ModelRegistry, ServerConfig, ToolContext } from './context.js';
import { ToolErrorCode, ToolExecutionError, describeThrown, toolError } from './errors.js';
import type { CallToolParams, CallToolResult } from './protocol/index.js';
import type { ToolCallChannel } from './sdk/protocol-session.js';
import { missingToolScope } from './tool-catalog.js';
import type { ToolRegistry } from './tools/types.js';
import { withScanHint } from './tools/util.js';
import { validateInput } from './validate.js';
import type { ViewerManager } from './viewer-manager.js';

export interface ToolDispatchDeps {
  tools: ToolRegistry;
  registry: ModelRegistry;
  config: ServerConfig;
  viewer: ViewerManager;
  sessionId?: string;
  getScope: () => AuthScope;
  getLogger: () => Logger;
  syncListedModels: () => void;
}

function isAbortError(err: unknown): boolean {
  try {
    if (err instanceof Error && err.name === 'AbortError') return true;
    return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
  } catch {
    // swallow-ok: a throwing name getter on an arbitrary rejection must not escape dispatch
    return false;
  }
}

export async function executeToolCall(
  deps: ToolDispatchDeps,
  params: CallToolParams,
  channel: ToolCallChannel,
): Promise<CallToolResult> {
  const tool = deps.tools.get(params.name);
  if (!tool) {
    return toolError({
      code: ToolErrorCode.UNSUPPORTED_OPERATION,
      message: `Unknown tool: ${params.name}`,
      hint: 'Use `tools/list` to discover available tools.',
    });
  }
  if (deps.config.readOnly && tool.scope === 'mutate') {
    return toolError({
      code: ToolErrorCode.READ_ONLY,
      message: `Server started in read-only mode; '${params.name}' rejected.`,
    });
  }
  const scope = deps.getScope();
  const missing = missingToolScope(tool, scope);
  if (missing) {
    return toolError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: `Tool '${params.name}' requires scope '${missing}'`,
      details: { required: missing, granted: scope.scopes },
    });
  }

  const validation = validateInput(tool.inputSchema, params.arguments ?? {}, { fromTab: tool.schemaFromTab === true });
  if (!validation.valid) {
    return toolError({
      code: ToolErrorCode.INVALID_INPUT,
      message: `Input validation failed for ${params.name}`,
      details: { errors: validation.errors },
      hint: 'Inspect `details.errors` for the offending field paths.',
    });
  }

  const log = deps.getLogger();
  const ctx: ToolContext = {
    registry: deps.registry,
    scope,
    currentScope: deps.getScope,
    progress: channel.progress,
    log,
    signal: channel.signal,
    config: deps.config,
    // Read at call time — `setScope` may refresh the principal mid-session.
    session: { id: deps.sessionId, principal: scope.user },
    viewer: deps.viewer,
  };

  if (channel.signal.aborted) {
    const message = (channel.signal.reason !== undefined ? describeThrown(channel.signal.reason) : '')
      || `Tool '${params.name}' was cancelled.`;
    log.log('info', `tools/call ${params.name} cancelled`, { message });
    return toolError({
      code: ToolErrorCode.CANCELLED,
      message,
    });
  }

  const startedAt = Date.now();
  try {
    const result = await tool.handler(validation.value as Record<string, unknown>, ctx);
    log.log('info', `tools/call ${params.name}`, {
      latencyMs: Date.now() - startedAt,
      isError: result.isError === true,
    });
    return result;
  } catch (err) {
    if (err instanceof ToolExecutionError) {
      log.log('error', `tools/call ${params.name} threw`, { error: err.message });
      return withScanHint(err, ctx, (validation.value as { model_id?: string }).model_id).toToolResult();
    }
    if (channel.signal.aborted && (Object.is(err, channel.signal.reason) || isAbortError(err))) {
      const message = describeThrown(err) || `Tool '${params.name}' was cancelled.`;
      log.log('info', `tools/call ${params.name} cancelled`, { error: message });
      return toolError({
        code: ToolErrorCode.CANCELLED,
        message,
      });
    }
    const message = err instanceof Error ? err.message : String(err);
    log.log('error', `tools/call ${params.name} threw`, { error: message });
    return toolError({
      code: ToolErrorCode.INTERNAL_ERROR,
      message,
    });
  } finally {
    if (!deps.registry.onChange) deps.syncListedModels();
  }
}
