/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPackageVersion } from '@ifc-lite/data/node';
import { filterWorstHosts } from '@ifc-lite/export';
import { GeometryProcessor, type GeometryDiagnostics } from '@ifc-lite/geometry';
import { computeModelStats, foldedEntityCount, overlayFromView } from '@ifc-lite/sdk/headless';
import { loadDeliveryRecipe, loadModelForDelivery, runDeliveryRecipe } from '@ifc-lite/sdk/headless/delivery';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { withSafeReads } from '../safe-read.js';
import { withIfcBytes } from './export-source.js';
import { doorTopologyTool } from './door-topology.js';
import {
  buildAuditGeometryCoverageFromSummary,
  formatGeometryDiagnosticsPayload,
  summarizeDiagnosticsRun,
  type CachedGeometryDiagnosticsSummary,
  type DiagnosticsRun,
} from './model-audit-geometry.js';
import type { LoadedModel, ToolContext } from '../context.js';
import type { Tool } from './types.js';
import { okResult, resolveModel } from './util.js';

interface DiagnosticsCacheEntry {
  readonly store: LoadedModel['store'];
  readonly source: LoadedModel['store']['source'];
  readonly rev: number;
  readonly run: DiagnosticsRun;
}

/**
 * Per-model geometry diagnostics cache (same WeakMap pattern as `clash.ts`).
 * `model_diagnose_geometry` refuses models with pending edits, so cached
 * diagnostics stay valid for the unchanged source bytes and are GC'd with the
 * `LoadedModel` on unload/reload.
 */
const diagnosticsCache = new WeakMap<LoadedModel, DiagnosticsCacheEntry>();

/**
 * Return cached geometry diagnostics for the exact current source revision of
 * `model`, or `null` when diagnostics have not run on this revision or edits
 * are pending. Shared with `model_audit` so it can report geometry coverage.
 */
export function getCachedGeometryDiagnostics(model: LoadedModel): CachedGeometryDiagnosticsSummary | null {
  if (model.store.schemaVersion === 'IFC5' || model.backend.hasPendingChanges()) return null;
  const store = model.store;
  const source = store.source;
  if (source.byteLength === 0) return null;
  const rev = model.backend.getMutationView()?.getMutationRevision() ?? 0;
  const hit = diagnosticsCache.get(model);
  if (!hit || hit.store !== store || hit.source !== source || hit.rev !== rev) return null;
  return summarizeDiagnosticsRun(hit.run);
}

/** Build `model_audit`'s geometry coverage block and optional geometry issues. */
export function buildAuditGeometryCoverage(model: LoadedModel, hasPendingOverlay: boolean) {
  return buildAuditGeometryCoverageFromSummary(getCachedGeometryDiagnostics(model), hasPendingOverlay, model.store.schemaVersion);
}

