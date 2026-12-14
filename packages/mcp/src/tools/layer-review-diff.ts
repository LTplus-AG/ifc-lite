/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Read-only layer diff and three-way merge preview tools.
 */

import { initDiff } from '@ifc-lite/diff';
import { computeStackHash, readProvenance, type IfcxFile } from '@ifc-lite/ifcx';
import { diffStackStates, extractStackState, planThreeWayMerge } from '@ifc-lite/merge';
import type { MergePlan } from '@ifc-lite/merge';
import type { Tool } from './types.js';
import type { ToolContext } from '../context.js';
import { okResult, fmtCount } from './util.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import {
  getLayerWorkspace,
  refLayerFiles,
  resolveAncestorFiles,
  resolveAncestorFilesAnyRef,
} from './layer-store.js';
import type { LayerWorkspace } from './layer-store.js';
import { visibleDraftIds } from './layer-access.js';
import { publishDraftFile } from './layer.js';
import { READ_ONLY } from './annotations.js';

interface ResolvedCandidate {
  /** Files composing the candidate's full state (base + delta). */
  stateFiles: IfcxFile[];
  /** The candidate's base stack, for ancestor/diff defaults. */
  baseFiles: IfcxFile[];
  /** The single delta layer (publish preview for drafts). */
  candidateFile: IfcxFile;
  /**
   * False when the candidate DECLARES a base that could not be
   * reconstructed — previews then run against an empty ancestor and
   * misreport every candidate op as new. Surfaced so agents never act on
   * such a preview as if it were exact.
   */
  baseResolved: boolean;
}

/** Resolve a draft id or layer id into state/base/delta files. */
function resolveCandidate(ws: LayerWorkspace, id: string, ctx: ToolContext, into?: string): ResolvedCandidate {
  const draft = ws.drafts.get(id);
  if (draft) {
    // Publish preview: `publishLayer` is pure w.r.t. the draft.
    const preview = publishDraftFile(draft, ctx).file;
    return {
      stateFiles: [...draft.baseFiles, preview],
      baseFiles: draft.baseFiles,
      candidateFile: preview,
      baseResolved: true,
    };
  }
  const layer = ws.layers.get(id);
  if (layer) {
    const base = readProvenance(layer)?.base ?? null;
    // With an explicit ref, resolve against it; otherwise search every
    // ref — an empty ref list could never reconstruct a stack-hash base
    // and the diff would misreport the whole layer as newly added.
    const baseFiles =
      into !== undefined
        ? resolveAncestorFiles(ws, base, ws.refs.get(into) ?? [])
        : resolveAncestorFilesAnyRef(ws, base);
    const baseResolved =
      base === null ||
      baseFiles.length > 0 ||
      (base.kind === 'stack' && base.id === computeStackHash([]));
    return { stateFiles: [...baseFiles, layer], baseFiles, candidateFile: layer, baseResolved };
  }
  // Published layers carry no owner (immutable, workspace-shared); drafts
  // do, so only the caller's own / unowned draft ids may be enumerated.
  throw new ToolExecutionError({
    code: ToolErrorCode.ENTITY_NOT_FOUND,
    message: `'${id}' is neither an open draft nor a published layer.`,
    details: { drafts: visibleDraftIds(ws, ctx.session?.principal), layers: Array.from(ws.layers.keys()) },
  });
}

/** Resolve the `against` side of a diff: ref name, layer id, or draft id. */
function resolveStateFiles(ws: LayerWorkspace, id: string, ctx: ToolContext): IfcxFile[] {
  if (ws.refs.has(id)) return refLayerFiles(ws, id);
  return resolveCandidate(ws, id, ctx).stateFiles;
}

