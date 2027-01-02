/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { removeProductRecorded } from '@ifc-lite/create';
import { IfcInputError } from '@ifc-lite/parser';
import { ToolErrorCode, ToolExecutionError } from '@ifc-lite/mcp/browser';
import { effectiveTypeCounts } from '@/lib/agent-tools/effective';
import { explainIds, validateIdsAgainst } from '@/lib/agent-tools/ids-tools';
import { formatBytes } from '@/lib/agent-tools/refs';
import { assertDispatchActive } from '@/lib/agent-tools/cancellation';
import { playgroundFiles } from './playground-files';
import { playgroundUploads } from './playground-uploads';
import { playgroundModelHandle } from './playground-tool-host';
import {
  coerceFilename,
  resolveRef,
  type DispatchContext,
  type LoadedPlaygroundModel,
  type ToolImpl,
} from './playground-dispatch-types';

function resolveIdsXml(args: Record<string, unknown>): string | null {
  const path = String(args.ids_path ?? args.path ?? args.file_path ?? '').trim();
  if (path) {
    const upload = playgroundUploads.resolve(path);
    if (upload) return upload.text.trim();
    throw new ToolExecutionError({
      code: ToolErrorCode.ENTITY_NOT_FOUND,
      message: `No attached file matches '${path}'. Tell the user to drag the .ids onto the chat input, then retry.`,
    });
  }
  const xml = String(args.ids_xml ?? args.ids ?? '').trim();
  if (xml) return xml;
  return null;
}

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

