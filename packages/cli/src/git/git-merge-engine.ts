/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Core three-way merge engine for `.ifc` STEP files in Git:
 *
 * 1. Validates inputs, size/entity limits, schema compatibility, and length units.
 * 2. Aligns entity identities across `base`, `ours`, and `theirs` by GlobalId
 *    and content via `@ifc-lite/diff` (`diffModels` + `identityMapFromContentMatches`).
 * 3. Plans the three-way merge at component/attribute/property/hierarchy
 *    granularity via `@ifc-lite/merge` (`planFromStates`).
 * 4. Materializes the merged STEP file cleanly, renumbering IDs `#1..#N`.
 * 5. Reports conflicts clearly and returns Git-understood exit codes (`0` clean,
 *    `1` conflict).
 */

import {
  diffModels,
  identityMapFromContentMatches,
  initDiff,
  type DiffScope,
  type EntityFingerprint,
} from '@ifc-lite/diff';
import {
  planFromStates,
  type ComponentSnapshot,
  type MergeConflict,
  type MergeConflictKind,
  type MergePlanStats,
} from '@ifc-lite/merge';
import { extractLengthUnitScale } from '@ifc-lite/parser';
import { buildFileFingerprints, type DiffRef } from '../commands/diff-engine.js';
import { resolveGeometryScope } from '../commands/diff-geometry.js';
import { attachStepGeometryFallback } from './element-details.js';
import {
  DEFAULT_MAX_GIT_ENTITIES,
  DEFAULT_MAX_GIT_IFC_BYTES,
  GitIfcInputError,
  parseGitStepBytes,
  readBoundedIfcBytes,
  sanitizeTerminalText,
  type LoadedGitStepModel,
} from './errors.js';
import { buildStyledItemIndex, renumberRecordsSequential, type MutableStepRecord } from './step-graph.js';
import { applyStepMergePlan, type MergeResolveStrategy } from './step-merge-apply.js';
import {
  escalateReferentialConflicts,
  insertShadowAwareTombstones,
  theirsDeletionWarning,
} from './step-merge-conflicts.js';
import { assertSameUnits } from './step-merge-contexts.js';
import { planExtraRelationsAndGeoref } from './step-merge-extra-rels.js';
import { buildMergeModelContext, type MergeModelContext } from './step-merge-state.js';
import { formatComponentKeyForDisplay } from './step-merge-state-relations.js';

export interface GitMergeInput {
  readonly basePath: string;
  readonly oursPath: string;
  readonly theirsPath: string;
  readonly displayPath?: string;
  readonly resolve?: MergeResolveStrategy;
  readonly geometry?: boolean;
  readonly maxBytes?: number;
  readonly maxEntities?: number;
}

export interface GitMergeConflictReport {
  readonly kind: MergeConflictKind;
  readonly globalId: string;
  readonly ifcType: string;
  readonly name?: string;
  readonly componentKey?: string;
  readonly base?: string;
  readonly ours?: string;
  readonly theirs?: string;
  readonly subtree?: readonly string[];
}

export interface GitMergeContentAlignment {
  readonly side: 'ours' | 'theirs';
  readonly baseGlobalId: string;
  readonly sideGlobalId: string;
  readonly reason: string;
}

