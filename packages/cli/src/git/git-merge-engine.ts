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

import { readFile } from 'node:fs/promises';
import {
  diffModels,
  identityMapFromContentMatches,
  initDiff,
  type DiffScope,
  type EntityFingerprint,
} from '@ifc-lite/diff';
import {
  planFromStates,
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
import { buildMergeModelContext } from './step-merge-state.js';
import {
  buildConflictReports,
  formatGitMergeConflicts,
  type GitMergeConflictReport,
} from './step-merge-report.js';
import { verifyMergeResult } from './step-merge-verify.js';

export { formatGitMergeConflicts, type GitMergeConflictReport };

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
  /** When true, post-merge verification detected an unexplained drop or broken ref; caller must NOT overwrite output. */
  readonly verificationFailed?: boolean;
}

async function assertNotZippedInput(filePath: string, label: string): Promise<void> {
  let raw: Buffer;
  try {
    raw = await readFile(filePath);
  } catch {
    // swallow-ok: missing or unreadable inputs are reported immediately afterward by loadGitStepModel
    return;
  }
  if (raw.length >= 4 && raw[0] === 0x50 && raw[1] === 0x4b && (raw[2] === 0x03 || raw[2] === 0x05 || raw[2] === 0x07)) {
    throw new GitIfcInputError(
      'invalid-step',
      `${label}: cannot three-way merge zipped .ifczip files in place without losing archive structure or embedded resources; extract the .ifc STEP file before merging.`,
    );
  }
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

/** Run a semantic three-way merge over `base`, `ours`, and `theirs` STEP files. */
export async function runGitMerge(input: GitMergeInput): Promise<GitMergeResult> {
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_GIT_IFC_BYTES;
  const maxEntities = input.maxEntities ?? DEFAULT_MAX_GIT_ENTITIES;
  const displayPath = input.displayPath ?? input.oursPath;

  await assertNotZippedInput(input.basePath, 'base (%O)');
  await assertNotZippedInput(input.oursPath, 'ours (%A)');
  await assertNotZippedInput(input.theirsPath, 'theirs (%B)');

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
  // Its own copy: each side may mesh the base in another frame, see `runGeometryPassPair`.
  const baseForTheirsFp = baseFp.map((fp) => ({ ...fp }));
  const oursFp = buildFileFingerprints(ours.store);
  const theirsFp = buildFileFingerprints(theirs.store);

  const warnings: string[] = [];
  let diffScope: DiffScope = 'data';
  if (input.geometry !== false) {
    const scopeOurs = await resolveGeometryScope(true, base.bytes, ours.bytes, baseFp, oursFp, () => {});
    const scopeTheirs = scopeOurs === 'both'
      ? await resolveGeometryScope(true, base.bytes, theirs.bytes, baseForTheirsFp, theirsFp, () => {})
      : 'data';
    if (scopeOurs !== 'both' || scopeTheirs !== 'both') {
      for (const [fps, { parsed }] of [[baseFp, base], [baseForTheirsFp, base], [oursFp, ours], [theirsFp, theirs]] as const) {
        attachStepGeometryFallback(fps, parsed, buildStyledItemIndex(parsed));
      }
    }
    diffScope = 'both';
  }

  const contentAlignments: GitMergeContentAlignment[] = [];
  const baseKeyMap = new Map<number, string>(baseFp.map((fp) => [fp.ref, fp.key]));
  const oursKeyMap = resolveCanonicalKeyMap('ours', baseFp, oursFp, diffScope, contentAlignments, warnings);
  const theirsKeyMap = resolveCanonicalKeyMap('theirs', baseForTheirsFp, theirsFp, diffScope, contentAlignments, warnings);

  const baseCtx = buildMergeModelContext(base, baseKeyMap);
  const oursCtx = buildMergeModelContext(ours, oursKeyMap);
  const theirsCtx = buildMergeModelContext(theirs, theirsKeyMap);

  for (const [key, meta] of theirsCtx.metaByKey) {
    for (const [relType, parents] of meta.duplicateSpatialRels) {
      warnings.push(`theirs places ${key} in multiple ${relType} parents (${parents.join(', ')}); keeping ${parents[parents.length - 1]}.`);
    }
  }

  insertShadowAwareTombstones(baseCtx, oursCtx);
  insertShadowAwareTombstones(baseCtx, theirsCtx);

  const rawPlan = planFromStates(baseCtx.state, oursCtx.state, theirsCtx.state);
  const { plan: escalatedPlan, blockedAutoPaths, blockedTargets, manualComponentKeys } = escalateReferentialConflicts(
    baseCtx, oursCtx, theirsCtx, rawPlan,
  );
  const extraPlan = planExtraRelationsAndGeoref(baseCtx, oursCtx, theirsCtx, escalatedPlan, blockedTargets);
  // Fix B4: rescue entities referenced by ours's newly-added/edited unindexed relations.
  const filteredAutoOps = extraPlan.rescuedDeleteKeys.size > 0
    ? escalatedPlan.autoOps.filter((op) => !(op.op === 'tombstone-entity' && extraPlan.rescuedDeleteKeys.has(op.path)))
    : escalatedPlan.autoOps;
  const plan = {
    autoOps: filteredAutoOps,
    conflicts: [...escalatedPlan.conflicts, ...extraPlan.conflicts],
    stats: {
      touched: escalatedPlan.stats.touched + extraPlan.takenCount + extraPlan.conflicts.length,
      autoMerged: filteredAutoOps.length + extraPlan.takenCount,
      conflicting: escalatedPlan.conflicts.length + extraPlan.conflicts.length,
    },
  };
  if (input.resolve === 'ours') {
    for (const key of [...blockedAutoPaths].sort()) {
      warnings.push(`omitted theirs addition ${key} under --resolve ours because its parent/host was deleted in ours.`);
    }
    for (const [key, theirsMeta] of theirsCtx.metaByKey) {
      if (oursCtx.metaByKey.has(key) || blockedAutoPaths.has(key) || theirsMeta.duplicateMemberSets.size === 0) continue;
      warnings.push(
        `omitted duplicate-member set(s) [${[...theirsMeta.duplicateMemberSets].sort().join(', ')}] on added ${key} under --resolve ours.`,
      );
    }
  }
  for (const alignment of contentAlignments) {
    if (alignment.side === 'theirs') {
      warnings.push(
        `theirs re-GUIDed ${alignment.baseGlobalId} -> ${alignment.sideGlobalId} (${alignment.reason}); kept ours GlobalId.`,
      );
    }
  }
  if (input.resolve === 'theirs') {
    for (const conflict of plan.conflicts) {
      if (conflict.kind !== 'modify-vs-delete') continue;
      const warning = theirsDeletionWarning(conflict, oursCtx, theirsCtx);
      if (warning !== undefined) warnings.push(warning);
    }
  }
  if (input.resolve !== undefined) {
    for (const notice of extraPlan.unindexedRels.resolutionNotices) {
      if (notice.resolve === input.resolve) warnings.push(notice.message);
    }
  }
  const materialized = applyStepMergePlan(oursCtx, theirsCtx, plan, input.resolve, {
    blockedAutoPaths,
    blockedTargets,
    manualComponentKeys,
    extraPlan,
  });
  // `--resolve theirs` cannot re-attach these records, so they stay reported.
  const unresolved = plan.conflicts.filter((conflict) =>
    input.resolve === undefined ||
    (input.resolve === 'theirs' && (
      extraPlan.loose.manualKeys.has(conflict.componentKey ?? '') ||
      extraPlan.manualRelKeys.has(conflict.componentKey ?? '') ||
      manualComponentKeys.has(`${conflict.path}\0${conflict.componentKey ?? ''}`)
    )));
  const conflicts = buildConflictReports(unresolved, baseCtx, oursCtx, theirsCtx);
  const resolvedReports = input.resolve !== undefined
    ? buildConflictReports(plan.conflicts.filter((c) => !unresolved.includes(c)), baseCtx, oursCtx, theirsCtx)
    : [];

  // Independent post-merge invariant check: re-parse the emitted STEP and verify
  // record-by-record / attribute-by-attribute that zero edits were silently lost
  // and zero references/features were orphaned. Fails closed without writing.
  const oursGuidAliases = new Map<string, string>();
  const theirsGuidAliases = new Map<string, string>();
  for (const a of contentAlignments) {
    if (a.side === 'ours') oursGuidAliases.set(a.sideGlobalId, a.baseGlobalId);
    else theirsGuidAliases.set(a.sideGlobalId, a.baseGlobalId);
  }
  const violations = verifyMergeResult({
    base: base.parsed, ours: ours.parsed, theirs: theirs.parsed, mergedStep: materialized.text,
    conflicts, resolvedConflicts: resolvedReports, resolve: input.resolve, warnings, oursGuidAliases, theirsGuidAliases,
  });
  if (violations.length > 0) {
    const verifyConflicts: GitMergeConflictReport[] = violations.map((v) => ({
      kind: 'concurrent-edit',
      globalId: v.entityKey,
      ifcType: oursCtx.metaByKey.get(v.entityKey)?.ifcType ?? theirsCtx.metaByKey.get(v.entityKey)?.ifcType ?? 'IfcObjectDefinition',
      componentKey: `verification:${v.code}`,
      theirs: v.detail,
    }));
    return {
      status: 'conflict', exitCode: 1, path: displayPath, mergedStep: '', encoding: outputEncoding,
      entityCount: materialized.entityCount,
      stats: { ...plan.stats, conflicting: conflicts.length + verifyConflicts.length },
      conflicts: [...conflicts, ...verifyConflicts], contentAlignments, warnings, verificationFailed: true,
    };
  }

  return {
    status: conflicts.length > 0 ? 'conflict' : 'clean', exitCode: conflicts.length > 0 ? 1 : 0,
    path: displayPath, mergedStep: materialized.text, encoding: outputEncoding,
    entityCount: materialized.entityCount, stats: plan.stats, conflicts, contentAlignments, warnings,
  };
}
