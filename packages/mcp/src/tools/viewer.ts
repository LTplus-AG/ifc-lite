/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer tools — open the WebGL viewer, drive it from the agent, and
 * surface live user selection back into MCP.
 *
 * Design:
 *   • `viewer_open` boots an HTTP server that serves /index.html (the
 *     WebGL viewer) and /events (an SSE stream of selection picks).
 *     It also swaps in streaming adapters on the headless backend so
 *     SDK calls (`bim.viewer.colorize`, `bim.visibility.isolate`, …)
 *     fire commands at the running viewer.
 *   • Every other tool here is a thin wrapper around the SDK so an
 *     agent can call `viewer_colorize` instead of orchestrating
 *     query → resolve refs → adapter call by hand.
 *   • `viewer_get_selection` reports what the user has clicked. The
 *     resource `ifc-lite://viewer/selection` mirrors the same data and
 *     supports `resources/subscribe` so a subscribing agent gets a
 *     `notifications/resources/updated` push every time the user picks.
 */

import type { EntityRef } from '@ifc-lite/sdk';
import type { Tool } from './types.js';
import { findByGlobalId, okResult, resolveGlobalIds, resolveModel, viewerShowsHiddenModel } from './util.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { expandAssemblyRefs } from './viewer-assembly-expansion.js';
import { READ_ONLY, VIEWER_DISPLAY } from './annotations.js';
import { parseColor, viewerClearSection, viewerColorByProperty, viewerColorByStorey, viewerSetSection } from './viewer-appearance.js';
import { hiddenViewerAnswer, requireViewer, viewerDescribeSelection, viewerGetSelection, viewerWaitForSelection } from './viewer-selection.js';

function omittedTextureWarning(host: object): string | undefined {
  const summary = Reflect.get(host, Symbol.for('ifc-lite.viewer.omittedSurfaceTextures'));
  if (!summary || typeof summary !== 'object') return undefined;
  const warning = (summary as { warning?: unknown }).warning;
  return typeof warning === 'string' ? warning : undefined;
}

function refsForGlobalIds(m: ReturnType<typeof resolveModel>, gids: string[]): EntityRef[] {
  if (gids.length === 1) {
    const expressId = findByGlobalId(m, gids[0]); // early return on a single selector
    return expressId === null ? [] : [{ modelId: m.id, expressId }];
  }
  const carriers = resolveGlobalIds(m, gids);
  const refs: EntityRef[] = [];
  for (const gid of new Set(gids)) {
    const expressId = carriers.get(gid)?.[0];
    if (expressId !== undefined) refs.push({ modelId: m.id, expressId });
  }
  return refs;
}

/**
 * The ids a viewer tool acts on, given its selector input -- assemblies
 * already expanded (#3338). Expansion lives HERE, not at each tool, so a tool
 * cannot get it wrong by forgetting: all five selector-taking viewer tools
 * used to pair this call with `expandAssemblyRefs` themselves, which is the
 * "one call site every channel must remember" shape #3338 describes. See
 * `viewer-assembly-expansion.ts` for what goes wrong without it.
 */
function resolveTargetRefs(m: ReturnType<typeof resolveModel>, input: Record<string, unknown>): EntityRef[] {
  const refs: EntityRef[] = [];
  if (Array.isArray(input.global_ids)) refs.push(...refsForGlobalIds(m, input.global_ids as string[]));
  if (Array.isArray(input.express_ids)) refs.push(...(input.express_ids as number[]).map((expressId) => ({ modelId: m.id, expressId })));
  if (typeof input.global_id === 'string') refs.push(...refsForGlobalIds(m, [input.global_id]));
  if (typeof input.express_id === 'number') refs.push({ modelId: m.id, expressId: input.express_id });
  if (typeof input.type === 'string') {
    for (const e of m.bim.query().byType(input.type).toArray()) refs.push(e.ref);
  }
  return expandAssemblyRefs(m, refs);
}

// ── open / close / status ─────────────────────────────────────────────────

