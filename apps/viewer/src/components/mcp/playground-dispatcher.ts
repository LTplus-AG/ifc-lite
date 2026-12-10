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

import { IfcParser } from '@ifc-lite/parser';
import { createBimContext, type EntityRef } from '@ifc-lite/sdk';
import { HeadlessLikeBackend, ToolErrorCode, ToolExecutionError, firstNonBlank } from '@ifc-lite/mcp/browser';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { CATALOG } from './data';
import { createAnthropicToolDefinitions, type AnthropicToolDef } from './playground-tool-definitions';
import { playgroundCostTools } from './playground-cost';
import { readTools } from '@/lib/agent-tools/read-tools';
import { measureTools } from '@/lib/agent-tools/measure-tools';
import { bsddTools } from '@/lib/agent-tools/bsdd-tools';
import type { AgentTool } from '@/lib/agent-tools/types';
import { playgroundModelHandle, runOnPlaygroundModel } from './playground-tool-host';
import { playgroundGeometrySource } from './playground-geometry-source';
import { assertDispatchActive, cancelledDispatch } from '@/lib/agent-tools/cancellation';
import { isAbortError } from '@/lib/runs/abort';
import {
  coerceFilename,
  resolveRef,
  type DispatchContext,
  type LoadedPlaygroundModel,
  type ToolDispatchResult,
  type ToolImpl,
} from './playground-dispatch-types';
import { createClashTools, meshCacheKey, topClashRows, type ClashMeshes } from './playground-dispatch-clash';
import { bcfTools } from './playground-dispatch-bcf';
import { removeProductRecorded } from '@ifc-lite/create';
import { getThreeWebglVerdict } from './three-webgl-support';
import type { ColorTuple, ViewerController } from './playground-viewer-types';
import { playgroundFiles } from './playground-files';
import { playgroundUploads } from './playground-uploads';
import { effectiveTypeCounts } from '@/lib/agent-tools/effective';
import { explainIds, validateIdsAgainst } from '@/lib/agent-tools/ids-tools';
import { formatBytes } from '@/lib/agent-tools/refs';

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
const clashMeshCache = new Map<string, ClashMeshes>();

function getCachedMeshes(key: string): ClashMeshes | undefined {
  const hit = clashMeshCache.get(key);
  if (hit) {
    clashMeshCache.delete(key);
    clashMeshCache.set(key, hit);
  }
  return hit;
}

function setCachedMeshes(key: string, meshed: ClashMeshes): void {
  clashMeshCache.set(key, meshed);
  while (clashMeshCache.size > CLASH_MESH_CACHE_MAX) {
    const oldest = clashMeshCache.keys().next().value;
    if (oldest === undefined) break;
    clashMeshCache.delete(oldest);
  }
}

