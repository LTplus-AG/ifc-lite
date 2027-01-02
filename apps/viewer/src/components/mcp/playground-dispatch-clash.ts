/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { assertParsedEntities, getModelNotEvaluated, type IfcDataStore } from '@ifc-lite/parser';
import { writeBCF } from '@ifc-lite/bcf';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { renderFrameWorldOffset } from '@ifc-lite/geometry/world-frame';
import {
  createClashEngine,
  disciplineMatrixRules,
  groupClashes,
  type Clash,
  type ClashMode,
  type ClashResult,
  type ClashRule,
  type GroupOptions,
} from '@ifc-lite/clash';
import { elementsFromStep } from '@ifc-lite/clash/step';
import { createBCFFromClashResult } from '@ifc-lite/clash/bcf';
import { playgroundFiles } from './playground-files';
import {
  coerceFilename,
  type LoadedPlaygroundModel,
  type ToolImpl,
} from './playground-dispatch-types';

const CLASH_DISPLAY_CAP = 50;
const CLASH_MAX_CANDIDATE_PAIRS = 5_000_000;

export interface ClashMeshes {
  meshes: MeshData[];
  coordinateInfo: CoordinateInfo | undefined;
  store: IfcDataStore;
}

function clashCapNote(result: ClashResult): string {
  if (!result.truncated) return '';
  return ` Note: the ${CLASH_MAX_CANDIDATE_PAIRS.toLocaleString()}-candidate-pair guardrail was hit`
    + ` (${result.truncated.droppedPairs.toLocaleString()} pairs not evaluated) — totals are a lower bound.`;
}

/**
 * Top clashes by signed distance (deepest penetration / smallest gap first),
 * capped for display. Exported for direct unit testing.
 */
export function topClashRows(clashes: Clash[], cap: number): {
  rows: Record<string, unknown>[];
  truncated: { shown: number; dropped: number; total: number } | null;
} {
  const sorted = [...clashes].sort((x, y) => x.distance - y.distance);
  const shown = sorted.slice(0, cap);
  const rows = shown.map((c) => ({
    id: c.id,
    rule: c.rule,
    status: c.status,
    severity: c.severity,
    distance: c.distance,
    distanceKind: c.distanceKind,
    point: c.point,
    a: { key: c.a.key, ref: c.a.ref, tag: c.a.tag, name: c.a.name },
    b: { key: c.b.key, ref: c.b.ref, tag: c.b.tag, name: c.b.name },
  }));
  const truncated = sorted.length > cap
    ? { shown: shown.length, dropped: sorted.length - shown.length, total: sorted.length }
    : null;
  return { rows, truncated };
}

function mergeNotEvaluated(
  first: ReturnType<typeof getModelNotEvaluated>,
  second: ReturnType<typeof getModelNotEvaluated>,
): ReturnType<typeof getModelNotEvaluated> {
  if (second.length === 0) return first;
  if (first.length === 0) return second;
  const byId = new Map<number | null, Set<string>>();
  for (const entry of [...first, ...second]) {
    let reasons = byId.get(entry.expressId);
    if (!reasons) byId.set(entry.expressId, reasons = new Set());
    reasons.add(entry.reason);
  }
  return Array.from(byId, ([expressId, reasons]) => ({
    expressId,
    reason: [...reasons].join(' '),
  }));
}

