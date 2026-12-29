/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Core engine for `ifc-lite git-diff`: element-level semantic diffs (attributes,
 * properties, quantities, materials, type/classification/container links, and
 * geometry) backed by `@ifc-lite/diff`, designed for Git's external diff driver
 * interface as well as direct two-file invocation.
 */

import { diffModels, initDiff, type DiffCounts, type DiffScope, type EntityFingerprint } from '@ifc-lite/diff';
import { spatialContainerPath, type IfcDataStore } from '@ifc-lite/parser';
import { buildFileFingerprints, type DiffRef } from '../commands/diff-engine.js';
import { resolveGeometryScope } from '../commands/diff-geometry.js';
import { projectUnitsByEntity } from '../commands/diff-project-units.js';
import { comparableEntities, type ComparableEntity } from '../commands/diff-scope.js';
import {
  attachStepGeometryFallback,
  diffElementSnapshots,
  extractElementMaterialLabels,
  extractElementSnapshot,
  hasExtraTrackedAttrChange,
  materialsDiffer,
  type ElementDiffDetail,
  type ElementSummary,
} from './element-details.js';
import {
  DEFAULT_MAX_GIT_ENTITIES,
  DEFAULT_MAX_GIT_IFC_BYTES,
  loadGitStepModel,
  parseGitStepBytes,
  readBoundedIfcBytes,
} from './errors.js';
import {
  formatGitDiffReport,
  type GitDiffContentMatchItem,
  type GitDiffContentMatchSummary,
  type GitDiffInput,
  type GitDiffResult,
} from './git-diff-report.js';
import { buildStyledItemIndex } from './step-graph.js';

export {
  formatGitDiffReport,
  type GitDiffContentMatchItem,
  type GitDiffContentMatchSummary,
  type GitDiffInput,
  type GitDiffResult,
};

function summarizeEntities(store: IfcDataStore): ElementSummary[] {
  const summaries: ElementSummary[] = [];
  for (const entity of comparableEntities(store)) {
    const name = store.entities.getName(entity.expressId) || entity.source?.name || undefined;
    const container = spatialContainerPath(store, entity.expressId);
    summaries.push({ globalId: entity.globalId, ifcType: entity.ifcType, name, container });
  }
  return summaries.sort((a, b) => a.ifcType.localeCompare(b.ifcType) || a.globalId.localeCompare(b.globalId));
}

