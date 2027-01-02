/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * playground-dispatcher.ts — client-side execution surface for the MCP
 * tool catalogue.
 *
 * Keeps model loading (`parsePlaygroundModel`), headless meshing for clash
 * (`meshForClash`), and top-level dispatch/error shaping here while delegating
 * domain tool families to sibling `playground-dispatch-*.ts` modules.
 */

import { assertParsedEntities, IfcInputError, IfcParser } from '@ifc-lite/parser';
import { createBimContext } from '@ifc-lite/sdk';
import { HeadlessLikeBackend, ToolErrorCode, ToolExecutionError } from '@ifc-lite/mcp/browser';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { CATALOG } from './data';
import { createAnthropicToolDefinitions, type AnthropicToolDef } from './playground-tool-definitions';
import { playgroundCostTools } from './playground-cost';
import { readTools } from '@/lib/agent-tools/read-tools';
import { measureTools } from '@/lib/agent-tools/measure-tools';
import { bsddTools } from '@/lib/agent-tools/bsdd-tools';
import type { AgentTool } from '@/lib/agent-tools/types';
import { runOnPlaygroundModel } from './playground-tool-host';
import { playgroundGeometrySource } from './playground-geometry-source';
import { assertDispatchActive, cancelledDispatch } from '@/lib/agent-tools/cancellation';
import { isAbortError } from '@/lib/runs/abort';
import type {
  DispatchContext,
  LoadedPlaygroundModel,
  ToolDispatchResult,
  ToolImpl,
} from './playground-dispatch-types';
import { createClashTools, topClashRows, type ClashMeshes } from './playground-dispatch-clash';
import { bcfTools } from './playground-dispatch-bcf';
import { createEditAndExportTools } from './playground-dispatch-edit-export';
import { viewerTools } from './playground-dispatch-viewer';

export type { AnthropicInputSchema, AnthropicToolDef } from './playground-tool-definitions';
export type { DispatchContext, LoadedPlaygroundModel, ToolDispatchResult } from './playground-dispatch-types';
export { topClashRows };

/** Parse an IFC ArrayBuffer in the browser using `IfcParser.parseColumnar`. */
export async function parsePlaygroundModel(
  buffer: ArrayBuffer,
  filename: string,
): Promise<LoadedPlaygroundModel> {
  const bytes = new Uint8Array(buffer.slice(0));
  const parser = new IfcParser();
  const store = await parser.parseColumnar(buffer);
  store.fileSize = buffer.byteLength;
  const id = filename.replace(/\.ifc$/i, '').replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase() || 'model';
  const backend = new HeadlessLikeBackend(store, filename, id);
  const bim = createBimContext({ backend });
  return { id, name: filename, fileSize: buffer.byteLength, bytes, store, bim, backend };
}

const CLASH_MESH_CACHE_MAX = 3;
const clashMeshCache = new Map<LoadedPlaygroundModel, ClashMeshes>();

function getCachedMeshes(model: LoadedPlaygroundModel): ClashMeshes | undefined {
  const hit = clashMeshCache.get(model);
  if (hit) {
    clashMeshCache.delete(model);
    clashMeshCache.set(model, hit);
  }
  return hit;
}

function setCachedMeshes(model: LoadedPlaygroundModel, meshed: ClashMeshes): void {
  clashMeshCache.set(model, meshed);
  while (clashMeshCache.size > CLASH_MESH_CACHE_MAX) {
    const oldest = clashMeshCache.keys().next().value;
    if (oldest === undefined) break;
    clashMeshCache.delete(oldest);
  }
}

async function meshForClash(m: LoadedPlaygroundModel, signal?: AbortSignal): Promise<ClashMeshes> {
  const pending = m.backend.getMutationView()?.hasPendingChanges() ?? false;
  const cached = pending ? undefined : getCachedMeshes(m);
  if (cached) return cached;

  const processor = new GeometryProcessor({ preferNative: false });
  try {
    await processor.init();
    assertDispatchActive(signal);
    const source = await playgroundGeometrySource(m);
    assertDispatchActive(signal);
    assertParsedEntities(source.store, 'check');
    const result = await processor.process(source.bytes);
    assertDispatchActive(signal);
    const meshes = result.meshes ?? [];
    if (meshes.length === 0) {
      throw new ToolExecutionError({
        code: ToolErrorCode.UNSUPPORTED_OPERATION,
        message: 'No mesh geometry could be produced for this model; clash detection needs tessellated solids.',
        hint: 'Confirm the model carries explicit geometry (not schema/quantity-only data).',
      });
    }
    const meshed = { meshes, coordinateInfo: result.coordinateInfo, store: source.store };
    if (!source.materialized) setCachedMeshes(m, meshed);
    return meshed;
  } finally {
    processor.dispose();
  }
}

