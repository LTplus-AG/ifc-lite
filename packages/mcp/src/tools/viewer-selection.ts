/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Selection inspection and wait tools for the in-process viewer.
 */

import type { Tool } from './types.js';
import type { ToolContext } from '../context.js';
import type { ViewerManager } from '../viewer-manager.js';
import { okResult, viewerShowsHiddenModel, type resolveModel } from './util.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { formatMaterialsBlock } from './material-summary.js';
import { READ_ONLY } from './annotations.js';

export function requireViewer(ctx: ToolContext): ViewerManager {
  if (!ctx.viewer) throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'No viewer manager attached.' });
  return ctx.viewer;
}

/**
 * What a tool that reports on the viewer or changes what it shows answers when
 * the viewer shows a model the token may not read: that a viewer is open. The
 * tool then does nothing. Null when the token may read the model.
 */
export function hiddenViewerAnswer(ctx: ToolContext): ReturnType<typeof okResult> | null {
  if (!viewerShowsHiddenModel(ctx)) return null;
  return okResult('The viewer is open on a model this token may not read.', { open: true, modelId: null, selection: [] });
}

type IncludeKey = 'attributes' | 'properties' | 'quantities' | 'classifications' | 'materials';
const ALL_INCLUDES: readonly IncludeKey[] = ['attributes', 'properties', 'quantities', 'classifications', 'materials'];
const DEFAULT_INCLUDES: readonly IncludeKey[] = ['attributes', 'classifications', 'materials'];

/**
 * IFC EXPRESS-cased projection of an entity's identity for the viewer
 * selection payload. Keeps `expressId` as a non-IFC numeric handle (it's a
 * STEP-id concept, not an IFC EXPRESS attribute), but mirrors every IFC
 * attribute by its PascalCase EXPRESS name (`IfcType`, `GlobalId`, `Name`,
 * `Description`, `ObjectType`) so MCP clients consume the viewer payload
 * with the same casing the rest of the IFC EXPRESS surface uses. SDK-side
 * structures (attributes / properties / quantities / classifications /
 * materials) are left alone — they're cross-package types and would need
 * a wider migration; documented as the boundary here.
 */
interface ProjectedEntity {
  IfcType?: string;
  GlobalId?: string;
  Name?: string;
  Description?: string;
  ObjectType?: string;
}

interface EnrichedPick {
  expressId: number;
  IfcType?: string;
  GlobalId?: string;
  entity: ProjectedEntity | null;
  attributes?: ReturnType<NonNullable<ReturnType<typeof resolveModel>>['bim']['attributes']>;
  properties?: ReturnType<NonNullable<ReturnType<typeof resolveModel>>['bim']['properties']>;
  quantities?: ReturnType<NonNullable<ReturnType<typeof resolveModel>>['bim']['quantities']>;
  classifications?: ReturnType<NonNullable<ReturnType<typeof resolveModel>>['bim']['classifications']>;
  materials?: ReturnType<NonNullable<ReturnType<typeof resolveModel>>['bim']['materials']>;
}

/** Map the SDK's camelCase entity shape to IFC EXPRESS PascalCase. */
function projectEntity(
  data: ReturnType<NonNullable<ReturnType<typeof resolveModel>>['bim']['entity']> | null | undefined,
): ProjectedEntity | null {
  if (!data) return null;
  const out: ProjectedEntity = {};
  if (data.type) out.IfcType = data.type;
  if (data.globalId) out.GlobalId = data.globalId;
  if (data.name) out.Name = data.name;
  if (data.description) out.Description = data.description;
  if (data.objectType) out.ObjectType = data.objectType;
  return out;
}

/**
 * Build the rich payload an agent needs to actually answer "what did the
 * user just click?". The structured payload always carries the full entity
 * (ref, type, name, GlobalId, description, objectType) and any sections the
 * caller asked to include. The text content mirrors that as a human-readable
 * summary so MCP clients that only forward `content[].text` to the model
 * (Claude Desktop is one) still get the substance — that's the bug-fix here:
 * before, text was just "1 selected." and the data "collapsed" out of view.
 */