async function meshForClash(m: LoadedPlaygroundModel, signal?: AbortSignal): Promise<ClashMeshes> {
  const key = meshCacheKey(m);
  const pending = m.backend.getMutationView()?.hasPendingChanges() ?? false;
  const cached = pending ? undefined : getCachedMeshes(key);
  if (cached) return cached;

  const processor = new GeometryProcessor({ preferNative: false });
  try {
    await processor.init();
    assertDispatchActive(signal);
    const source = await playgroundGeometrySource(m);
    assertDispatchActive(signal);
    // @raw-entity-enumeration-ok the mesher takes the index parsed from source.bytes, which already includes pending edits.
    const result = await processor.process(
      source.bytes,
      source.store.entityIndex.byId as unknown as Map<number, unknown>,
    );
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
    if (!source.materialized) setCachedMeshes(key, meshed);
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

// A terminal refusal prevents repeated viewer_open requests on a device without WebGL (#2412).
const NO_WEBGL_MESSAGE =
  'This device cannot provide a WebGL context, so the inline 3D viewer never mounts. '
  + 'Every viewer_* tool is unavailable for the rest of this session. '
  + 'Parsing, queries, validation, BCF and export are unaffected.';

const NO_WEBGL_HINT = 'Answer with the non-viewer tools; no 3D tool can succeed on this device.';

function noWebglMessage(ctx: DispatchContext): string {
  return ctx.translate?.('mcp.playgroundDispatcher.webglUnavailable') ?? NO_WEBGL_MESSAGE;
}

function noWebglHint(ctx: DispatchContext): string {
  return ctx.translate?.('mcp.playgroundDispatcher.webglUnavailableHint') ?? NO_WEBGL_HINT;
}

// The session verdict survives closing the panel and dropping the controller.
function isWebglUnavailable(ctx: DispatchContext): boolean {
  const latched = getThreeWebglVerdict();
  if (latched && !latched.supported) return true;
  return ctx.viewer?.status().webglUnavailable === true;
}

function requireViewer(ctx: DispatchContext): ViewerController {
  if (isWebglUnavailable(ctx)) {
    throw new ToolExecutionError({
      code: ToolErrorCode.UNSUPPORTED_OPERATION,
      message: noWebglMessage(ctx),
      details: { webglUnavailable: true },
      hint: noWebglHint(ctx),
    });
  }
  if (!ctx.viewer || !ctx.viewer.isLoaded()) {
    throw new ToolExecutionError({
      code: ToolErrorCode.UNSUPPORTED_OPERATION,
      message: 'Viewer is not open. Call viewer_open first to mount the inline 3D panel.',
      hint: 'Click the "show 3D viewer" button or have the agent call viewer_open.',
    });
  }
  return ctx.viewer;
}

function parseColorArg(input: unknown): ColorTuple {
  // Accept hex strings, named colors, or [r,g,b] / [r,g,b,a] arrays in 0-1.
  if (Array.isArray(input)) {
    const arr = input.map(Number);
    if (arr.length === 3) return [arr[0], arr[1], arr[2], 1];
    if (arr.length === 4) return [arr[0], arr[1], arr[2], arr[3]];
  }
  if (typeof input === 'string') {
    const hex = input.startsWith('#') ? input.slice(1) : input;
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      return [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255, 1];
    }
    const named: Record<string, ColorTuple> = {
      red: [1, 0.2, 0.2, 1], orange: [1, 0.6, 0.1, 1], yellow: [1, 0.9, 0.1, 1],
      green: [0.2, 0.8, 0.2, 1], blue: [0.2, 0.4, 1, 1], purple: [0.6, 0.2, 0.8, 1],
      pink: [1, 0.4, 0.8, 1], teal: [0.45, 0.85, 0.79, 1], gray: [0.5, 0.5, 0.5, 1],
      white: [1, 1, 1, 1], black: [0, 0, 0, 1],
      chartreuse: [0.84, 1.0, 0.25, 1], magenta: [1.0, 0.36, 0.86, 1],
    };
    if (named[input.toLowerCase()]) return named[input.toLowerCase()];
  }
  // Default chartreuse
  return [0.84, 1.0, 0.25, 1];
}

function formatColorTuple(c: ColorTuple): string {
  const r = Math.round(c[0] * 255).toString(16).padStart(2, '0');
  const g = Math.round(c[1] * 255).toString(16).padStart(2, '0');
  const b = Math.round(c[2] * 255).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

const { clashTools, invalidateClashCache } = createClashTools(meshForClash);
const IMPLS: Record<string, ToolImpl> = {
  ...fromCore(readTools),
  ...fromCore(measureTools),
  ...fromCore(bsddTools),
  ...playgroundCostTools,
  ...clashTools,
  // ── Mutation (queues edits on the in-memory store, persists via model_save) ─
  async entity_set_property(m, args) {
    const ref = resolveRef(m, args);
    const pset = String(args.pset ?? '');
    const name = String(args.name ?? '');
    if (!pset || !name) throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'pset and name are required.' });
    m.bim.mutate.setProperty(ref, pset, name, args.value as string | number | boolean);
    return { text: `Queued ${pset}.${name} = ${JSON.stringify(args.value)} on #${ref.expressId}.`, structured: { expressId: ref.expressId, pset, name, value: args.value } };
  },
  async entity_delete_property(m, args) {
    const ref = resolveRef(m, args);
    const pset = String(args.pset ?? '');
    const name = String(args.name ?? '');
    if (!pset || !name) throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'pset and name are required.' });
    m.bim.mutate.deleteProperty(ref, pset, name);
    return { text: `Queued delete ${pset}.${name} on #${ref.expressId}.`, structured: { expressId: ref.expressId, pset, name } };
  },
  async entity_set_attribute(m, args) {
    const ref = resolveRef(m, args);
    const attribute = String(args.attribute ?? '');
    const value = args.value;
    if (!attribute) throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'attribute is required.' });
    m.bim.mutate.setAttribute(ref, attribute, String(value));
    return { text: `Queued ${attribute} = ${JSON.stringify(value)} on #${ref.expressId}.`, structured: { expressId: ref.expressId, attribute, value } };
  },
  async entity_create(m, args) {
    const type = String(args.type ?? '');
    if (!type) throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'type is required.' });
    // Use HeadlessLikeBackend's editor — it's the same path the stdio MCP
    // takes for entity_create.
    const editor = m.backend.ensureEditor();
    const attrs = (args.attributes as unknown[] | undefined) ?? [];
    const ref = editor.addEntity(type, attrs as Parameters<typeof editor.addEntity>[1]);
    return { text: `Created ${type} as #${ref.expressId}.`, structured: { expressId: ref.expressId, type } };
  },
  async entity_delete(m, args) {
    const ref = resolveRef(m, args);
    // The mutate namespace has no delete, so go through the backend's editor like the stdio MCP `entity_delete`.
    // `ensureEditor` creates the overlay on first use; `getMutationView()` answered "Mutation view unavailable." (#5681).
    const ok = removeProductRecorded(m.store, m.backend.ensureEditor(), ref.expressId);
    return { text: ok ? `Deleted #${ref.expressId}.` : `#${ref.expressId} was not in the store.`, structured: { expressId: ref.expressId, deleted: ok } };
  },
  async mutation_diff(m) {
    const view = m.backend.getMutationView();
    const hist = view?.getMutations() ?? [];
    return { text: `${hist.length} pending mutation(s).`, structured: { count: hist.length, mutations: hist } };
  },
  async mutation_undo(m, args) {
    const n = Math.max(1, Number(args.n ?? 1));
    let undone = 0;
    for (let i = 0; i < n; i++) {
      if (m.bim.mutate.undo(m.id)) undone++;
      else break;
    }
    return { text: `Undone ${undone} mutation(s).`, structured: { undone } };
  },
  async model_save(m, args) {
    // "Save" in the playground = stage a downloadable .ifc Blob. The user
    // explicitly clicks the download button later — never auto-triggered.
    // Filename is always .ifc — the agent sometimes invents .ids / .bcf
    // extensions based on prior context; we ignore them.
    const filename = coerceFilename(args.file_path as string | undefined, 'ifc', m.id);
    const schema = (args.schema as 'IFC2X3' | 'IFC4' | 'IFC4X3' | undefined) ?? (m.store.schemaVersion as 'IFC2X3' | 'IFC4' | 'IFC4X3');
    const content = m.bim.export.ifc(undefined, { schema }); // no ref list: whole model (#4738)
    const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
    const blob = new Blob([text], { type: 'application/x-step' });
    const file = playgroundFiles.add({
      filename, mimeType: 'application/x-step', size: blob.size, blob,
      source: 'model_save', description: `Saved model with pending mutations · ${schema}`,
    });
    return {
      text: `Saved ${filename} (${formatBytes(blob.size)}, ${schema}).`,
      structured: { fileId: file.id, filename, bytes: blob.size, schema },
      download: { fileId: file.id, filename, mimeType: 'application/x-step', size: blob.size, label: 'Save IFC' },
    };
  },

  ...bcfTools,

  // ── IDS (parses + validates against the loaded model) ─────────────────
  async ids_validate(m, args, ctx) {
    const xml = resolveIdsXml(args);
    if (!xml) throw new ToolExecutionError({
      code: ToolErrorCode.INVALID_INPUT,
      message: 'Provide IDS via `ids_path` (filename of an attached upload) or `ids_xml` (raw XML). Tell the user to drag a .ids file onto the chat input if they haven\'t attached one yet.',
    });
    const { doc, report, output } = await validateIdsAgainst(playgroundModelHandle(m), xml, ctx);
    // Stage a downloadable JSON report so the user can save / share it.
    const reportBlob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const reportSlug = (doc.info?.title ?? 'spec').replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();
    const reportFilename = coerceFilename(undefined, 'json', `ids-report-${reportSlug}`);
    const reportFile = playgroundFiles.add({
      filename: reportFilename, mimeType: 'application/json', size: reportBlob.size, blob: reportBlob,
      source: 'ids_validate',
      description: `${report.summary.passedSpecifications}/${report.summary.totalSpecifications} specs passed`,
    });
    return {
      ...output,
      download: { fileId: reportFile.id, filename: reportFilename, mimeType: 'application/json', size: reportBlob.size, label: 'Get IDS report' },
    };
  },
  async ids_explain(_m, args) {
    const xml = resolveIdsXml(args);
    if (!xml) throw new ToolExecutionError({
      code: ToolErrorCode.INVALID_INPUT,
      message: 'Provide IDS via `ids_path` (filename of an attached upload) or `ids_xml` (raw XML).',
    });
    return explainIds(xml);
  },

  // ── Export (CSV / JSON / IFC — staged for download) ───────────────────
  async export_ifc(m, args) {
    const filename = coerceFilename(args.file_path as string | undefined, 'ifc', m.id);
    const schema = (args.schema as 'IFC2X3' | 'IFC4' | 'IFC4X3' | undefined) ?? (m.store.schemaVersion as 'IFC2X3' | 'IFC4' | 'IFC4X3');
    // No `global_ids` omits the ref list; a matched-nothing allowlist stays EMPTY, which `export.ifc` refuses rather than widening to the whole model (#4738). The refusal is repeated below only to answer with the stdio tool's error code and wording.
    const wanted = Array.isArray(args.global_ids) ? new Set(args.global_ids as string[]) : undefined;
    const refs = wanted ? m.bim.query().toArray().filter((e) => wanted.has(e.globalId)).map((e) => e.ref) : undefined;
    if (refs?.length === 0) throw new ToolExecutionError({ code: ToolErrorCode.ENTITY_NOT_FOUND, message: `No entity matches any of the ${wanted?.size ?? 0} requested global_ids, so there is nothing to export. Refusing to write the whole model instead.` });
    const exported = refs?.length ?? m.store.entityCount;
    const content = m.bim.export.ifc(refs, { schema });
    const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
    const blob = new Blob([text], { type: 'application/x-step' });
    const file = playgroundFiles.add({
      filename, mimeType: 'application/x-step', size: blob.size, blob,
      source: 'export_ifc', description: `${exported} entit${exported === 1 ? 'y' : 'ies'}`,
    });
    return {
      text: `Wrote ${filename} (${formatBytes(blob.size)}).`,
      structured: { fileId: file.id, filename, bytes: blob.size },
      download: { fileId: file.id, filename, mimeType: 'application/x-step', size: blob.size, label: 'Save IFC' },
    };
  },
  async export_csv(m, args) {
    const cols = (args.columns as string[] | undefined) ?? ['GlobalId', 'Type', 'Name'];
    const sep = (args.separator as string | undefined) ?? ',';
    const filterType = args.type as string | undefined;
    const refs = (filterType ? m.bim.query().byType(filterType).toArray() : m.bim.query().toArray()).map((e) => e.ref);
    const csv = m.bim.export.csv(refs, { columns: cols, separator: sep });
    const filename = coerceFilename(args.file_path as string | undefined, 'csv', filterType ?? 'entities');
    const blob = new Blob([csv], { type: 'text/csv' });
    const file = playgroundFiles.add({
      filename, mimeType: 'text/csv', size: blob.size, blob, needsCsvBom: !csv.startsWith('\uFEFF'),
      source: 'export_csv', description: `${refs.length} row(s) · ${cols.join(', ')}`,
    });
    return {
      text: `Wrote ${filename} (${refs.length} rows, ${formatBytes(blob.size)}).`,
      structured: { fileId: file.id, filename, rows: refs.length, bytes: blob.size },
      download: { fileId: file.id, filename, mimeType: 'text/csv', size: blob.size, label: 'Get .csv' },
    };
  },
  async export_json(m, args) {
    const cols = (args.columns as string[] | undefined) ?? ['GlobalId', 'Type', 'Name'];
    const filterType = args.type as string | undefined;
    const refs = (filterType ? m.bim.query().byType(filterType).toArray() : m.bim.query().toArray()).map((e) => e.ref);
    const rows = m.bim.export.json(refs, cols);
    const filename = coerceFilename(args.file_path as string | undefined, 'json', filterType ?? 'entities');
    const text = JSON.stringify(rows, null, 2);
    const blob = new Blob([text], { type: 'application/json' });
    const file = playgroundFiles.add({
      filename, mimeType: 'application/json', size: blob.size, blob,
      source: 'export_json', description: `${rows.length} row(s) · ${cols.join(', ')}`,
    });
    return {
      text: `Wrote ${filename} (${rows.length} rows, ${formatBytes(blob.size)}).`,
      structured: { fileId: file.id, filename, rows: rows.length, bytes: blob.size },
      download: { fileId: file.id, filename, mimeType: 'application/json', size: blob.size, label: 'Get .json' },
    };
  },

  // ── Diff (needs two loaded models — uses ctx.registry) ────────────────
  async model_diff(m, args, ctx) {
    if (args.by_content === true) {
      // The stdio/HTTP server runs the @ifc-lite/diff engine here (#1891). The
      // playground's dispatcher is a separate browser reimplementation that
      // does not, and silently ignoring the flag would hand the agent a
      // GlobalId set intersection labelled as a content diff.
      throw new ToolExecutionError({
        code: ToolErrorCode.UNSUPPORTED_OPERATION,
        message: 'by_content is not available in the browser playground; the type/GlobalId diff is.',
        hint: 'Run the MCP server locally (npx @ifc-lite/mcp) for content-keyed matching.',
      });
    }
    const { left, right } = resolveDiffModels(m, args, ctx);
    const types1 = new Map<string, number>();
    const types2 = new Map<string, number>();
    for (const [type, count] of effectiveTypeCounts(playgroundModelHandle(left))) types1.set(type, count);
    for (const [type, count] of effectiveTypeCounts(playgroundModelHandle(right))) types2.set(type, count);
    const diffs: Array<{ type: string; left: number; right: number; delta: number }> = [];
    for (const t of new Set([...types1.keys(), ...types2.keys()])) {
      const a = types1.get(t) ?? 0;
      const b = types2.get(t) ?? 0;
      if (a !== b) diffs.push({ type: t, left: a, right: b, delta: b - a });
    }
    diffs.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    const head = `Diff ${left.id} → ${right.id}: ${diffs.length} type-count change(s).`;
    return { text: [head, ...diffs.slice(0, 25).map((d) => `  • ${d.type}: ${d.left} → ${d.right} (${d.delta > 0 ? '+' : ''}${d.delta})`)].join('\n'), structured: { typeDiffs: diffs } };
  },
  async quantity_diff(m, args, ctx) {
    const { left, right } = resolveDiffModels(m, args, ctx);
    const type = (args.type as string | undefined) ?? 'IfcWall';
    const qName = (args.quantity as string | undefined) ?? 'Volume';
    function sumFor(model: LoadedPlaygroundModel): number {
      let total = 0;
      for (const e of model.bim.query().byType(type).toArray()) {
        const v = model.bim.quantity(e.ref, '', qName);
        if (typeof v === 'number') total += v;
      }
      return total;
    }
    const a = sumFor(left);
    const b = sumFor(right);
    return { text: `${type}.${qName}: ${a.toFixed(2)} → ${b.toFixed(2)} (${(b - a).toFixed(2)})`, structured: { type, quantity: qName, left: a, right: b, delta: b - a } };
  },

  // ── Viewer (drives the inline Three.js panel) ──────────────────────────
  async viewer_ask(_m, args, ctx) {
    // Asking the user for permission to open a panel that cannot exist spends
    // a turn and then lands on viewer_open's refusal anyway.
    if (isWebglUnavailable(ctx)) {
      return { text: noWebglMessage(ctx), textKey: 'mcp.playgroundDispatcher.webglUnavailable', structured: { suggestedTool: null, webglUnavailable: true } };
    }
    const reason = String(args.reason ?? '');
    return {
      text: `Ask the user: "I'd like to open the inline 3D viewer${reason ? ` to ${reason}` : ''}. May I?" If they agree, call viewer_open.`,
      structured: { suggestedTool: 'viewer_open', reason },
    };
  },

  async viewer_open(_m, _args, ctx) {
    // Checked before the panel is poked. Opening it again on a device that has
    // already refused a context just re-renders the same fallback, and the
    // optimistic "geometry is processing" text below is what sent the agent
    // round the loop in the first place.
    if (isWebglUnavailable(ctx)) {
      return { text: noWebglMessage(ctx), textKey: 'mcp.playgroundDispatcher.webglUnavailable', structured: { open: false, pending: false, webglUnavailable: true } };
    }
    if (ctx.openViewerPanel) ctx.openViewerPanel();
    if (ctx.viewer && ctx.viewer.isLoaded()) {
      const status = ctx.viewer.status();
      return {
        text: `Inline viewer ready (${status.meshCount} entities rendered). Pick interactions sync back via viewer_get_selection.`,
        structured: { open: true, meshCount: status.meshCount, inline: true },
      };
    }
    return {
      text: 'Asked to open the inline viewer. Geometry is processing — call viewer_status in a moment to confirm it’s ready.',
      structured: { open: true, pending: true },
    };
  },

  async viewer_close(_m, _args, ctx) {
    // The user owns the panel toggle, even when WebGL is unavailable.
    void ctx;
    return { text: 'Inline viewer panel is user-controlled in the playground; toggle it from the chevron above the 3D viewer panel.', structured: { closed: false, note: 'user-toggle' } };
  },

  async viewer_status(_m, _args, ctx) {
    const s = ctx.viewer?.status() ?? null;
    // Check the latched verdict before reading the mounted controller.
    if (isWebglUnavailable(ctx)) {
      return { text: noWebglMessage(ctx), textKey: 'mcp.playgroundDispatcher.webglUnavailable', structured: s ?? { open: false, loaded: false, webglUnavailable: true } };
    }
    if (!s) return { text: 'No viewer attached.', structured: { open: false } };
    return {
      text: s.loaded ? `Viewer open · ${s.meshCount} meshes · ${s.selection.length} picked.` : 'Viewer panel mounted but no geometry yet.',
      structured: s,
    };
  },

  async viewer_colorize(_m, args, ctx) {
    const v = requireViewer(ctx);
    const color = parseColorArg(args.color);
    const out = v.colorize({
      globalIds: args.global_ids as string[] | undefined,
      expressIds: args.express_ids as number[] | undefined,
      type: args.type as string | undefined,
      color,
    });
    return { text: `Painted ${out.count} entit${out.count === 1 ? 'y' : 'ies'} ${formatColorTuple(color)}.`, structured: { count: out.count, color } };
  },

  async viewer_isolate(_m, args, ctx) {
    const v = requireViewer(ctx);
    const out = v.isolate({
      globalIds: args.global_ids as string[] | undefined,
      expressIds: args.express_ids as number[] | undefined,
      type: args.type as string | undefined,
    });
    return { text: `Isolated ${out.count} entit${out.count === 1 ? 'y' : 'ies'}; everything else hidden.`, structured: { count: out.count } };
  },

  async viewer_hide(_m, args, ctx) {
    const v = requireViewer(ctx);
    const out = v.hide({
      globalIds: args.global_ids as string[] | undefined,
      expressIds: args.express_ids as number[] | undefined,
      type: args.type as string | undefined,
    });
    return { text: `Hid ${out.count} entit${out.count === 1 ? 'y' : 'ies'}.`, structured: { count: out.count } };
  },

  async viewer_show(_m, args, ctx) {
    const v = requireViewer(ctx);
    const out = v.show({
      globalIds: args.global_ids as string[] | undefined,
      expressIds: args.express_ids as number[] | undefined,
      type: args.type as string | undefined,
    });
    return { text: `Showed ${out.count} entit${out.count === 1 ? 'y' : 'ies'}.`, structured: { count: out.count } };
  },

  async viewer_reset(_m, _args, ctx) {
    const v = requireViewer(ctx);
    v.reset();
    return { text: 'Reset: visibility, colours, and section restored to defaults.', structured: { reset: true } };
  },

  async viewer_fly_to(_m, args, ctx) {
    const v = requireViewer(ctx);
    const out = v.flyTo({
      globalIds: args.global_ids as string[] | undefined,
      expressIds: args.express_ids as number[] | undefined,
    });
    if (out.count === 0) {
      throw new ToolExecutionError({ code: ToolErrorCode.ENTITY_NOT_FOUND, message: 'No matching entities to frame.' });
    }
    return { text: `Flying camera to ${out.count} entit${out.count === 1 ? 'y' : 'ies'}.`, structured: { count: out.count } };
  },

  async viewer_set_section(_m, args, ctx) {
    const v = requireViewer(ctx);
    const axis = String(args.axis ?? '').toLowerCase();
    if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'axis must be "x", "y", or "z".' });
    const position = Number(args.position ?? 0);
    if (!Number.isFinite(position)) throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'position must be a number.' });
    const flipped = args.flipped === true;
    const enabled = args.enabled !== false;
    v.setSection({ axis: axis as 'x' | 'y' | 'z', position, flipped, enabled });
    const suffix = `${flipped ? ' (flipped)' : ''}${enabled ? '' : ' (disabled)'}`;
    return { text: `Section ${axis} = ${position.toFixed(2)}${suffix}.`, structured: { axis, position, flipped, enabled } };
  },

  async viewer_clear_section(_m, _args, ctx) {
    const v = requireViewer(ctx);
    v.clearSection();
    return { text: 'Section cleared.', structured: { cleared: true } };
  },

  async viewer_color_by_storey(_m, _args, ctx) {
    const v = requireViewer(ctx);
    const out = v.colorByStorey();
    return { text: `Coloured by storey — ${out.groups} group${out.groups === 1 ? '' : 's'}.`, structured: out };
  },

  async viewer_color_by_property(m, args, ctx) {
    const v = requireViewer(ctx);
    const type = String(args.type ?? '');
    const psetName = String(args.pset ?? '');
    const propName = String(args.property ?? '');
    if (!type || !psetName || !propName) {
      throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'type, pset, and property are required.' });
    }
    const out = v.colorByProperty({
      type,
      pset: psetName,
      property: propName,
      missingColor: parseColorArg(args.missing_color ?? 'gray'),
      sample: (expressId) => {
        const ref: EntityRef = { modelId: m.id, expressId };
        return m.bim.property(ref, psetName, propName);
      },
    });
    // Spell the noun out: the count is entities, not submeshes (#2455), and a
    // bare number in a histogram invites the agent to guess which (#2452).
    const lines = out.legend.map((l) => `  • ${l.value} — ${l.count} entit${l.count === 1 ? 'y' : 'ies'}`);
    return { text: `Coloured ${type} by ${psetName}.${propName} — ${out.legend.length} bucket(s):\n${lines.join('\n')}`, structured: out };
  },

  async viewer_get_selection(m, args, ctx) {
    const v = requireViewer(ctx);
    const sel = v.getSelection();
    if (sel.length === 0) return { text: 'No selection in viewer.', structured: { selection: [] } };
    const include = new Set((args.include as string[] | undefined) ?? ['attributes']);
    const enriched = sel.map((s) => {
      const ref: EntityRef = { modelId: m.id, expressId: s.expressId };
      const data = m.bim.entity(ref);
      const out: Record<string, unknown> = { ...s, entity: data };
      if (include.has('attributes') && data) out.attributes = m.bim.attributes(ref);
      if (include.has('properties') && data) out.properties = m.bim.properties(ref);
      if (include.has('quantities') && data) out.quantities = m.bim.quantities(ref);
      if (include.has('classifications') && data) out.classifications = m.bim.classifications(ref);
      if (include.has('materials') && data) out.materials = m.bim.materials(ref);
      return out;
    });
    const head = `${sel.length} entit${sel.length === 1 ? 'y' : 'ies'} selected:`;
    const lines = enriched.map((e) => {
      const data = e.entity as { type?: string; name?: string; globalId?: string } | null;
      return `• ${data?.type ?? '?'} #${(e as { expressId: number }).expressId}${data?.name ? ` '${data.name}'` : ''}${data?.globalId ? ` GlobalId=${data.globalId}` : ''}`;
    });
    return { text: [head, ...lines].join('\n'), structured: { selection: enriched } };
  },

  async viewer_describe_selection(m, _args, ctx) {
    const v = requireViewer(ctx);
    const sel = v.getSelection();
    if (sel.length === 0) return { text: 'Nothing selected — click an entity in the viewer first.', structured: { selection: [] } };
    const enriched = sel.map((s) => {
      const ref: EntityRef = { modelId: m.id, expressId: s.expressId };
      return {
        ...s,
        entity: m.bim.entity(ref),
        attributes: m.bim.attributes(ref),
        properties: m.bim.properties(ref),
        quantities: m.bim.quantities(ref),
        classifications: m.bim.classifications(ref),
        materials: m.bim.materials(ref),
      };
    });
    const head = `${enriched.length} selected (full detail):`;
    const lines: string[] = [head];
    for (const e of enriched) {
      const data = e.entity as { type?: string; name?: string; globalId?: string } | null;
      lines.push(`• ${data?.type ?? '?'} #${e.expressId} '${firstNonBlank(data?.name) ?? '(unnamed)'}'`);
      if (data?.globalId) lines.push(`  GlobalId: ${data.globalId}`);
      if (e.properties && e.properties.length > 0) {
        const psets = e.properties.map((p) => `${p.name} (${p.properties.length})`);
        lines.push(`  Property sets: ${psets.join(', ')}`);
      }
      if (e.materials) {
        const mat = e.materials as { name?: string; layers?: Array<{ materialName?: string; name?: string }> };
        if (mat.layers?.length) lines.push(`  Materials: ${mat.layers.map((l) => l.materialName ?? l.name).join(', ')}`);
        else if (mat.name) lines.push(`  Material: ${mat.name}`);
      }
    }
    return { text: lines.join('\n'), structured: { selection: enriched } };
  },

  // ── Discovery (extras) ─────────────────────────────────────────────────
  async model_unload(m, args) {
    // The playground v1 design is single-model. We accept the call and
    // report it, but do NOT actually drop the model — the parent owns the
    // load lifecycle (sample picker / drop zone). Surface that contract
    // honestly instead of silently no-oping.
    const target = String(args.model_id ?? m.id);
    if (target === m.id) {
      return {
        text: `model_unload is a no-op in the web playground — close the tab or pick another sample to drop the model. (Targeted '${target}'.)`,
        structured: { modelId: target, unloaded: false, reason: 'browser-singleton' },
      };
    }
    return {
      text: `Model '${target}' isn't loaded in this session.`,
      structured: { modelId: target, unloaded: false, reason: 'not-loaded' },
    };
  },

  async model_load(_m, args) {
    // Federated load isn't wired in v1 — only the active sample is loaded.
    // Throw so the agent sees an error result and routes the user to the
    // sample picker / dropzone (or the stdio MCP).
    const path = String(args.file_path ?? '');
    throw new ToolExecutionError({
      code: ToolErrorCode.UNSUPPORTED_OPERATION,
      message: `model_load isn't supported in the web playground (single-model session). To load '${path || 'another file'}', the user picks it from the sample list or drops it on the dropzone. The stdio MCP supports federated load.`,
    });
  },

  // ── Mutation (composer) ────────────────────────────────────────────────
  async mutation_batch(m, args, ctx) {
    // Reuse individual tool implementations and stop the batch at the first failure.
    const ops = args.operations as Array<{ tool: string; args?: Record<string, unknown> }> | undefined;
    if (!Array.isArray(ops) || ops.length === 0) {
      throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: '`operations: [{tool, args}, …]` is required.' });
    }
    const results: Array<{ tool: string; ok: boolean; text: string; errorCode?: string }> = [];
    for (const op of ops) {
      const impl = IMPLS[op.tool];
      if (!impl) {
        results.push({ tool: op.tool, ok: false, text: `Unknown tool: ${op.tool}`, errorCode: ToolErrorCode.INVALID_INPUT });
        break;
      }
      try {
        assertDispatchActive(ctx.signal);
        const out = await impl(m, op.args ?? {}, ctx);
        results.push({ tool: op.tool, ok: true, text: out.text });
      } catch (err) {
        const code = err instanceof ToolExecutionError ? err.code : ToolErrorCode.INTERNAL_ERROR;
        results.push({ tool: op.tool, ok: false, text: err instanceof Error ? err.message : String(err), errorCode: code });
        break;
      }
    }
    const passed = results.filter((r) => r.ok).length;
    const head = passed === ops.length
      ? `Batch ok · ${passed}/${ops.length} ops applied.`
      : `Batch stopped · ${passed}/${ops.length} ops applied; the rest were skipped.`;
    const lines = [head, ...results.map((r, i) => `  ${i + 1}. ${r.ok ? 'ok' : 'fail'} — ${r.tool}: ${r.text}`)];
    return { text: lines.join('\n'), structured: { results, passed, total: ops.length } };
  },

  // ── Viewer (extras) ────────────────────────────────────────────────────
  async viewer_wait_for_selection(_m, args, ctx) {
    // Block until the user clicks something in the viewer (or timeout).
    // The viewer already exposes `setOnSelectionChange`; we register a
    // one-shot listener and resolve when it fires with a non-empty
    // selection, falling back to the timeout payload otherwise.
    const v = requireViewer(ctx);
    const timeoutMs = Math.max(500, Math.min(Number(args.timeout_ms ?? 60_000), 5 * 60_000));
    const t0 = Date.now();
    const initial = v.getSelection();
    if (initial.length > 0) {
      // Already something selected — return immediately so the agent doesn't pointlessly stall.
      return {
        text: `Already selected ${initial.length} entit${initial.length === 1 ? 'y' : 'ies'}.`,
        structured: { selection: initial, waitedMs: 0, timedOut: false },
      };
    }
    // Use the multi-subscriber API so we don't replace whichever handler
    // the panel registered (which would silently kill live selection
    // updates everywhere else after the first wait_for_selection call).
    const hits: import('./playground-viewer-types').SelectionHit[] = await new Promise((resolve, reject) => {
      let unsubscribe: (() => void) | null = null;
      let settled = false;
      const finish = (selection: import('./playground-viewer-types').SelectionHit[], error?: unknown) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        ctx.signal?.removeEventListener('abort', abort);
        unsubscribe?.();
        if (error) reject(error); else resolve(selection);
      };
      const abort = () => finish([], cancelledDispatch());
      const timer = window.setTimeout(() => finish([]), timeoutMs);
      unsubscribe = v.subscribeSelection(sel => {
        if (sel.length === 0) return; // ignore deselects
        finish(sel);
      });
      if (settled) unsubscribe(); // A controller may synchronously emit its selection.
      else if (ctx.signal?.aborted) abort();
      else ctx.signal?.addEventListener('abort', abort, { once: true });
    });
    const waitedMs = Date.now() - t0;
    if (hits.length === 0) {
      return {
        text: `Timed out after ${Math.round(waitedMs / 1000)}s with no selection.`,
        structured: { selection: [], waitedMs, timedOut: true },
      };
    }
    return {
      text: `User selected ${hits.length} entit${hits.length === 1 ? 'y' : 'ies'} (waited ${Math.round(waitedMs / 1000)}s).`,
      structured: { selection: hits, waitedMs, timedOut: false },
    };
  },
};