function planMerge(
  ws: LayerWorkspace,
  input: Record<string, unknown>,
  ctx: ToolContext,
): { plan: MergePlan; baseResolved: boolean } {
  const into = input.into as string;
  if (!ws.refs.has(into)) {
    throw new ToolExecutionError({
      code: ToolErrorCode.ENTITY_NOT_FOUND,
      message: `Unknown ref '${into}'.`,
      details: { refs: Array.from(ws.refs.keys()) },
    });
  }
  const ours = refLayerFiles(ws, into);
  const candidate = resolveCandidate(ws, input.layer_or_draft as string, ctx, into);
  const plan = planThreeWayMerge({
    ancestor: candidate.baseFiles,
    ours,
    theirs: [...candidate.baseFiles, candidate.candidateFile],
  });
  return { plan, baseResolved: candidate.baseResolved };
}

function conflictsJson(plan: MergePlan): Array<{ kind: string; path: string; componentKey?: string }> {
  return plan.conflicts.map((c) => ({
    kind: c.kind,
    path: c.path,
    ...(c.componentKey !== undefined ? { componentKey: c.componentKey } : {}),
  }));
}

const diffLayer: Tool = {
  name: 'diff_layer', title: 'Diff layer', annotations: READ_ONLY,
  description:
    'Structured diff of a draft or published layer against a ref, layer, or draft ' +
    '(defaults to the candidate\'s own base). Same JSON shape the review UI consumes.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      layer_or_draft: { type: 'string', description: 'Draft id or published layer id.' },
      against: { type: 'string', description: 'Ref name, layer id, or draft id to diff against. Defaults to the candidate\'s base.' },
    },
    required: ['layer_or_draft'],
    additionalProperties: false,
  },
  async handler(input, ctx) {
    await initDiff();
    const ws = getLayerWorkspace(ctx.session?.id);
    const candidate = resolveCandidate(ws, input.layer_or_draft as string, ctx);
    const leftFiles = input.against !== undefined
      ? resolveStateFiles(ws, input.against as string, ctx)
      : candidate.baseFiles;
    // Shared with CLI and review UI: deterministically ordered JSON.
    const diff = diffStackStates(extractStackState(leftFiles), extractStackState(candidate.stateFiles));
    return okResult(
      `Diff: +${diff.added.length} / -${diff.deleted.length} / ~${diff.modified.length} entities.`,
      {
        added: diff.added,
        deleted: diff.deleted,
        modified: diff.modified,
        base_resolved: candidate.baseResolved,
      },
    );
  },
};

const dryRunMerge: Tool = {
  name: 'dry_run_merge', title: 'Preview merge', annotations: READ_ONLY,
  description:
    'Preview merging a draft or layer into a ref: MergePlan conflicts and auto-op count. No side effects.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      layer_or_draft: { type: 'string' },
      into: { type: 'string', description: 'Target ref name.' },
    },
    required: ['layer_or_draft', 'into'],
    additionalProperties: false,
  },
  async handler(input, ctx) {
    await initDiff();
    const { plan, baseResolved } = planMerge(getLayerWorkspace(ctx.session?.id), input, ctx);
    return okResult(
      `Merge preview into '${input.into as string}': ${fmtCount(plan.conflicts.length, 'conflict')}, ${plan.autoOps.length} auto op(s).`,
      { conflicts: conflictsJson(plan), auto_op_count: plan.autoOps.length, base_resolved: baseResolved },
    );
  },
};

const listConflicts: Tool = {
  name: 'list_conflicts', title: 'List merge conflicts', annotations: READ_ONLY,
  description: 'Conflict records a merge of the candidate into the ref would produce. No side effects.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      layer_or_draft: { type: 'string' },
      into: { type: 'string', description: 'Target ref name.' },
    },
    required: ['layer_or_draft', 'into'],
    additionalProperties: false,
  },
  async handler(input, ctx) {
    await initDiff();
    const { plan, baseResolved } = planMerge(getLayerWorkspace(ctx.session?.id), input, ctx);
    return okResult(`${fmtCount(plan.conflicts.length, 'conflict')}.`, {
      conflicts: conflictsJson(plan),
      base_resolved: baseResolved,
    });
  },
};

export const layerReviewDiffTools: Tool[] = [
  diffLayer,
  dryRunMerge,
  listConflicts,
];