export function createEditAndExportTools(
  getImpl: (toolName: string) => ToolImpl | undefined,
): Record<string, ToolImpl> {
  return {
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
      const editor = m.backend.ensureEditor();
      const attrs = (args.attributes as unknown[] | undefined) ?? [];
      const ref = editor.addEntity(type, attrs as Parameters<typeof editor.addEntity>[1]);
      return { text: `Created ${type} as #${ref.expressId}.`, structured: { expressId: ref.expressId, type } };
    },

    async entity_delete(m, args) {
      const ref = resolveRef(m, args);
      const ok = removeProductRecorded(m.store, m.backend.ensureEditor(), ref.expressId);
      return { text: ok ? `Deleted #${ref.expressId}.` : `#${ref.expressId} was not in the store.`, structured: { expressId: ref.expressId, deleted: ok } };
    },

    async mutation_diff(m) {
      const view = m.backend.getMutationView();
      const hist = (view?.getMutations() ?? []).map(({ rows: _, ...row }) => row);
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

    async mutation_batch(m, args, ctx) {
      const ops = args.operations as Array<{ tool: string; args?: Record<string, unknown> }> | undefined;
      if (!Array.isArray(ops) || ops.length === 0) {
        throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: '`operations: [{tool, args}, …]` is required.' });
      }
      const results: Array<{ tool: string; ok: boolean; text: string; errorCode?: string }> = [];
      for (const op of ops) {
        const impl = getImpl(op.tool);
        if (!impl) {
          results.push({ tool: op.tool, ok: false, text: `Unknown tool: ${op.tool}`, errorCode: ToolErrorCode.INVALID_INPUT });
          break;
        }
        try {
          assertDispatchActive(ctx.signal);
          const out = await impl(m, op.args ?? {}, ctx);
          results.push({ tool: op.tool, ok: true, text: out.text });
        } catch (err) {
          const code = err instanceof ToolExecutionError
            ? err.code
            : err instanceof IfcInputError
              ? ToolErrorCode.PARSE_FAILED
              : ToolErrorCode.INTERNAL_ERROR;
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

    async model_save(m, args) {
      const filename = coerceFilename(args.file_path as string | undefined, 'ifc', m.id);
      const schema = (args.schema as 'IFC2X3' | 'IFC4' | 'IFC4X3' | undefined) ?? (m.store.schemaVersion as 'IFC2X3' | 'IFC4' | 'IFC4X3');
      const warnings: string[] = [];
      const content = m.bim.export.ifc(undefined, { schema, onWarnings: list => { warnings.push(...list); } });
      const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
      const blob = new Blob([text], { type: 'application/x-step' });
      const file = playgroundFiles.add({
        filename,
        mimeType: 'application/x-step',
        size: blob.size,
        blob,
        source: 'model_save',
        description: `Saved model with pending mutations · ${schema}`,
      });
      return {
        text: [`Saved ${filename} (${formatBytes(blob.size)}, ${schema}).`, ...warnings.map(warning => `Warning: ${warning}`)].join('\n'),
        structured: { fileId: file.id, filename, bytes: blob.size, schema, ...(warnings.length ? { warnings } : {}) },
        download: { fileId: file.id, filename, mimeType: 'application/x-step', size: blob.size, label: 'Save IFC' },
      };
    },

    async model_unload(m, args) {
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
      const path = String(args.file_path ?? '');
      throw new ToolExecutionError({
        code: ToolErrorCode.UNSUPPORTED_OPERATION,
        message: `model_load isn't supported in the web playground (single-model session). To load '${path || 'another file'}', the user picks it from the sample list or drops it on the dropzone. The stdio MCP supports federated load.`,
      });
    },

    async ids_validate(m, args, ctx) {
      const xml = resolveIdsXml(args);
      if (!xml) {
        throw new ToolExecutionError({
          code: ToolErrorCode.INVALID_INPUT,
          message: 'Provide IDS via `ids_path` (filename of an attached upload) or `ids_xml` (raw XML). Tell the user to drag a .ids file onto the chat input if they haven\'t attached one yet.',
        });
      }
      const { doc, report, output } = await validateIdsAgainst(playgroundModelHandle(m), xml, ctx);
      const reportBlob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
      const reportSlug = (doc.info?.title ?? 'spec').replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();
      const reportFilename = coerceFilename(undefined, 'json', `ids-report-${reportSlug}`);
      const reportFile = playgroundFiles.add({
        filename: reportFilename,
        mimeType: 'application/json',
        size: reportBlob.size,
        blob: reportBlob,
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
      if (!xml) {
        throw new ToolExecutionError({
          code: ToolErrorCode.INVALID_INPUT,
          message: 'Provide IDS via `ids_path` (filename of an attached upload) or `ids_xml` (raw XML).',
        });
      }
      return explainIds(xml);
    },

    async export_ifc(m, args) {
      const filename = coerceFilename(args.file_path as string | undefined, 'ifc', m.id);
      const schema = (args.schema as 'IFC2X3' | 'IFC4' | 'IFC4X3' | undefined) ?? (m.store.schemaVersion as 'IFC2X3' | 'IFC4' | 'IFC4X3');
      const wanted = Array.isArray(args.global_ids) ? new Set(args.global_ids as string[]) : undefined;
      const refs = wanted ? m.bim.query().toArray().filter((e) => wanted.has(e.globalId)).map((e) => e.ref) : undefined;
      if (refs?.length === 0) {
        throw new ToolExecutionError({
          code: ToolErrorCode.ENTITY_NOT_FOUND,
          message: `No entity matches any of the ${wanted?.size ?? 0} requested global_ids, so there is nothing to export. Refusing to write the whole model instead.`,
        });
      }
      const exported = refs?.length ?? m.store.entityCount;
      const warnings: string[] = [];
      const content = m.bim.export.ifc(refs, { schema, onWarnings: list => { warnings.push(...list); } });
      const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
      const blob = new Blob([text], { type: 'application/x-step' });
      const file = playgroundFiles.add({
        filename,
        mimeType: 'application/x-step',
        size: blob.size,
        blob,
        source: 'export_ifc',
        description: `${exported} entit${exported === 1 ? 'y' : 'ies'}`,
      });
      return {
        text: [`Wrote ${filename} (${formatBytes(blob.size)}).`, ...warnings.map(warning => `Warning: ${warning}`)].join('\n'),
        structured: { fileId: file.id, filename, bytes: blob.size, ...(warnings.length ? { warnings } : {}) },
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
        filename,
        mimeType: 'text/csv',
        size: blob.size,
        blob,
        needsCsvBom: !csv.startsWith('\uFEFF'),
        source: 'export_csv',
        description: `${refs.length} row(s) · ${cols.join(', ')}`,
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
        filename,
        mimeType: 'application/json',
        size: blob.size,
        blob,
        source: 'export_json',
        description: `${rows.length} row(s) · ${cols.join(', ')}`,
      });
      return {
        text: `Wrote ${filename} (${rows.length} rows, ${formatBytes(blob.size)}).`,
        structured: { fileId: file.id, filename, rows: rows.length, bytes: blob.size },
        download: { fileId: file.id, filename, mimeType: 'application/json', size: blob.size, label: 'Get .json' },
      };
    },

    async model_diff(m, args, ctx) {
      if (args.by_content === true) {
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
      return {
        text: [head, ...diffs.slice(0, 25).map((d) => `  • ${d.type}: ${d.left} → ${d.right} (${d.delta > 0 ? '+' : ''}${d.delta})`)].join('\n'),
        structured: { typeDiffs: diffs },
      };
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
      return {
        text: `${type}.${qName}: ${a.toFixed(2)} → ${b.toFixed(2)} (${(b - a).toFixed(2)})`,
        structured: { type, quantity: qName, left: a, right: b, delta: b - a },
      };
    },
  };
}