export interface GitMergeResult {
  readonly status: 'clean' | 'conflict';
  /** Exit code Git understands: `0` = clean merge, `1` = unresolved conflicts. */
  readonly exitCode: 0 | 1;
  readonly path: string;
  readonly mergedStep: string;
  /** Output encoding to use when writing `mergedStep` back to disk. */
  readonly encoding: 'utf-8' | 'latin1';
  readonly entityCount: number;
  readonly stats: MergePlanStats;
  readonly conflicts: readonly GitMergeConflictReport[];
  readonly contentAlignments: readonly GitMergeContentAlignment[];
  readonly warnings: readonly string[];
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function renumberWholeModel(model: LoadedGitStepModel): { text: string; entityCount: number } {
  const records: MutableStepRecord[] = [];
  for (const rec of model.parsed.instances.values()) {
    records.push({ id: rec.id, type: rec.type, body: rec.body });
  }
  const renumbered = renumberRecordsSequential(model.parsed.header, records);
  return { text: renumbered.text, entityCount: records.length };
}

function assertCompatibleModels(
  base: LoadedGitStepModel,
  ours: LoadedGitStepModel,
  theirs: LoadedGitStepModel,
): void {
  const bSchema = base.store.schemaVersion;
  const oSchema = ours.store.schemaVersion;
  const tSchema = theirs.store.schemaVersion;
  if (bSchema !== oSchema || oSchema !== tSchema) {
    throw new GitIfcInputError(
      'schema-mismatch',
      `Cannot three-way merge across different IFC schemas (base=${bSchema}, ours=${oSchema}, theirs=${tSchema}). Convert to one schema before merging.`,
    );
  }

  const bUnit = extractLengthUnitScale(base.store.source, base.store.entityIndex);
  const oUnit = extractLengthUnitScale(ours.store.source, ours.store.entityIndex);
  const tUnit = extractLengthUnitScale(theirs.store.source, theirs.store.entityIndex);
  const differs = (x: number, y: number) => Math.abs(x - y) / Math.max(Math.abs(x), Math.abs(y), 1e-12) > 1e-6;
  if (differs(bUnit, oUnit) || differs(oUnit, tUnit)) {
    throw new GitIfcInputError(
      'unit-mismatch',
      `Cannot three-way merge models with different project length units (base=${bUnit}m, ours=${oUnit}m, theirs=${tUnit}m). Normalize units before merging.`,
    );
  }
}

function resolveCanonicalKeyMap(
  sideLabel: 'ours' | 'theirs',
  baseFp: readonly EntityFingerprint<DiffRef>[],
  sideFp: readonly EntityFingerprint<DiffRef>[],
  scope: DiffScope,
  alignments: GitMergeContentAlignment[],
  warnings: string[],
): Map<number, string> {
  const diff = diffModels(baseFp, sideFp, {
    scope,
    matchUnpairedByContent: true,
  });

  const headToBase = new Map<string, string>();
  for (const entry of identityMapFromContentMatches(diff.contentMatches)) {
    headToBase.set(entry.here, entry.base);
    alignments.push({
      side: sideLabel,
      baseGlobalId: entry.base,
      sideGlobalId: entry.here,
      reason: entry.reason,
    });
  }
  for (const match of diff.contentMatches ?? []) {
    if (match.kind === 'ambiguous') {
      warnings.push(
        `${sideLabel}: ${match.base.length} base vs ${match.head.length} ${sideLabel} elements matched ambiguously by content and were kept separate.`,
      );
    }
  }

  const byExpressId = new Map<number, string>();
  for (const fp of sideFp) {
    byExpressId.set(fp.ref, headToBase.get(fp.key) ?? fp.key);
  }
  return byExpressId;
}

function summarizeSnapshot(snapshot: ComponentSnapshot | undefined): string | undefined {
  if (!snapshot) return undefined;
  const attrs = snapshot.attributes;
  if (typeof attrs.display === 'string') return attrs.display;
  if (typeof attrs.value === 'string') return attrs.value;
  if (typeof attrs.token === 'string') return attrs.token;
  if (typeof attrs.typeKey === 'string') return attrs.typeKey;
  if (typeof attrs.label === 'string') return attrs.label;
  if (typeof attrs.target === 'string') return attrs.target;
  if (typeof attrs.hash === 'string') return attrs.hash.slice(0, 19);
  return snapshot.hash;
}

function buildConflictReports(
  conflicts: readonly MergeConflict[],
  baseCtx: MergeModelContext,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
): GitMergeConflictReport[] {
  return conflicts
    .map((conflict): GitMergeConflictReport => {
      const meta =
        oursCtx.metaByKey.get(conflict.path) ??
        theirsCtx.metaByKey.get(conflict.path) ??
        baseCtx.metaByKey.get(conflict.path);
      return {
        kind: conflict.kind,
        globalId: conflict.path,
        ifcType: meta?.ifcType ?? 'IfcObjectDefinition',
        name: meta?.name,
        componentKey: formatComponentKeyForDisplay(conflict.componentKey),
        base: summarizeSnapshot(conflict.base),
        ours: summarizeSnapshot(conflict.ours),
        theirs: summarizeSnapshot(conflict.theirs),
        subtree: conflict.subtree,
      };
    })
    .sort(
      (a, b) =>
        a.globalId.localeCompare(b.globalId) ||
        (a.componentKey ?? '').localeCompare(b.componentKey ?? ''),
    );
}

/** Run a semantic three-way merge over `base`, `ours`, and `theirs` STEP files. */
export async function runGitMerge(input: GitMergeInput): Promise<GitMergeResult> {
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_GIT_IFC_BYTES;
  const maxEntities = input.maxEntities ?? DEFAULT_MAX_GIT_ENTITIES;
  const displayPath = input.displayPath ?? input.oursPath;

  const baseBytes = await readBoundedIfcBytes(input.basePath, 'base (%O)', maxBytes);
  const oursBytes = await readBoundedIfcBytes(input.oursPath, 'ours (%A)', maxBytes);
  const theirsBytes = await readBoundedIfcBytes(input.theirsPath, 'theirs (%B)', maxBytes);

  const base = await parseGitStepBytes(baseBytes, 'base (%O)', maxEntities);
  const ours = await parseGitStepBytes(oursBytes, 'ours (%A)', maxEntities);
  const theirs = await parseGitStepBytes(theirsBytes, 'theirs (%B)', maxEntities);
  assertCompatibleModels(base, ours, theirs);

  // Fast paths when two sides are byte-identical (still renumbered cleanly).
  if (bytesEqual(oursBytes, theirsBytes) || bytesEqual(baseBytes, theirsBytes)) {
    const out = renumberWholeModel(ours);
    return {
      status: 'clean',
      exitCode: 0,
      path: displayPath,
      mergedStep: out.text,
      encoding: ours.encoding === 'latin1' ? 'latin1' : 'utf-8',
      entityCount: out.entityCount,
      stats: { touched: 0, autoMerged: 0, conflicting: 0 },
      conflicts: [],
      contentAlignments: [],
      warnings: [],
    };
  }
  if (bytesEqual(baseBytes, oursBytes)) {
    const out = renumberWholeModel(theirs);
    return {
      status: 'clean',
      exitCode: 0,
      path: displayPath,
      mergedStep: out.text,
      encoding: theirs.encoding === 'latin1' ? 'latin1' : 'utf-8',
      entityCount: out.entityCount,
      stats: { touched: 0, autoMerged: 0, conflicting: 0 },
      conflicts: [],
      contentAlignments: [],
      warnings: [],
    };
  }

  // Past the fast paths, values of both sides end up in one file.
  if (
    (ours.encoding === 'utf-8' && theirs.encoding === 'latin1') ||
    (ours.encoding === 'latin1' && theirs.encoding === 'utf-8')
  ) {
    throw new GitIfcInputError(
      'encoding-mismatch',
      `Cannot three-way merge models with different text encodings (ours=${ours.encoding}, theirs=${theirs.encoding}). Convert both branches to UTF-8 or STEP \\X2\\ escapes before merging.`,
    );
  }
  const outputEncoding: 'utf-8' | 'latin1' = ours.encoding === 'latin1' || theirs.encoding === 'latin1' ? 'latin1' : 'utf-8';
  assertSameUnits(base.parsed, ours.parsed, theirs.parsed);

  await initDiff();
  const baseFp = buildFileFingerprints(base.store);
  const oursFp = buildFileFingerprints(ours.store);
  const theirsFp = buildFileFingerprints(theirs.store);

  const warnings: string[] = [];
  let diffScope: DiffScope = 'data';
  if (input.geometry !== false) {
    const scopeOurs = await resolveGeometryScope(true, base.bytes, ours.bytes, baseFp, oursFp, () => {});
    const scopeTheirs = scopeOurs === 'both'
      ? await resolveGeometryScope(true, base.bytes, theirs.bytes, baseFp, theirsFp, () => {})
      : 'data';
    if (scopeOurs === 'both' && scopeTheirs === 'both') {
      diffScope = 'both';
    } else {
      attachStepGeometryFallback(baseFp, base.parsed, buildStyledItemIndex(base.parsed));
      attachStepGeometryFallback(oursFp, ours.parsed, buildStyledItemIndex(ours.parsed));
      attachStepGeometryFallback(theirsFp, theirs.parsed, buildStyledItemIndex(theirs.parsed));
      diffScope = 'both';
    }
  }

  const contentAlignments: GitMergeContentAlignment[] = [];
  const baseKeyMap = new Map<number, string>(baseFp.map((fp) => [fp.ref, fp.key]));
  const oursKeyMap = resolveCanonicalKeyMap('ours', baseFp, oursFp, diffScope, contentAlignments, warnings);
  const theirsKeyMap = resolveCanonicalKeyMap('theirs', baseFp, theirsFp, diffScope, contentAlignments, warnings);

  const baseCtx = buildMergeModelContext(base, baseKeyMap);
  const oursCtx = buildMergeModelContext(ours, oursKeyMap);
  const theirsCtx = buildMergeModelContext(theirs, theirsKeyMap);

  insertShadowAwareTombstones(baseCtx, oursCtx);
  insertShadowAwareTombstones(baseCtx, theirsCtx);

  const rawPlan = planFromStates(baseCtx.state, oursCtx.state, theirsCtx.state);
  const { plan: escalatedPlan, blockedAutoPaths } = escalateReferentialConflicts(baseCtx, oursCtx, theirsCtx, rawPlan);
  const extraPlan = planExtraRelationsAndGeoref(baseCtx, oursCtx, theirsCtx, escalatedPlan);
  const plan = {
    autoOps: escalatedPlan.autoOps,
    conflicts: [...escalatedPlan.conflicts, ...extraPlan.conflicts],
    stats: {
      touched: escalatedPlan.stats.touched + extraPlan.takenCount + extraPlan.conflicts.length,
      autoMerged: escalatedPlan.stats.autoMerged + extraPlan.takenCount,
      conflicting: escalatedPlan.conflicts.length + extraPlan.conflicts.length,
    },
  };
  if (input.resolve === 'theirs') {
    for (const conflict of plan.conflicts) {
      if (conflict.kind !== 'modify-vs-delete') continue;
      const warning = theirsDeletionWarning(conflict, oursCtx, theirsCtx);
      if (warning !== undefined) warnings.push(warning);
    }
  }
  const materialized = applyStepMergePlan(oursCtx, theirsCtx, plan, input.resolve, { blockedAutoPaths, extraPlan });
  // `--resolve theirs` cannot re-attach these records, so they stay reported.
  const unresolved = plan.conflicts.filter((conflict) =>
    input.resolve === undefined ||
    (input.resolve === 'theirs' && (
      extraPlan.loose.manualKeys.has(conflict.componentKey ?? '') ||
      extraPlan.manualRelKeys.has(conflict.componentKey ?? '')
    )));
  const conflicts = buildConflictReports(unresolved, baseCtx, oursCtx, theirsCtx);

  return {
    status: conflicts.length > 0 ? 'conflict' : 'clean',
    exitCode: conflicts.length > 0 ? 1 : 0,
    path: displayPath,
    mergedStep: materialized.text,
    encoding: outputEncoding,
    entityCount: materialized.entityCount,
    stats: plan.stats,
    conflicts,
    contentAlignments,
    warnings,
  };
}

/** Format human-readable conflict details for stderr when Git pauses a merge. */
export function formatGitMergeConflicts(result: GitMergeResult): string {
  const s = sanitizeTerminalText;
  const lines: string[] = [];
  lines.push(
    `IFC merge conflict in ${s(result.path)}: ${result.conflicts.length} conflict(s), ` +
      `${result.stats.autoMerged} auto-merged change(s).`,
  );
  for (const conflict of result.conflicts) {
    const namePart = conflict.name ? ` "${s(conflict.name)}"` : '';
    const compPart = conflict.componentKey ? ` [${s(conflict.componentKey)}]` : '';
    lines.push(`  CONFLICT (${conflict.kind}): ${s(conflict.ifcType)} ${s(conflict.globalId)}${namePart}${compPart}`);
    if (conflict.base !== undefined) lines.push(`    base:   ${s(conflict.base)}`);
    if (conflict.ours !== undefined) lines.push(`    ours:   ${s(conflict.ours)}`);
    if (conflict.theirs !== undefined) lines.push(`    theirs: ${s(conflict.theirs)}`);
    if (conflict.subtree && conflict.subtree.length > 0) {
      lines.push(`    affected descendants: ${conflict.subtree.map(s).join(', ')}`);
    }
  }
  lines.push(
    'Non-conflicting edits were applied and conflicting components kept ours so the IFC file remains valid.',
  );
  lines.push(
    'Re-run with `--resolve ours` or `--resolve theirs`, or edit the model and run `git add` to resolve.',
  );
  return lines.join('\n') + '\n';
}
