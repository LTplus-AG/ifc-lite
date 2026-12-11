/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityRef } from '@ifc-lite/sdk';
import { ToolErrorCode, ToolExecutionError, firstNonBlank } from '@ifc-lite/mcp/browser';
import { cancelledDispatch } from '@/lib/agent-tools/cancellation';
import { getThreeWebglVerdict } from './three-webgl-support';
import type { ColorTuple, SelectionHit, ViewerController } from './playground-viewer-types';
import type { DispatchContext, ToolImpl } from './playground-dispatch-types';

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
  if (Array.isArray(input)) {
    const arr = input.map(Number);
    if (arr.length === 3) return [arr[0], arr[1], arr[2], 1];
    if (arr.length === 4) return [arr[0], arr[1], arr[2], arr[3]];
  }
  if (typeof input === 'string') {
    const hex = input.startsWith('#') ? input.slice(1) : input;
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      return [
        parseInt(hex.slice(0, 2), 16) / 255,
        parseInt(hex.slice(2, 4), 16) / 255,
        parseInt(hex.slice(4, 6), 16) / 255,
        1,
      ];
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
  return [0.84, 1.0, 0.25, 1];
}

function formatColorTuple(c: ColorTuple): string {
  const r = Math.round(c[0] * 255).toString(16).padStart(2, '0');
  const g = Math.round(c[1] * 255).toString(16).padStart(2, '0');
  const b = Math.round(c[2] * 255).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

export const viewerTools: Record<string, ToolImpl> = {
  async viewer_ask(_m, args, ctx) {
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
    void ctx;
    return {
      text: 'Inline viewer panel is user-controlled in the playground; toggle it from the chevron above the 3D viewer panel.',
      structured: { closed: false, note: 'user-toggle' },
    };
  },

  async viewer_status(_m, _args, ctx) {
    const s = ctx.viewer?.status() ?? null;
    if (isWebglUnavailable(ctx)) {
      return {
        text: noWebglMessage(ctx),
        textKey: 'mcp.playgroundDispatcher.webglUnavailable',
        structured: s ?? { open: false, loaded: false, webglUnavailable: true },
      };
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
    if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
      throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'axis must be "x", "y", or "z".' });
    }
    const position = Number(args.position ?? 0);
    if (!Number.isFinite(position)) {
      throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'position must be a number.' });
    }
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

  async viewer_wait_for_selection(_m, args, ctx) {
    const v = requireViewer(ctx);
    const timeoutMs = Math.max(500, Math.min(Number(args.timeout_ms ?? 60_000), 5 * 60_000));
    const t0 = Date.now();
    const initial = v.getSelection();
    if (initial.length > 0) {
      return {
        text: `Already selected ${initial.length} entit${initial.length === 1 ? 'y' : 'ies'}.`,
        structured: { selection: initial, waitedMs: 0, timedOut: false },
      };
    }
    const hits: SelectionHit[] = await new Promise((resolve, reject) => {
      let unsubscribe: (() => void) | null = null;
      let settled = false;
      const finish = (selection: SelectionHit[], error?: unknown) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        ctx.signal?.removeEventListener('abort', abort);
        unsubscribe?.();
        if (error) reject(error); else resolve(selection);
      };
      const abort = () => finish([], cancelledDispatch());
      const timer = window.setTimeout(() => finish([]), timeoutMs);
      unsubscribe = v.subscribeSelection((sel) => {
        if (sel.length === 0) return;
        finish(sel);
      });
      if (settled) unsubscribe();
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