const viewerOpen: Tool = {
  name: 'viewer_open', title: 'Open viewer', annotations: VIEWER_DISPLAY,
  description: 'Boot the in-process WebGL viewer for a model. Returns the URL to open in a browser. Idempotent for the same model.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string', description: 'Model to load. Defaults to the active model.' },
      port: { type: 'integer', description: 'Preferred HTTP port (0 / omit = auto).', default: 0, minimum: 0, maximum: 65535 },
    },
    additionalProperties: false,
  },
  async handler(input, ctx) {
    const viewer = requireViewer(ctx);
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const port = (input.port as number | undefined) ?? 0;
    if (viewerShowsHiddenModel(ctx)) {
      throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'The viewer has a different model open.' });
    }
    const state = await viewer.open(m, port);
    // Swap streaming adapters into the headless backend so subsequent
    // bim.viewer.* and bim.visibility.* calls hit this viewer instance.
    const adapters = viewer.adapters();
    if (adapters) m.backend.attachStreamingAdapters(adapters.viewer, adapters.visibility);
    const omittedWarning = omittedTextureWarning(viewer);
    ctx.log.log('info', 'viewer_open', {
      url: state.url,
      model: m.id,
      ...(omittedWarning ? { omittedSurfaceTextures: omittedWarning } : {}),
    });
    const baseText = `Viewer ready at ${state.url}. Open it in a browser to see '${m.name}'. Pick interactions sync back via 'ifc-lite://viewer/selection'.`;
    return okResult(
      omittedWarning ? `${baseText} Warning: ${omittedWarning}` : baseText,
      {
        ...state,
        ...(omittedWarning ? { warnings: [omittedWarning] } : {}),
        instructions: `Open ${state.url} in a browser to interact with the model.`,
      },
    );
  },
};

const viewerClose: Tool = {
  name: 'viewer_close', title: 'Close viewer', annotations: VIEWER_DISPLAY,
  description: 'Stop the in-process viewer and clear its selection state.',
  scope: 'read',
  inputSchema: { type: 'object', additionalProperties: false },
  handler(_input, ctx) {
    const viewer = requireViewer(ctx);
    if (!viewer.isOpen()) return okResult('Viewer was already closed.', { wasOpen: false });
    const hidden = hiddenViewerAnswer(ctx);
    if (hidden) return hidden;
    // Restore no-op adapters before tearing down the manager.
    for (const m of ctx.registry.list()) m.backend.detachStreamingAdapters();
    viewer.close();
    return okResult('Viewer closed.', { wasOpen: true });
  },
};

const viewerStatus: Tool = {
  name: 'viewer_status', title: 'Viewer status', annotations: READ_ONLY,
  description: 'Report whether the viewer is open, on what port, and the current selection.',
  scope: 'read',
  inputSchema: { type: 'object', additionalProperties: false },
  handler(_input, ctx) {
    const viewer = requireViewer(ctx);
    const state = viewer.state();
    if (!state) return okResult('Viewer is closed.', { open: false });
    const hidden = hiddenViewerAnswer(ctx);
    if (hidden) return hidden;
    const omittedWarning = omittedTextureWarning(viewer);
    const statusText = `Viewer open at ${state.url} (${state.clientCount} client${state.clientCount === 1 ? '' : 's'} connected).`;
    return okResult(
      omittedWarning ? `${statusText} Warning: ${omittedWarning}` : statusText,
      { open: true, ...state, ...(omittedWarning ? { warnings: [omittedWarning] } : {}) },
    );
  },
};

// ── visibility / paint ────────────────────────────────────────────────────

/**
 * The selector properties every entity-targeting viewer tool accepts, matching
 * exactly what `resolveTargetRefs` reads. Shared rather than repeated: the
 * singular `global_id`/`express_id` were handled by `resolveTargetRefs` but
 * missing from three of the five schemas, and with `additionalProperties:
 * false` that made an advertised selector unreachable.
 */
const TARGET_SELECTOR_PROPS = {
  model_id: { type: 'string' },
  type: { type: 'string' },
  global_ids: { type: 'array', items: { type: 'string' } },
  express_ids: { type: 'array', items: { type: 'integer' } },
  global_id: { type: 'string' },
  express_id: { type: 'integer' },
} as const;

const viewerColorize: Tool = {
  name: 'viewer_colorize', title: 'Colorize entities', annotations: VIEWER_DISPLAY,
  description: 'Paint a set of entities with a color. Pass `type`, `global_ids`, or `express_ids` to pick the set; pass `color` as [r,g,b]/[r,g,b,a] (0–1), a #hex, or a named color.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      ...TARGET_SELECTOR_PROPS,
      color: { description: '[r,g,b], [r,g,b,a], hex, or named color.' },
      reset_others: { type: 'boolean', default: false, description: 'When true, reset all other element colors first.' },
    },
    required: ['color'],
    additionalProperties: false,
  },
  handler(input, ctx) {
    const viewer = requireViewer(ctx);
    if (!viewer.isOpen()) throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'Viewer is not open. Call viewer_open first.' });
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const refs = resolveTargetRefs(m, input);
    if (refs.length === 0) throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'No entities matched the selector.' });
    const color = parseColor(input.color);
    if (input.reset_others) m.bim.viewer.resetColors();
    m.bim.viewer.colorizeRgba(refs, color);
    return okResult(`Painted ${refs.length} entit${refs.length === 1 ? 'y' : 'ies'}.`, { count: refs.length, color });
  },
};