function buildSelectionPayload(
  ctx: ToolContext,
  include: ReadonlyArray<IncludeKey>,
): { selection: EnrichedPick[]; modelId: string | null; text: string } {
  const viewer = requireViewer(ctx);
  if (viewerShowsHiddenModel(ctx)) return { selection: [], modelId: null, text: 'No selection in viewer.' };
  const state = viewer.state();
  const raw = state?.selection ?? [];
  if (raw.length === 0) {
    return { selection: [], modelId: state?.modelId ?? null, text: 'No selection in viewer.' };
  }

  const modelId = state?.modelId ?? null;
  const m = modelId ? ctx.registry.get(modelId) : null;
  if (!m) {
    // We still know the basics from the SSE pick — return them so the
    // agent can at least name the entity even if the model unloaded.
    const lines = raw.map((s) => `• ${s.ifcType ?? '?'} #${s.expressId}` + (s.globalId ? ` (${s.globalId})` : ''));
    return {
      selection: raw.map((s) => ({ expressId: s.expressId, IfcType: s.ifcType, GlobalId: s.globalId, entity: null })),
      modelId,
      text: `${raw.length} selected (model '${modelId}' not resolvable):\n${lines.join('\n')}`,
    };
  }

  const includeSet = new Set(include);
  const enriched: EnrichedPick[] = raw.map((s) => {
    const ref = { modelId: m.id, expressId: s.expressId };
    const data = m.bim.entity(ref);
    const out: EnrichedPick = {
      expressId: s.expressId,
      IfcType: s.ifcType ?? data?.type,
      GlobalId: s.globalId ?? data?.globalId,
      entity: projectEntity(data),
    };
    if (includeSet.has('attributes')) out.attributes = m.bim.attributes(ref);
    if (includeSet.has('properties')) out.properties = m.bim.properties(ref);
    if (includeSet.has('quantities')) out.quantities = m.bim.quantities(ref);
    if (includeSet.has('classifications')) out.classifications = m.bim.classifications(ref);
    if (includeSet.has('materials')) out.materials = m.bim.materials(ref);
    return out;
  });

  // Build a rich, multi-line text summary so agents whose clients only
  // surface text content still see the substance of the pick.
  const blocks: string[] = [`${enriched.length} entity selected in viewer:`];
  for (const e of enriched) {
    const parts: string[] = [];
    parts.push(`• ${e.entity?.IfcType ?? e.IfcType ?? '?'} #${e.expressId}`);
    const name = e.entity?.Name;
    if (name) parts.push(`'${name}'`);
    if (e.GlobalId) parts.push(`GlobalId=${e.GlobalId}`);
    blocks.push(parts.join(' '));
    if (e.entity?.Description) blocks.push(`  Description: ${e.entity.Description}`);
    if (e.entity?.ObjectType) blocks.push(`  ObjectType: ${e.entity.ObjectType}`);
    if (e.attributes && e.attributes.length > 0) {
      const summary = e.attributes
        .filter((a) => a.value != null && a.value !== '')
        .map((a) => `${a.name}=${JSON.stringify(a.value)}`)
        .join(', ');
      if (summary) blocks.push(`  Attributes: ${summary}`);
    }
    if (e.properties && e.properties.length > 0) {
      const psetSummaries = e.properties.map((p) => `${p.name} (${p.properties.length})`);
      blocks.push(`  Property sets: ${psetSummaries.join(', ')}`);
    }
    if (e.quantities && e.quantities.length > 0) {
      const qtoSummaries = e.quantities.map((q) => `${q.name} (${q.quantities.length})`);
      blocks.push(`  Quantity sets: ${qtoSummaries.join(', ')}`);
    }
    if (e.classifications && e.classifications.length > 0) {
      const c = e.classifications
        .map((cls) => `${cls.system ?? '?'}:${cls.identification ?? cls.name ?? '?'}`)
        .join(', ');
      blocks.push(`  Classifications: ${c}`);
    }
    if (e.materials) {
      const block = formatMaterialsBlock(e.materials);
      if (block) blocks.push(block);
    }
  }
  return { selection: enriched, modelId, text: blocks.join('\n') };
}