async function runGeometryDiagnostics(bytes: Uint8Array): Promise<DiagnosticsRun> {
  const processor = new GeometryProcessor({ preferNative: false });
  try {
    try {
      await processor.init();
      await processor.ensureExtras();
    } catch (err) {
      throw new ToolExecutionError({
        code: ToolErrorCode.UNSUPPORTED_OPERATION,
        message: `Geometry diagnostics unavailable: WASM geometry engine failed to initialize (${err instanceof Error ? err.message : String(err)}).`,
      });
    }
    if (!processor.getApi()) {
      throw new ToolExecutionError({
        code: ToolErrorCode.UNSUPPORTED_OPERATION,
        message: 'Geometry diagnostics unavailable: WASM geometry engine is not initialized.',
      });
    }
    let diagnostics: GeometryDiagnostics | undefined;
    try {
      diagnostics = processor.diagnoseGeometry(bytes);
    } catch (err) {
      throw new ToolExecutionError({
        code: ToolErrorCode.INTERNAL_ERROR,
        message: `Geometry diagnostics failed during execution: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    return diagnostics ? { kind: 'reported', diagnostics } : { kind: 'completed_empty' };
  } finally {
    processor.dispose();
  }
}

async function cachedGeometryDiagnostics(model: LoadedModel): Promise<DiagnosticsRun> {
  const store = model.store;
  const source = store.source;
  const cacheable = source.byteLength > 0;
  const rev = model.backend.getMutationView()?.getMutationRevision() ?? 0;
  if (cacheable) {
    const hit = diagnosticsCache.get(model);
    if (hit && hit.store === store && hit.source === source && hit.rev === rev) {
      return hit.run;
    }
  }
  const run = await withIfcBytes(model, runGeometryDiagnostics);
  if (
    cacheable
    && model.store === store
    && model.store.source === source
    && !model.backend.hasPendingChanges()
    && (model.backend.getMutationView()?.getMutationRevision() ?? 0) === rev
  ) {
    diagnosticsCache.set(model, { store, source, rev, run });
  }
  return run;
}

const readAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const modelStats: Tool = {
  name: 'model_stats',
  title: 'Model statistics',
  description: 'Counts, areas (m2), volumes (m3), materials, unnamed elements and duplicate GlobalIds. Omits quantities with unreadable own units.',
  scope: 'read',
  annotations: readAnnotations,
  inputSchema: {
    type: 'object',
    properties: { model_id: { type: 'string', description: 'Loaded model ID. Defaults to the active model.' } },
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      building: { type: 'string' }, schema: { type: 'string' }, entityCount: { type: 'integer' },
      storeys: { type: 'array', items: { type: 'string' } }, storeyCount: { type: 'integer' },
      elements: { type: 'object' }, totalElements: { type: 'integer' }, quantities: { type: 'object' },
      materials: { type: 'array', items: { type: 'object' } }, validation: { type: 'object' },
    },
  },
  handler(input, ctx) {
    const model = resolveModel(ctx, input.model_id as string | undefined);
    const count = foldedEntityCount(model.store, overlayFromView(model.backend.getMutationView(), model.store));
    const stats = computeModelStats(model.bim, model.store, count);
    const convertedUnits = new Set<string>();
    for (const units of Object.values(stats.quantities.sourceUnits ?? {})) {
      for (const u of units) convertedUnits.add(u);
    }
    for (const m of stats.materials) {
      for (const u of m.sourceUnits ?? []) convertedUnits.add(u);
    }
    const unitNote = convertedUnits.size > 0 ? ` Quantities converted to SI from ${[...convertedUnits].join(', ')}.` : '';
    return okResult(`${stats.building}: ${stats.entityCount} entities, ${stats.storeyCount} storeys, ${stats.totalElements} building elements.${unitNote}`, stats);
  },
};

const diagnoseGeometry: Tool = {
  name: 'model_diagnose_geometry',
  title: 'Diagnose model geometry',
  description: 'Geometry diagnostics for a loaded STEP model, including CSG failures, openings and affected hosts. Filters narrow the host list and retain model totals.',
  scope: 'read',
  annotations: readAnnotations,
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string', description: 'Loaded model ID. Defaults to the active model.' },
      global_id: { type: 'string', description: 'Show hosts for this IFC GlobalId.' },
      express_id: { type: 'integer', minimum: 1, description: 'Show hosts for this source express ID.' },
      type: { type: 'string', description: 'Show hosts of this IFC type, for example IfcWall.' },
    },
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['clean', 'completed_no_diagnostics', 'issues_found'] },
      totalCsgFailures: { type: 'integer' },
      productsWithFailures: { type: 'integer' },
      failuresByReason: { type: 'array', items: { type: 'object' } },
      worstHostMatches: { type: 'integer' },
      filtered: { type: 'boolean' },
      reportOmitted: { type: 'boolean' },
      diagnostics: { type: ['object', 'null'] },
    },
  },
  async handler(input, ctx) {
    const model = resolveModel(ctx, input.model_id as string | undefined);
    if (model.store.schemaVersion === 'IFC5') {
      throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'Geometry diagnostics require a STEP model.' });
    }
    if (input.global_id != null && input.express_id != null) {
      throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'Provide global_id or express_id.' });
    }
    if (model.backend.hasPendingChanges()) {
      throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'Save and load the edited model before running source geometry diagnostics.' });
    }
    let productId = input.express_id as number | undefined;
    if (typeof input.global_id === 'string') {
      productId = model.store.entities.getExpressIdByGlobalId(input.global_id);
      if (productId === -1) {
        throw new ToolExecutionError({ code: ToolErrorCode.ENTITY_NOT_FOUND, message: `Unknown GlobalId '${input.global_id}'.` });
      }
    }
    const run = await cachedGeometryDiagnostics(model);
    const ifcType = input.type as string | undefined;
    const filtered = productId !== undefined || Boolean(ifcType);
    const worstHosts = run.kind === 'reported'
      ? filterWorstHosts(run.diagnostics.worstHosts, { productId, ifcType })
      : [];
    const { text, data } = formatGeometryDiagnosticsPayload(model.name, run, worstHosts, filtered);
    return okResult(text, data);
  },
};

const delivery: Tool = {
  name: 'model_delivery',
  title: 'Run delivery recipe',
  description: 'Delivery check from a saved JSON recipe. Run structural, IDS and information-rule checks and return the combined report.',
  scope: 'validate',
  annotations: readAnnotations,
  inputSchema: {
    type: 'object',
    properties: { recipe_path: { type: 'string', description: 'Delivery recipe JSON path. Its model, IDS and rule inputs must also be in the allowed paths.' } },
    required: ['recipe_path'],
    additionalProperties: false,
  },
  outputSchema: { type: 'object', properties: { report: { type: 'object' } } },
  handler: withSafeReads(async (input: Record<string, unknown>, ctx: ToolContext, read) => {
    const recipePath = await read.path(input.recipe_path);
    const readText = async (path: string) => (await read.bytes(path)).toString('utf-8');
    let recipe;
    try {
      recipe = await loadDeliveryRecipe(recipePath, readText);
    } catch (error) {
      throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: error instanceof Error ? error.message : String(error) });
    }
    // Resolve every secondary input before opening one. A recipe is input
    // data and cannot grant permission to read additional files.
    for (const paths of [recipe.resolvedModels, recipe.resolvedIds, recipe.resolvedRules]) {
      for (const [index, path] of paths.entries()) {
        ctx.signal.throwIfAborted();
        paths[index] = await read.path(path);
      }
    }
    const version = readPackageVersion(fileURLToPath(new URL('../../package.json', import.meta.url)));
    const load = (path: string) => loadModelForDelivery(path, async (file) => ({ bytes: await read.bytes(file), name: basename(file) }));
    const report = await runDeliveryRecipe(recipe, version, load, readText);
    return okResult(`Delivery verdict: ${report.verdict} across ${report.models.length} model(s).`, { report });
  }),
};

export const modelHealthTools = [modelStats, diagnoseGeometry, doorTopologyTool, delivery];