const viewerIsolate: Tool = {
  name: 'viewer_isolate', title: 'Isolate entities', annotations: VIEWER_DISPLAY,
  description: 'Hide everything except the listed entities. Great for "show me only the load-bearing walls".',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      ...TARGET_SELECTOR_PROPS,
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const viewer = requireViewer(ctx);
    if (!viewer.isOpen()) throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'Viewer is not open.' });
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const refs = resolveTargetRefs(m, input);
    if (refs.length === 0) throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'No entities matched.' });
    m.bim.viewer.isolate(refs);
    return okResult(`Isolated ${refs.length} entit${refs.length === 1 ? 'y' : 'ies'}.`, { count: refs.length });
  },
};

const viewerHide: Tool = {
  name: 'viewer_hide', title: 'Hide entities', annotations: VIEWER_DISPLAY,
  description: 'Hide a set of entities in the viewer.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      ...TARGET_SELECTOR_PROPS,
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const viewer = requireViewer(ctx);
    if (!viewer.isOpen()) throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'Viewer is not open.' });
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const refs = resolveTargetRefs(m, input);
    m.bim.viewer.hide(refs);
    return okResult(`Hid ${refs.length} entit${refs.length === 1 ? 'y' : 'ies'}.`, { count: refs.length });
  },
};

const viewerShow: Tool = {
  name: 'viewer_show', title: 'Show entities', annotations: VIEWER_DISPLAY,
  description: 'Make a set of entities visible (un-hide).',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      ...TARGET_SELECTOR_PROPS,
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const viewer = requireViewer(ctx);
    if (!viewer.isOpen()) throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'Viewer is not open.' });
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const refs = resolveTargetRefs(m, input);
    m.bim.viewer.show(refs);
    return okResult(`Showed ${refs.length} entit${refs.length === 1 ? 'y' : 'ies'}.`, { count: refs.length });
  },
};

const viewerReset: Tool = {
  name: 'viewer_reset', title: 'Reset viewer', annotations: VIEWER_DISPLAY,
  description: 'Reset visibility (show all) and clear all per-element color overrides.',
  scope: 'read',
  inputSchema: { type: 'object', properties: { model_id: { type: 'string' } }, additionalProperties: false },
  handler(input, ctx) {
    const viewer = requireViewer(ctx);
    if (!viewer.isOpen()) throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'Viewer is not open.' });
    const m = resolveModel(ctx, input.model_id as string | undefined);
    m.bim.viewer.resetVisibility();
    m.bim.viewer.resetColors();
    return okResult('Reset visibility + colors.', {});
  },
};

const viewerFlyTo: Tool = {
  name: 'viewer_fly_to', title: 'Fly to entities', annotations: VIEWER_DISPLAY,
  description: 'Animate the camera to frame the listed entities.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      ...TARGET_SELECTOR_PROPS,
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const viewer = requireViewer(ctx);
    if (!viewer.isOpen()) throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'Viewer is not open.' });
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const refs = resolveTargetRefs(m, input);
    if (refs.length === 0) throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'No entities matched.' });
    m.bim.viewer.flyTo(refs);
    return okResult(`Flying to ${refs.length} entit${refs.length === 1 ? 'y' : 'ies'}.`, { count: refs.length });
  },
};

// ── elicitation-style ask ─────────────────────────────────────────────────

const viewerAsk: Tool = {
  name: 'viewer_ask', title: 'Ask to open viewer', annotations: READ_ONLY,
  description: 'Inform the user that the agent would like to open the viewer for visual context. Returns guidance for the agent. The agent is expected to relay this to the user, then call `viewer_open` once they confirm.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      reason: { type: 'string', description: 'Short explanation, e.g. "to highlight non-compliant doors".' },
      model_id: { type: 'string' },
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const reason = (input.reason as string | undefined) ?? 'visualize the result';
    return okResult(
      [
        `Ask the user: "I'd like to open the 3D viewer for ${m.name} ${reason}. May I?"`,
        `If they agree, call \`viewer_open\` with model_id="${m.id}". After it returns, share the URL with the user (\`http://127.0.0.1:<port>/\`) and tell them clicks in the viewer will sync back automatically.`,
      ].join(' '),
      { modelId: m.id, suggestedTool: 'viewer_open', suggestedArgs: { model_id: m.id } },
    );
  },
};

export const viewerTools: Tool[] = [
  viewerOpen,
  viewerClose,
  viewerStatus,
  viewerColorize,
  viewerIsolate,
  viewerHide,
  viewerShow,
  viewerReset,
  viewerFlyTo,
  viewerSetSection,
  viewerClearSection,
  viewerColorByStorey,
  viewerColorByProperty,
  viewerGetSelection,
  viewerDescribeSelection,
  viewerWaitForSelection,
  viewerAsk,
];
