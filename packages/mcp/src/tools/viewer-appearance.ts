/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Color parsing, section-plane commands, and property/storey coloring tools for the viewer.
 */

import type { EntityRef } from '@ifc-lite/sdk';
import type { Tool } from './types.js';
import { okResult, resolveModel } from './util.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { VIEWER_DISPLAY } from './annotations.js';
import { hiddenViewerAnswer, requireViewer } from './viewer-selection.js';

export function parseColor(input: unknown): [number, number, number, number] {
  if (Array.isArray(input)) {
    const arr = (input as unknown[]).map(Number);
    if (arr.length === 3) return [arr[0], arr[1], arr[2], 1];
    if (arr.length === 4) return [arr[0], arr[1], arr[2], arr[3]];
  }
  if (typeof input === 'string') {
    const named: Record<string, [number, number, number, number]> = {
      red: [1, 0.2, 0.2, 1],
      orange: [1, 0.6, 0.1, 1],
      yellow: [1, 0.9, 0.1, 1],
      green: [0.2, 0.8, 0.2, 1],
      blue: [0.2, 0.4, 1, 1],
      purple: [0.6, 0.2, 0.8, 1],
      gray: [0.6, 0.6, 0.6, 1],
      white: [1, 1, 1, 1],
      black: [0, 0, 0, 1],
    };
    if (named[input.toLowerCase()]) return named[input.toLowerCase()];
    // #RRGGBB / #RGB hex
    const hex = input.replace('#', '');
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      return [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255, 1];
    }
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      return [parseInt(hex[0] + hex[0], 16) / 255, parseInt(hex[1] + hex[1], 16) / 255, parseInt(hex[2] + hex[2], 16) / 255, 1];
    }
  }
  throw new ToolExecutionError({
    code: ToolErrorCode.INVALID_INPUT,
    message: 'color must be [r,g,b] / [r,g,b,a] (0–1), a hex string (#ff8800), or a name (red, orange, …).',
  });
}

// ── section ───────────────────────────────────────────────────────────────

export const viewerSetSection: Tool = {
  name: 'viewer_set_section', title: 'Set section plane', annotations: VIEWER_DISPLAY,
  description: 'Apply a section plane to the viewer.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      axis: { type: 'string', enum: ['x', 'y', 'z'] },
      position: { type: 'number' },
      flipped: { type: 'boolean', default: false },
      enabled: { type: 'boolean', default: true },
    },
    required: ['axis', 'position'],
    additionalProperties: false,
  },
  async handler(input, ctx) {
    const viewer = requireViewer(ctx);
    if (!viewer.isOpen()) throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'Viewer is not open.' });
    const hidden = hiddenViewerAnswer(ctx);
    if (hidden) return hidden;
    await viewer.sendCommand('section', {
      section: { axis: input.axis, position: input.position, flipped: input.flipped ?? false, enabled: input.enabled ?? true },
    });
    return okResult(`Section ${input.axis} = ${(input.position as number).toFixed(2)}.`, {});
  },
};

export const viewerClearSection: Tool = {
  name: 'viewer_clear_section', title: 'Clear section plane', annotations: VIEWER_DISPLAY,
  description: 'Remove the active section plane.',
  scope: 'read',
  inputSchema: { type: 'object', additionalProperties: false },
  async handler(_input, ctx) {
    const viewer = requireViewer(ctx);
    if (!viewer.isOpen()) throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'Viewer is not open.' });
    const hidden = hiddenViewerAnswer(ctx);
    if (hidden) return hidden;
    await viewer.sendCommand('clearSection');
    return okResult('Section cleared.', {});
  },
};

// ── color helpers ─────────────────────────────────────────────────────────

export const viewerColorByStorey: Tool = {
  name: 'viewer_color_by_storey', title: 'Color by storey', annotations: VIEWER_DISPLAY,
  description: 'Apply a default per-storey color overlay (built-in viewer preset).',
  scope: 'read',
  inputSchema: { type: 'object', additionalProperties: false },
  async handler(_input, ctx) {
    const viewer = requireViewer(ctx);
    if (!viewer.isOpen()) throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'Viewer is not open.' });
    const hidden = hiddenViewerAnswer(ctx);
    if (hidden) return hidden;
    await viewer.sendCommand('colorByStorey');
    return okResult('Colored by storey.', {});
  },
};

const PALETTE: [number, number, number, number][] = [
  [0.20, 0.40, 1.00, 1], [1.00, 0.60, 0.10, 1], [0.20, 0.80, 0.20, 1],
  [0.95, 0.20, 0.30, 1], [0.60, 0.20, 0.80, 1], [0.10, 0.70, 0.70, 1],
  [0.95, 0.85, 0.10, 1], [0.50, 0.50, 0.50, 1], [0.85, 0.40, 0.65, 1],
];

export const viewerColorByProperty: Tool = {
  name: 'viewer_color_by_property', title: 'Color by property', annotations: VIEWER_DISPLAY,
  description: 'Color a type set by the value of a property — distinct color per unique value, plus a "missing" group. Returns the legend so the agent can describe what colors mean.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      type: { type: 'string' },
      pset: { type: 'string' },
      property: { type: 'string' },
      missing_color: { description: 'Color for entities that lack the property.', default: 'gray' },
    },
    required: ['type', 'pset', 'property'],
    additionalProperties: false,
  },
  handler(input, ctx) {
    const viewer = requireViewer(ctx);
    if (!viewer.isOpen()) throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: 'Viewer is not open.' });
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const buckets = new Map<string, EntityRef[]>();
    for (const e of m.bim.query().byType(input.type as string).toArray()) {
      const v = m.bim.property(e.ref, input.pset as string, input.property as string);
      const key = v == null ? '__missing__' : String(v);
      const list = buckets.get(key) ?? [];
      list.push(e.ref);
      buckets.set(key, list);
    }
    const legend: Array<{ value: string; count: number; color: [number, number, number, number] }> = [];
    let i = 0;
    m.bim.viewer.resetColors();
    for (const [value, refs] of buckets) {
      const color = value === '__missing__' ? parseColor(input.missing_color ?? 'gray') : PALETTE[i++ % PALETTE.length];
      m.bim.viewer.colorizeRgba(refs, color);
      legend.push({ value, count: refs.length, color });
    }
    return okResult(
      `Colored ${input.type} by ${input.pset}.${input.property} — ${legend.length} bucket(s).`,
      { legend },
    );
  },
};