function indexComparableEntities(store: IfcDataStore): Map<number, ComparableEntity> {
  const byId = new Map<number, ComparableEntity>();
  for (const entity of comparableEntities(store)) byId.set(entity.expressId, entity);
  return byId;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function collectDuplicateGlobalIdWarnings(
  fingerprints: readonly EntityFingerprint<DiffRef>[],
  sideLabel: string,
  warnings: string[],
): void {
  const counts = new Map<string, number>();
  for (const fp of fingerprints) {
    counts.set(fp.key, (counts.get(fp.key) ?? 0) + 1);
  }
  for (const [key, count] of counts) {
    if (count > 1) {
      warnings.push(
        `Duplicate GlobalId "${key}" in ${sideLabel} (${count} elements); only the first occurrence is compared.`,
      );
    }
  }
}

function resolveModeChange(
  oldMode?: string,
  newMode?: string,
): { readonly from: string; readonly to: string } | undefined {
  if (!oldMode || !newMode || oldMode === '.' || newMode === '.' || oldMode === newMode) return undefined;
  return { from: oldMode, to: newMode };
}

/** Run an element-level semantic diff between two IFC revisions for Git. */
export async function runGitDiff(input: GitDiffInput): Promise<GitDiffResult> {
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_GIT_IFC_BYTES;
  const maxEntities = input.maxEntities ?? DEFAULT_MAX_GIT_ENTITIES;
  const wantGeometry = input.geometry !== false;
  const renameTo = input.renameTo && input.renameTo !== input.displayPath ? input.renameTo : undefined;
  const modeChange = resolveModeChange(input.oldMode, input.newMode);

  if (input.unmerged) {
    return {
      path: input.displayPath,
      status: 'unmerged',
      scope: 'data',
      geometryMode: 'none',
      counts: { added: 0, modified: 0, deleted: 0, unchanged: 0 },
      added: [],
      deleted: [],
      modified: [],
      contentMatches: [],
      warnings: [],
    };
  }

  if (input.oldPath === null && input.newPath === null) {
    return {
      path: input.displayPath,
      renameTo,
      modeChange,
      status: renameTo || modeChange ? 'modified' : 'unchanged',
      scope: 'data',
      geometryMode: 'none',
      counts: { added: 0, modified: 0, deleted: 0, unchanged: 0 },
      added: [],
      deleted: [],
      modified: [],
      contentMatches: [],
      warnings: [],
    };
  }

  if (input.oldPath === null && input.newPath !== null) {
    const head = await loadGitStepModel(input.newPath, 'new file', { maxBytes, maxEntities });
    const added = summarizeEntities(head.store);
    return {
      path: input.displayPath,
      renameTo,
      modeChange,
      status: 'added',
      scope: 'data',
      geometryMode: 'none',
      counts: { added: added.length, modified: 0, deleted: 0, unchanged: 0 },
      added,
      deleted: [],
      modified: [],
      contentMatches: [],
      warnings: [],
    };
  }

  if (input.oldPath !== null && input.newPath === null) {
    const base = await loadGitStepModel(input.oldPath, 'old file', { maxBytes, maxEntities });
    const deleted = summarizeEntities(base.store);
    return {
      path: input.displayPath,
      renameTo,
      modeChange,
      status: 'deleted',
      scope: 'data',
      geometryMode: 'none',
      counts: { added: 0, modified: 0, deleted: deleted.length, unchanged: 0 },
      added: [],
      deleted,
      modified: [],
      contentMatches: [],
      warnings: [],
    };
  }

  const oldBytes = await readBoundedIfcBytes(input.oldPath!, 'old file', maxBytes);
  const newBytes = await readBoundedIfcBytes(input.newPath!, 'new file', maxBytes);

  if (bytesEqual(oldBytes, newBytes)) {
    return {
      path: input.displayPath,
      renameTo,
      modeChange,
      status: renameTo || modeChange ? 'modified' : 'unchanged',
      bytesDiffer: false,
      scope: wantGeometry ? 'both' : 'data',
      geometryMode: 'none',
      counts: { added: 0, modified: 0, deleted: 0, unchanged: 0 },
      added: [],
      deleted: [],
      modified: [],
      contentMatches: [],
      warnings: [],
    };
  }

  await initDiff();
  const base = await parseGitStepBytes(oldBytes, 'old file', maxEntities);
  const head = await parseGitStepBytes(newBytes, 'new file', maxEntities);

  const baseFingerprints = buildFileFingerprints(base.store);
  const headFingerprints = buildFileFingerprints(head.store);

  const warnings: string[] = [];
  collectDuplicateGlobalIdWarnings(baseFingerprints, 'old file', warnings);
  collectDuplicateGlobalIdWarnings(headFingerprints, 'new file', warnings);

  let scope: DiffScope = 'data';
  let geometryMode: GitDiffResult['geometryMode'] = 'none';

  if (wantGeometry) {
    const wasmScope = await resolveGeometryScope(
      true,
      base.bytes,
      head.bytes,
      baseFingerprints,
      headFingerprints,
      (message) => warnings.push(message),
    );
    if (wasmScope === 'both') {
      scope = 'both';
      geometryMode = 'wasm-mesh';
    } else {
      attachStepGeometryFallback(baseFingerprints, base.parsed, buildStyledItemIndex(base.parsed));
      attachStepGeometryFallback(headFingerprints, head.parsed, buildStyledItemIndex(head.parsed));
      scope = 'both';
      geometryMode = 'step-canonical';
    }
  }

  const diff = diffModels(baseFingerprints, headFingerprints, {
    scope,
    matchUnpairedByContent: true,
  });

  if (wantGeometry && diff.scope === 'data') {
    const baseGeom = baseFingerprints.filter((fp) => fp.geometryHash !== undefined).length;
    const headGeom = headFingerprints.filter((fp) => fp.geometryHash !== undefined).length;
    geometryMode = 'none';
    warnings.push(
      `Geometry comparison was skipped (old file has ${baseGeom} hashed element(s), new file has ${headGeom}); fell back to data scope.`,
    );
  }

  const baseById = indexComparableEntities(base.store);
  const headById = indexComparableEntities(head.store);
  const baseUnits = projectUnitsByEntity(base.store);
  const headUnits = projectUnitsByEntity(head.store);

  const added: ElementSummary[] = [];
  const deleted: ElementSummary[] = [];
  const modified: ElementDiffDetail[] = [];

  const compareExtraChanges = (
    baseItem: EntityFingerprint<DiffRef>,
    headItem: EntityFingerprint<DiffRef>,
    templateEntry: (typeof diff.entries)[number],
  ): ElementDiffDetail | null => {
    const attrChanged = hasExtraTrackedAttrChange(base.parsed, head.parsed, baseItem.ref, headItem.ref, headItem.ifcType);
    const containerChanged = (baseItem.container ?? null) !== (headItem.container ?? null);
    const matChanged = materialsDiffer(
      extractElementMaterialLabels(base.store, baseItem.ref),
      extractElementMaterialLabels(head.store, headItem.ref),
    );
    const geomPresenceChanged = wantGeometry && Boolean(baseItem.geometryHash) !== Boolean(headItem.geometryHash);
    if (!attrChanged && !containerChanged && !matChanged && !geomPresenceChanged) return null;
    const [baseEntity, headEntity] = [baseById.get(baseItem.ref), headById.get(headItem.ref)];
    if (!baseEntity || !headEntity) return null;
    const baseSnap = extractElementSnapshot(base.store, base.parsed, baseEntity, baseUnits(baseEntity.expressId));
    const headSnap = extractElementSnapshot(head.store, head.parsed, headEntity, headUnits(headEntity.expressId));
    const extraComponents: string[] = [];
    const changeKinds: Array<'data' | 'geometry'> = [];
    if (attrChanged) extraComponents.push('attributes');
    if (containerChanged) extraComponents.push('spatial');
    if (matChanged) extraComponents.push('materials');
    if (attrChanged || containerChanged || matChanged) changeKinds.push('data');
    if (geomPresenceChanged) { extraComponents.push('geometry'); changeKinds.push('geometry'); }
    const detail = diffElementSnapshots(baseSnap, headSnap, {
      ...templateEntry, state: 'modified', changeKinds, changedComponents: extraComponents,
    });
    return detail.attributes.length > 0 || detail.containerChange !== undefined || detail.materials !== undefined || detail.geometry !== undefined
      ? detail : null;
  };

  let extraModified = 0;
  let extraContentModified = 0;
  for (const entry of diff.entries) {
    if (entry.state === 'added' && entry.head) {
      const entity = headById.get(entry.head.ref);
      const name = head.store.entities.getName(entry.head.ref) || entity?.source?.name || undefined;
      added.push({
        globalId: entry.key,
        ifcType: entry.head.ifcType,
        name,
        container: entry.head.container,
      });
    } else if (entry.state === 'deleted' && entry.base) {
      const entity = baseById.get(entry.base.ref);
      const name = base.store.entities.getName(entry.base.ref) || entity?.source?.name || undefined;
      deleted.push({
        globalId: entry.key,
        ifcType: entry.base.ifcType,
        name,
        container: entry.base.container,
      });
    } else if (entry.state === 'modified' && entry.base && entry.head) {
      const baseEntity = baseById.get(entry.base.ref);
      const headEntity = headById.get(entry.head.ref);
      if (!baseEntity || !headEntity) continue;
      const baseSnap = extractElementSnapshot(base.store, base.parsed, baseEntity, baseUnits(baseEntity.expressId));
      const headSnap = extractElementSnapshot(head.store, head.parsed, headEntity, headUnits(headEntity.expressId));
      modified.push(diffElementSnapshots(baseSnap, headSnap, entry));
    } else if (entry.state === 'unchanged' && entry.base && entry.head) {
      const detail = compareExtraChanges(entry.base, entry.head, entry);
      if (detail) {
        modified.push(detail);
        extraModified += 1;
      }
    }
  }

  // Also compare extra tracked attributes/materials/containment on 1-to-1 content matches
  // so re-GUIDed elements with e.g. changed `OverallHeight` never hide field edits (`r5057176355`).
  for (const match of diff.contentMatches ?? []) {
    if (match.base.length !== 1 || match.head.length !== 1) continue;
    const [bItem, hItem] = [match.base[0], match.head[0]];
    const detail = compareExtraChanges(bItem, hItem, {
      key: hItem.key, base: bItem, head: hItem, state: 'modified', changeKinds: [], changedComponents: [],
    });
    if (detail) {
      modified.push(detail);
      extraContentModified += 1;
    }
  }

  const counts: DiffCounts = extraModified > 0 || extraContentModified > 0
    ? {
      ...diff.counts,
      modified: diff.counts.modified + extraModified + extraContentModified,
      unchanged: Math.max(0, diff.counts.unchanged - extraModified),
    }
    : diff.counts;

  added.sort((a, b) => a.ifcType.localeCompare(b.ifcType) || a.globalId.localeCompare(b.globalId));
  deleted.sort((a, b) => a.ifcType.localeCompare(b.ifcType) || a.globalId.localeCompare(b.globalId));
  modified.sort((a, b) => a.ifcType.localeCompare(b.ifcType) || a.globalId.localeCompare(b.globalId));

  const mapMatchItem = (
    item: EntityFingerprint<DiffRef>,
    store: IfcDataStore,
    byId: ReadonlyMap<number, ComparableEntity>,
  ): GitDiffContentMatchItem => {
    const entity = byId.get(item.ref);
    const name = store.entities.getName(item.ref) || entity?.source?.name || undefined;
    return { globalId: item.key, ifcType: item.ifcType, name };
  };

  const contentMatches: GitDiffContentMatchSummary[] = (diff.contentMatches ?? []).map((match) => ({
    kind: match.kind,
    base: match.base.map((item) => item.key),
    head: match.head.map((item) => item.key),
    baseItems: match.base.map((item) => mapMatchItem(item, base.store, baseById)),
    headItems: match.head.map((item) => mapMatchItem(item, head.store, headById)),
  }));

  const hasChanges =
    added.length > 0 ||
    deleted.length > 0 ||
    modified.length > 0 ||
    contentMatches.length > 0 ||
    Boolean(renameTo) ||
    Boolean(modeChange);

  return {
    path: input.displayPath,
    renameTo,
    modeChange,
    status: hasChanges ? 'modified' : 'unchanged',
    bytesDiffer: true,
    scope: diff.scope,
    geometryMode,
    counts,
    added,
    deleted,
    modified,
    contentMatches,
    warnings,
  };
}