function fromCore(tools: Record<string, AgentTool>): Record<string, ToolImpl> {
  return Object.fromEntries(Object.entries(tools).map(([name, tool]) => [
    name,
    (model: LoadedPlaygroundModel, args: Record<string, unknown>, ctx: DispatchContext) =>
      runOnPlaygroundModel(tool, model, args, ctx),
  ]));
}

const { clashTools, invalidateClashCache } = createClashTools(meshForClash);
const IMPLS: Record<string, ToolImpl> = {
  ...fromCore(readTools),
  ...fromCore(measureTools),
  ...fromCore(bsddTools),
  ...playgroundCostTools,
  ...clashTools,
  ...bcfTools,
  ...viewerTools,
  ...createEditAndExportTools((toolName) => IMPLS[toolName]),
};

/** All tool names the playground knows how to execute (for the chat tools[] list). */
export function supportedToolNames(): string[] {
  return Object.keys(IMPLS);
}

/** Build the `tools` array Anthropic expects, derived from CATALOG + supportedToolNames(). */
export function anthropicToolDefinitions(): AnthropicToolDef[] {
  return createAnthropicToolDefinitions(supportedToolNames());
}

const MODEL_MUTATION_TOOLS = new Set([
  'entity_set_property',
  'entity_delete_property',
  'entity_set_attribute',
  'entity_create',
  'entity_delete',
  'mutation_undo',
  'mutation_batch',
]);

export async function dispatch(
  model: LoadedPlaygroundModel,
  toolName: string,
  args: Record<string, unknown>,
  ctx: DispatchContext = {},
): Promise<ToolDispatchResult> {
  const tool = CATALOG.tools.find((t) => t.name === toolName);
  if (!tool) {
    return {
      text: `Unknown tool: ${toolName}`,
      structured: null,
      isError: true,
      errorCode: ToolErrorCode.INVALID_INPUT,
    };
  }
  const impl = IMPLS[toolName];
  if (!impl) {
    return {
      text: `${toolName} isn’t implemented in the web playground yet. (See the catalogue for the full surface — the stdio MCP supports it.)`,
      structured: { code: ToolErrorCode.UNSUPPORTED_OPERATION },
      isError: true,
      errorCode: ToolErrorCode.UNSUPPORTED_OPERATION,
    };
  }
  try {
    assertDispatchActive(ctx.signal);
    const out = await impl(model, args, ctx);
    if (MODEL_MUTATION_TOOLS.has(toolName)) {
      clashMeshCache.delete(model);
      invalidateClashCache(model);
      ctx.onModelChanged?.();
    }
    return {
      text: out.text,
      textKey: out.textKey,
      structured: out.structured,
      isError: false,
      download: out.download,
    };
  } catch (caught) {
    const err = isAbortError(caught) ? cancelledDispatch() : caught;
    if (err instanceof IfcInputError) {
      return { text: err.message, structured: null, isError: true, errorCode: ToolErrorCode.PARSE_FAILED };
    }
    if (err instanceof ToolExecutionError) {
      const webglUnavailable = err.details?.webglUnavailable === true;
      return {
        text: err.message,
        textKey: webglUnavailable ? 'mcp.playgroundDispatcher.webglUnavailable' : undefined,
        structured: err.details ?? null,
        isError: true,
        errorCode: err.code,
        hint: err.hint,
        hintKey: webglUnavailable ? 'mcp.playgroundDispatcher.webglUnavailableHint' : undefined,
      };
    }
    return {
      text: err instanceof Error ? err.message : String(err),
      structured: null,
      isError: true,
      errorCode: ToolErrorCode.INTERNAL_ERROR,
    };
  }
}