export function createClashTools(
  meshForClash: (m: LoadedPlaygroundModel, signal?: AbortSignal) => Promise<ClashMeshes>,
): {
  clashTools: Record<string, ToolImpl>;
  invalidateClashCache: (m: LoadedPlaygroundModel) => void;
} {
  const lastClashResult = new WeakMap<LoadedPlaygroundModel, { result: ClashResult; coordinateInfo: CoordinateInfo | undefined }>();

  async function runClashRules(
    m: LoadedPlaygroundModel,
    rules: ClashRule[],
    signal?: AbortSignal,
  ): Promise<ClashResult> {
    assertParsedEntities(m.store, 'check');
    const { meshes, coordinateInfo, store } = await meshForClash(m, signal);
    if (store !== m.store) assertParsedEntities(store, 'check');
    const { elements, exclusions } = elementsFromStep({ store, meshes, modelId: m.id });
    const engine = createClashEngine({ backend: 'ts' });
    const rawResult = await engine.run(elements, rules, {
      exclusions,
      maxCandidatePairs: CLASH_MAX_CANDIDATE_PAIRS,
      signal,
    });
    const baseNotEvaluated = getModelNotEvaluated(m.store);
    const notEvaluated = store === m.store
      ? baseNotEvaluated
      : mergeNotEvaluated(baseNotEvaluated, getModelNotEvaluated(store));
    const result: ClashResult = notEvaluated.length > 0 ? { ...rawResult, notEvaluated } : rawResult;
    lastClashResult.set(m, { result, coordinateInfo });
    return result;
  }

  const clashTools: Record<string, ToolImpl> = {
    async clash_check(m, args, ctx) {
      const a = (args.a as string | undefined) ?? '*';
      const b = args.b as string | undefined;
      const mode = (args.mode as ClashMode | undefined) ?? 'hard';
      const tolerance = args.tolerance as number | undefined;
      const clearance = args.clearance as number | undefined;
      const label = b ? `${a} vs ${b}` : a === '*' ? 'all elements (self-clash)' : `${a} (self-clash)`;

      const rule: ClashRule = {
        id: 'clash_check',
        name: label,
        a,
        ...(b != null ? { b } : {}),
        mode,
        ...(tolerance != null ? { tolerance } : {}),
        ...(clearance != null ? { clearance } : {}),
      };

      const result = await runClashRules(m, [rule], ctx.signal);
      const { rows, truncated } = topClashRows(result.clashes, CLASH_DISPLAY_CAP);
      const capNote = truncated
        ? ` Showing top ${truncated.shown} by penetration depth; ${truncated.dropped} more not shown.`
        : '';
      const incompleteNote = result.notEvaluated?.length
        ? ` Could not be checked completely: ${result.notEvaluated.map((e) => e.reason).join(' ')}`
        : '';
      return {
        text: `Found ${result.summary.total} clash(es) for ${label} (mode=${mode}).${capNote}${clashCapNote(result)}${incompleteNote}`,
        structured: {
          summary: result.summary,
          settings: { a, b: b ?? null, mode, tolerance: tolerance ?? null, clearance: clearance ?? null },
          engineSettings: result.settings,
          truncated: result.truncated ?? null,
          clashes: rows,
          clashesTruncated: truncated,
          ...(result.notEvaluated ? { notEvaluated: result.notEvaluated } : {}),
        },
      };
    },

    async clash_matrix(m, args, ctx) {
      const mode = (args.mode as ClashMode | undefined) ?? 'hard';
      const clearance = args.clearance as number | undefined;
      const rules = disciplineMatrixRules(mode, clearance);

      const result = await runClashRules(m, rules, ctx.signal);
      const { rows, truncated } = topClashRows(result.clashes, CLASH_DISPLAY_CAP);
      const capNote = truncated
        ? ` Sampling top ${truncated.shown} by penetration depth; ${truncated.dropped} more not shown.`
        : '';
      const incompleteNote = result.notEvaluated?.length
        ? ` Could not be checked completely: ${result.notEvaluated.map((e) => e.reason).join(' ')}`
        : '';
      return {
        text: `Discipline matrix (mode=${mode}, ${rules.length} rules): ${result.summary.total} clash(es).${capNote}${clashCapNote(result)}${incompleteNote}`,
        structured: {
          mode,
          ruleCount: rules.length,
          byRule: result.summary.byRule,
          bySeverity: result.summary.bySeverity,
          byTypePair: result.summary.byTypePair,
          summary: result.summary,
          engineSettings: result.settings,
          truncated: result.truncated ?? null,
          sampleClashes: rows,
          sampleTruncated: truncated,
          ...(result.notEvaluated ? { notEvaluated: result.notEvaluated } : {}),
        },
      };
    },

    async clash_bcf_export(m, args, ctx) {
      const groupBy = (args.group_by as GroupOptions['by'] | undefined) ?? 'cluster';
      const epsilon = args.cluster_epsilon as number | undefined;
      const status = args.status as string | undefined;
      const maxTopics = args.max_topics as number | undefined;

      const cached = lastClashResult.get(m);
      const result = cached?.result
        ?? await runClashRules(m, [{ id: 'clash_check', name: 'all elements (self-clash)', a: '*', mode: 'hard' }], ctx.signal);
      const coordinateInfo = lastClashResult.get(m)?.coordinateInfo;
      const incompleteNote = result.notEvaluated?.length
        ? ` Could not be checked completely: ${result.notEvaluated.map((e) => e.reason).join(' ')}`
        : '';
      if (result.summary.total === 0) {
        if (result.notEvaluated?.length) {
          return {
            text: `0 clashes found to export, but the model could not be checked completely: ${result.notEvaluated.map((e) => e.reason).join(' ')}`,
            structured: { topics: 0, clashes: 0, notEvaluated: result.notEvaluated },
          };
        }
        return {
          text: 'No clashes to export — the last clash run found 0. Run clash_check first (omit a and b for every element vs every other).',
          structured: { topics: 0, clashes: 0 },
        };
      }

      const groups = groupClashes(result, { by: groupBy, ...(epsilon != null ? { epsilon } : {}) });
      const project = await createBCFFromClashResult(result, groups, {
        author: 'clash@ifc-lite',
        projectName: 'Clash report',
        modelNameOf: (id) => (id === m.id ? m.name : id),
        worldOffset: renderFrameWorldOffset(coordinateInfo),
        ...(status ? { status } : {}),
        ...(maxTopics != null ? { maxTopics } : {}),
      });

      const filename = coerceFilename(args.file_path as string | undefined, 'bcf', 'clashes');
      const blob = await writeBCF(project);
      const file = playgroundFiles.add({
        filename,
        mimeType: 'application/zip',
        size: blob.size,
        blob,
        source: 'clash_bcf_export',
        description: `${project.topics.size} clash topic(s), grouped by ${groupBy}`,
      });
      return {
        text: `Bundled ${filename}: ${project.topics.size} BCF topic(s) from ${result.summary.total} clash(es), grouped by ${groupBy}`
          + ` — each with a framed viewpoint + clashing components + severity/distance metadata. (Snapshots omitted: the inline viewer can't capture frames headlessly.)${incompleteNote}`,
        structured: {
          fileId: file.id,
          filename,
          bytes: blob.size,
          topics: project.topics.size,
          groupBy,
          clashes: result.summary.total,
          ...(result.notEvaluated?.length ? { notEvaluated: result.notEvaluated } : {}),
        },
        download: { fileId: file.id, filename, mimeType: 'application/zip', size: blob.size, label: 'Get .bcf' },
      };
    },
  };

  return {
    clashTools,
    invalidateClashCache: (m) => {
      lastClashResult.delete(m);
    },
  };
}