/** Resolve an attached IDS by name or read raw XML supplied in the call. */
function resolveIdsXml(args: Record<string, unknown>): string | null {
  // Path-based — preferred when the user attached a .ids file. Tolerate
  // a few variant arg names the agent invents.
  const path = String(args.ids_path ?? args.path ?? args.file_path ?? '').trim();
  if (path) {
    const upload = playgroundUploads.resolve(path);
    if (upload) return upload.text.trim();
    // The agent might have referenced an old / non-existent file. Surface
    // that distinct from "no IDS at all" so it can ask the user to drop
    // the file rather than re-paste raw XML.
    throw new ToolExecutionError({
      code: ToolErrorCode.ENTITY_NOT_FOUND,
      message: `No attached file matches '${path}'. Tell the user to drag the .ids onto the chat input, then retry.`,
    });
  }
  // Direct XML — works without an upload.
  const xml = String(args.ids_xml ?? args.ids ?? '').trim();
  if (xml) return xml;
  return null;
}

/** Resolve (left, right) diff models from the dispatch context. The agent
 *  passes `a` / `b` model_ids; we look them up in the registry, falling
 *  back to the primary model for one side if the agent only provided the
 *  other id (rare, but lets the chat work with a single loaded model). */
function resolveDiffModels(
  primary: LoadedPlaygroundModel,
  args: Record<string, unknown>,
  ctx: DispatchContext,
): { left: LoadedPlaygroundModel; right: LoadedPlaygroundModel } {
  const aId = String(args.a ?? '');
  const bId = String(args.b ?? '');
  if (!aId || !bId) {
    throw new ToolExecutionError({
      code: ToolErrorCode.INVALID_INPUT,
      message: 'Both `a` and `b` model_ids are required. Load a second model first.',
    });
  }
  const left = aId === primary.id ? primary : ctx.registry?.get(aId);
  const right = bId === primary.id ? primary : ctx.registry?.get(bId);
  if (!left || !right) {
    throw new ToolExecutionError({
      code: ToolErrorCode.MODEL_NOT_FOUND,
      message: `Both models must be loaded; missing: ${[!left && aId, !right && bId].filter(Boolean).join(', ')}`,
    });
  }
  return { left, right };
}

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