export const viewerGetSelection: Tool = {
  name: 'viewer_get_selection', title: 'Get viewer selection', annotations: READ_ONLY,
  description: 'Return what the user has clicked in the viewer. Both the human-readable text content and the structured payload include type, expressId, globalId, name, description, and any of the optional sections in `include` (default: attributes + classifications + materials).',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      include: {
        type: 'array',
        items: { type: 'string', enum: [...ALL_INCLUDES] },
        description: 'Sections to enrich the response with. Defaults to ["attributes","classifications","materials"]. Pass [] to skip enrichment.',
      },
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    requireViewer(ctx);
    const include: ReadonlyArray<IncludeKey> = Array.isArray(input.include)
      ? (input.include as IncludeKey[]).filter((k) => (ALL_INCLUDES as readonly string[]).includes(k))
      : DEFAULT_INCLUDES;
    const { selection, modelId, text } = buildSelectionPayload(ctx, include);
    return okResult(text, { selection, modelId, includes: include });
  },
};

export const viewerDescribeSelection: Tool = {
  name: 'viewer_describe_selection', title: 'Describe viewer selection', annotations: READ_ONLY,
  description: 'Like viewer_get_selection but always pulls the full kitchen sink — attributes, properties, quantities, classifications, materials. Use this when the user asks "tell me everything about what I just clicked".',
  scope: 'read',
  inputSchema: { type: 'object', additionalProperties: false },
  handler(_input, ctx) {
    requireViewer(ctx);
    const { selection, modelId, text } = buildSelectionPayload(ctx, ALL_INCLUDES);
    return okResult(text, { selection, modelId, includes: ALL_INCLUDES });
  },
};

export const viewerWaitForSelection: Tool = {
  name: 'viewer_wait_for_selection', title: 'Wait for viewer selection', annotations: READ_ONLY,
  description: 'Block until the user picks an entity in the viewer (or `timeout_ms` elapses). Useful for "click on the wall you want me to inspect" workflows. Returns the same rich payload as viewer_get_selection.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      timeout_ms: { type: 'integer', default: 60000, minimum: 100, maximum: 600000 },
      include: {
        type: 'array',
        items: { type: 'string', enum: [...ALL_INCLUDES] },
        description: 'Sections to enrich the response with. Defaults to ["attributes","classifications","materials"].',
      },
    },
    additionalProperties: false,
  },
  async handler(input, ctx) {
    const viewer = requireViewer(ctx);
    if (!viewer.isOpen()) throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'Viewer is not open.' });
    const timeout = (input.timeout_ms as number | undefined) ?? 60000;
    const include: ReadonlyArray<IncludeKey> = Array.isArray(input.include)
      ? (input.include as IncludeKey[]).filter((k) => (ALL_INCLUDES as readonly string[]).includes(k))
      : DEFAULT_INCLUDES;

    return new Promise<ReturnType<typeof okResult>>((resolve) => {
      let resolved = false;
      const finish = (result: ReturnType<typeof okResult>) => {
        if (resolved) return;
        resolved = true;
        unsub();
        clearTimeout(timer);
        ctx.signal.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const unsub = viewer.onSelection((sel) => {
        if (sel.length > 0 && !viewerShowsHiddenModel(ctx)) {
          const { selection, modelId, text } = buildSelectionPayload(ctx, include);
          finish(okResult(text, { selection, modelId, includes: include }));
        }
      });
      const onAbort = () => finish(okResult('Wait cancelled.', { selection: [], cancelled: true }));
      ctx.signal.addEventListener('abort', onAbort);
      const timer = setTimeout(
        () => finish(okResult('Timed out waiting for selection.', { selection: [], timedOut: true })),
        timeout,
      );
    });
  },
};
