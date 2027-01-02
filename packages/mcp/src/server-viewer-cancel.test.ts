/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import {
  createMCPServer,
  InMemoryModelRegistry,
  NOOP_PROGRESS,
  PromptRegistry,
  ResourceRegistry,
  ToolErrorCode,
  ToolRegistry,
  ViewerManager,
  type Tool,
} from './index.js';

function makeServer(tools: ToolRegistry, opts: { registry?: InMemoryModelRegistry; viewer?: ViewerManager } = {}) {
  return createMCPServer({
    version: '0.0.0-test',
    registry: opts.registry ?? new InMemoryModelRegistry(),
    viewer: opts.viewer,
    tools,
    resources: new ResourceRegistry(),
    prompts: new PromptRegistry(),
  });
}

describe('createMCPServer viewer forwarding and callTool cancellation', () => {
  it('forwards opts.viewer to the created MCPServer and tool contexts', async () => {
    const registry = new InMemoryModelRegistry();
    const viewer = new ViewerManager((id) => (id ? registry.get(id) : null));
    let seenViewer: ViewerManager | undefined;
    const tools = new ToolRegistry();
    tools.register({
      name: 'inspect_viewer',
      description: 'Reads ctx.viewer.',
      scope: 'read',
      inputSchema: { type: 'object' },
      handler(_input, ctx) {
        seenViewer = ctx.viewer;
        return { content: [{ type: 'text', text: 'ok' }] };
      },
    } satisfies Tool);

    const server = makeServer(tools, { registry, viewer });
    expect(server.viewer).toBe(viewer);

    const result = await server.callTool(
      { name: 'inspect_viewer', arguments: {} },
      { signal: new AbortController().signal, progress: NOOP_PROGRESS },
    );
    expect(result.isError).not.toBe(true);
    expect(seenViewer).toBe(viewer);
  });

  it('returns CANCELLED when a tool aborts mid-call with AbortError on caller cancellation', async () => {
    const tools = new ToolRegistry();
    tools.register({
      name: 'abortable',
      description: 'Aborts when signal fires.',
      scope: 'read',
      inputSchema: { type: 'object' },
      handler(_input, ctx) {
        return new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => {
            reject(new DOMException('Validation aborted', 'AbortError'));
          }, { once: true });
        });
      },
    } satisfies Tool);

    const server = makeServer(tools);
    const controller = new AbortController();
    const pending = server.callTool(
      { name: 'abortable', arguments: {} },
      { signal: controller.signal, progress: NOOP_PROGRESS },
    );
    controller.abort();

    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      code: ToolErrorCode.CANCELLED,
      message: 'Validation aborted',
    });
  });

  it('returns CANCELLED without invoking the tool handler when already aborted', async () => {
    const handler = vi.fn(() => ({ content: [{ type: 'text' as const, text: 'ran' }] }));
    const tools = new ToolRegistry();
    tools.register({
      name: 'should_not_run',
      description: 'Should not execute after abort.',
      scope: 'read',
      inputSchema: { type: 'object' },
      handler,
    } satisfies Tool);

    const server = makeServer(tools);
    const controller = new AbortController();
    controller.abort();

    const result = await server.callTool(
      { name: 'should_not_run', arguments: {} },
      { signal: controller.signal, progress: NOOP_PROGRESS },
    );
    expect(handler).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      code: ToolErrorCode.CANCELLED,
    });
  });

  it('maps signal.throwIfAborted() with a custom abort reason to CANCELLED', async () => {
    const tools = new ToolRegistry();
    tools.register({
      name: 'throw_reason',
      description: 'Throws signal.reason on abort.',
      scope: 'read',
      inputSchema: { type: 'object' },
      handler(_input, ctx) {
        return new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => {
            try {
              ctx.signal.throwIfAborted();
            } catch (err) {
              reject(err);
            }
          }, { once: true });
        });
      },
    } satisfies Tool);

    const server = makeServer(tools);
    const controller = new AbortController();
    const cancelledCall = server.callTool(
      { name: 'throw_reason', arguments: {} },
      { signal: controller.signal, progress: NOOP_PROGRESS },
    );
    controller.abort(new Error('stopped by caller'));

    const cancelled = await cancelledCall;
    expect(cancelled.isError).toBe(true);
    expect(cancelled.structuredContent).toMatchObject({
      code: ToolErrorCode.CANCELLED,
      message: 'stopped by caller',
    });

    const nanController = new AbortController();
    const nanCall = server.callTool(
      { name: 'throw_reason', arguments: {} },
      { signal: nanController.signal, progress: NOOP_PROGRESS },
    );
    nanController.abort(Number.NaN);

    const nanCancelled = await nanCall;
    expect(nanCancelled.isError).toBe(true);
    expect(nanCancelled.structuredContent).toMatchObject({
      code: ToolErrorCode.CANCELLED,
    });

    let nameRead = false;
    const hostileReason = Object.defineProperties({}, {
      name: {
        get() {
          nameRead = true;
          throw new Error('name getter failed');
        },
      },
      message: {
        get() {
          throw new Error('message getter failed');
        },
      },
    });
    const hostileController = new AbortController();
    const hostileCall = server.callTool(
      { name: 'throw_reason', arguments: {} },
      { signal: hostileController.signal, progress: NOOP_PROGRESS },
    );
    hostileController.abort(hostileReason);

    const hostileCancelled = await hostileCall;
    expect(nameRead).toBe(false);
    expect(hostileCancelled.isError).toBe(true);
    expect(hostileCancelled.structuredContent).toMatchObject({
      code: ToolErrorCode.CANCELLED,
      message: 'a thrown object',
    });

    const preAbortedHostile = new AbortController();
    preAbortedHostile.abort(hostileReason);
    const preCancelled = await server.callTool(
      { name: 'throw_reason', arguments: {} },
      { signal: preAbortedHostile.signal, progress: NOOP_PROGRESS },
    );
    expect(preCancelled.isError).toBe(true);
    expect(preCancelled.structuredContent).toMatchObject({
      code: ToolErrorCode.CANCELLED,
      message: 'a thrown object',
    });
  });

  it('keeps INTERNAL_ERROR when a tool throws an internal AbortError while the caller signal is still live', async () => {
    const tools = new ToolRegistry();
    tools.register({
      name: 'internal_abort',
      description: 'Throws an inner AbortError unrelated to caller cancellation.',
      scope: 'read',
      inputSchema: { type: 'object' },
      handler() {
        throw new DOMException('inner fetch timed out', 'AbortError');
      },
    } satisfies Tool);

    const server = makeServer(tools);
    const result = await server.callTool(
      { name: 'internal_abort', arguments: {} },
      { signal: new AbortController().signal, progress: NOOP_PROGRESS },
    );
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      code: ToolErrorCode.INTERNAL_ERROR,
      message: 'inner fetch timed out',
    });
  });

  it('preserves full messages and String() coercion for ordinary tool errors', async () => {
    const longMessage = `${'x'.repeat(500)}Z`;
    const tools = new ToolRegistry();
    tools.register({
      name: 'long_error',
      description: 'Throws a 501-character error.',
      scope: 'read',
      inputSchema: { type: 'object' },
      handler() {
        throw new Error(longMessage);
      },
    } satisfies Tool);
    tools.register({
      name: 'throw_number',
      description: 'Rejects with a non-Error primitive.',
      scope: 'read',
      inputSchema: { type: 'object' },
      handler() {
        return Promise.reject(42);
      },
    } satisfies Tool);

    const server = makeServer(tools);

    const longResult = await server.callTool(
      { name: 'long_error', arguments: {} },
      { signal: new AbortController().signal, progress: NOOP_PROGRESS },
    );
    expect(longResult.isError).toBe(true);
    expect(longResult.structuredContent).toMatchObject({
      code: ToolErrorCode.INTERNAL_ERROR,
      message: longMessage,
    });

    const numberResult = await server.callTool(
      { name: 'throw_number', arguments: {} },
      { signal: new AbortController().signal, progress: NOOP_PROGRESS },
    );
    expect(numberResult.isError).toBe(true);
    expect(numberResult.structuredContent).toMatchObject({
      code: ToolErrorCode.INTERNAL_ERROR,
      message: '42',
    });
  });
});
