/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Core engine for `ifc-lite git-diff`: element-level semantic diffs (attributes,
 * properties, quantities, type/classification/container links, and geometry)
 * backed by `@ifc-lite/diff`, designed for Git's external diff driver interface
 * as well as direct two-file invocation.
 */

import { diffModels, initDiff, type DiffCounts, type DiffScope } from '@ifc-lite/diff';
import { extractProjectUnits, spatialContainerPath, type IfcDataStore } from '@ifc-lite/parser';
import { buildFileFingerprints } from '../commands/diff-engine.js';
import { resolveGeometryScope } from '../commands/diff-geometry.js';
import { comparableEntities, type ComparableEntity } from '../commands/diff-scope.js';
import {
  attachStepGeometryFallback,
  diffElementSnapshots,
  extractElementSnapshot,
  hasExtraTrackedAttrChange,
  type ElementDiffDetail,
  type ElementSummary,
} from './element-details.js';
import {
  DEFAULT_MAX_GIT_ENTITIES,
  DEFAULT_MAX_GIT_IFC_BYTES,
  loadGitStepModel,
  parseGitStepBytes,
  readBoundedIfcBytes,
  sanitizeTerminalText,
} from './errors.js';
import { buildStyledItemIndex } from './step-graph.js';

export interface GitDiffInput {
  /** Path label shown in the diff header (Git's `path` argument or file path). */
  readonly displayPath: string;
  /** Old file path, or `null` when Git reports a newly added file (`/dev/null`). */
  readonly oldPath: string | null;
  /** New file path, or `null` when Git reports a deleted file (`/dev/null`). */
  readonly newPath: string | null;
  /** Include geometry/placement comparison (default `true`). */
  readonly geometry?: boolean;
  /** Maximum file size in bytes (default 256 MiB). */
  readonly maxBytes?: number;
  /** Maximum entity count per file (default 2,000,000). */
  readonly maxEntities?: number;
}

export interface GitDiffContentMatchSummary {
  readonly kind: string;
  readonly base: readonly string[];
  readonly head: readonly string[];
}

export interface GitDiffResult {
  readonly path: string;
  readonly status: 'added' | 'deleted' | 'modified' | 'unchanged';
  readonly scope: DiffScope;
  readonly geometryMode: 'wasm-mesh' | 'step-canonical' | 'none';
  readonly counts: DiffCounts;
  readonly added: readonly ElementSummary[];
  readonly deleted: readonly ElementSummary[];
  readonly modified: readonly ElementDiffDetail[];
  readonly contentMatches: readonly GitDiffContentMatchSummary[];
  readonly warnings: readonly string[];
}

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

/** Run an element-level semantic diff between two IFC revisions for Git. */
export async function runGitDiff(input: GitDiffInput): Promise<GitDiffResult> {
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_GIT_IFC_BYTES;
  const maxEntities = input.maxEntities ?? DEFAULT_MAX_GIT_ENTITIES;
  const wantGeometry = input.geometry !== false;

  if (input.oldPath === null && input.newPath === null) {
    return {
      path: input.displayPath,
      status: 'unchanged',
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
      status: 'unchanged',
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

  const baseById = indexComparableEntities(base.store);
  const headById = indexComparableEntities(head.store);
  const baseUnits = extractProjectUnits(base.store.source, base.store.entityIndex);
  const headUnits = extractProjectUnits(head.store.source, head.store.entityIndex);

  const added: ElementSummary[] = [];
  const deleted: ElementSummary[] = [];
  const modified: ElementDiffDetail[] = [];

  let extraModified = 0;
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
      const baseSnap = extractElementSnapshot(base.store, base.parsed, baseEntity, baseUnits);
      const headSnap = extractElementSnapshot(head.store, head.parsed, headEntity, headUnits);
      modified.push(diffElementSnapshots(baseSnap, headSnap, entry));
    } else if (
      entry.state === 'unchanged' && entry.base && entry.head &&
      hasExtraTrackedAttrChange(base.parsed, head.parsed, entry.base.ref, entry.head.ref, entry.head.ifcType)
    ) {
      const baseEntity = baseById.get(entry.base.ref);
      const headEntity = headById.get(entry.head.ref);
      if (!baseEntity || !headEntity) continue;
      const baseSnap = extractElementSnapshot(base.store, base.parsed, baseEntity, baseUnits);
      const headSnap = extractElementSnapshot(head.store, head.parsed, headEntity, headUnits);
      const detail = diffElementSnapshots(baseSnap, headSnap, {
        ...entry,
        state: 'modified',
        changeKinds: ['data'],
        changedComponents: ['attributes'],
      });
      if (detail.attributes.length > 0) {
        modified.push(detail);
        extraModified += 1;
      }
    }
  }

  const counts: DiffCounts = extraModified > 0
    ? { ...diff.counts, modified: diff.counts.modified + extraModified, unchanged: Math.max(0, diff.counts.unchanged - extraModified) }
    : diff.counts;

  added.sort((a, b) => a.ifcType.localeCompare(b.ifcType) || a.globalId.localeCompare(b.globalId));
  deleted.sort((a, b) => a.ifcType.localeCompare(b.ifcType) || a.globalId.localeCompare(b.globalId));
  modified.sort((a, b) => a.ifcType.localeCompare(b.ifcType) || a.globalId.localeCompare(b.globalId));

  const contentMatches: GitDiffContentMatchSummary[] = (diff.contentMatches ?? []).map((match) => ({
    kind: match.kind,
    base: match.base.map((item) => item.key),
    head: match.head.map((item) => item.key),
  }));

  const hasChanges = added.length > 0 || deleted.length > 0 || modified.length > 0;
  return {
    path: input.displayPath,
    status: hasChanges ? 'modified' : 'unchanged',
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

interface ColorPalette {
  readonly bold: (s: string) => string;
  readonly green: (s: string) => string;
  readonly red: (s: string) => string;
  readonly yellow: (s: string) => string;
  readonly cyan: (s: string) => string;
  readonly dim: (s: string) => string;
}

function palette(enabled: boolean): ColorPalette {
  const wrap = (code: string) => (enabled ? (s: string) => `\x1b[${code}m${s}\x1b[0m` : (s: string) => s);
  return {
    bold: wrap('1'),
    green: wrap('32'),
    red: wrap('31'),
    yellow: wrap('33'),
    cyan: wrap('36'),
    dim: wrap('2'),
  };
}

const s = sanitizeTerminalText;

function formatElementTag(item: { ifcType: string; globalId: string; name?: string; container?: string }): string {
  const namePart = item.name ? ` "${s(item.name)}"` : '';
  const containerPart = item.container ? ` [${s(item.container)}]` : '';
  return `${s(item.ifcType)} ${s(item.globalId)}${namePart}${containerPart}`;
}

/** Render a `GitDiffResult` as a human-readable, element-level Git diff report. */
export function formatGitDiffReport(result: GitDiffResult, options: { color?: boolean } = {}): string {
  const c = palette(options.color ?? false);
  const lines: string[] = [];

  lines.push(c.bold(`diff --ifc a/${s(result.path)} b/${s(result.path)}`));
  if (result.status === 'unchanged') {
    lines.push(c.dim(`No semantic element changes (${result.counts.unchanged} unchanged, scope: ${result.scope}).`));
    return lines.join('\n') + '\n';
  }

  const modeNote = result.geometryMode !== 'none' ? `, geometry: ${result.geometryMode}` : '';
  lines.push(
    c.cyan(
      `summary: +${result.counts.added} added, ~${result.counts.modified} modified, ` +
        `-${result.counts.deleted} deleted, ${result.counts.unchanged} unchanged (scope: ${result.scope}${modeNote})`,
    ),
  );

  for (const item of result.added) {
    lines.push(c.green(`+ ${formatElementTag(item)}`));
  }
  for (const item of result.deleted) {
    lines.push(c.red(`- ${formatElementTag(item)}`));
  }
  for (const item of result.modified) {
    const typeLabel = item.ifcTypeChange
      ? `${s(item.ifcTypeChange.from)} -> ${s(item.ifcTypeChange.to)}`
      : s(item.ifcType);
    const namePart = item.nameFrom !== undefined
      ? ` "${s(item.nameFrom)}" -> "${s(item.name ?? '')}"`
      : item.name ? ` "${s(item.name)}"` : '';
    const containerPart = item.container ? ` [${s(item.container)}]` : '';
    lines.push(c.yellow(`~ ${typeLabel} ${s(item.globalId)}${namePart}${containerPart}`));

    for (const attr of item.attributes) {
      lines.push(`    attr ${s(attr.name)}: ${s(JSON.stringify(attr.from))} -> ${s(JSON.stringify(attr.to))}`);
    }
    for (const prop of item.properties) {
      if (prop.kind === 'added') {
        lines.push(c.green(`    + prop ${s(prop.set)}.${s(prop.name)}: ${s(JSON.stringify(prop.to ?? ''))}`));
      } else if (prop.kind === 'removed') {
        lines.push(c.red(`    - prop ${s(prop.set)}.${s(prop.name)}: ${s(JSON.stringify(prop.from ?? ''))}`));
      } else {
        lines.push(`    prop ${s(prop.set)}.${s(prop.name)}: ${s(JSON.stringify(prop.from ?? ''))} -> ${s(JSON.stringify(prop.to ?? ''))}`);
      }
    }
    for (const qty of item.quantities) {
      if (qty.kind === 'added') {
        lines.push(c.green(`    + qty ${s(qty.set)}.${s(qty.name)}: ${qty.to}`));
      } else if (qty.kind === 'removed') {
        lines.push(c.red(`    - qty ${s(qty.set)}.${s(qty.name)}: ${qty.from}`));
      } else {
        lines.push(`    qty ${s(qty.set)}.${s(qty.name)}: ${qty.from} -> ${qty.to}`);
      }
    }
    if (item.typeAssignments) {
      for (const addedType of item.typeAssignments.added) lines.push(c.green(`    + type ${s(addedType)}`));
      for (const removedType of item.typeAssignments.removed) lines.push(c.red(`    - type ${s(removedType)}`));
    }
    if (item.classifications) {
      for (const addedCls of item.classifications.added) lines.push(c.green(`    + classification ${s(addedCls)}`));
      for (const removedCls of item.classifications.removed) lines.push(c.red(`    - classification ${s(removedCls)}`));
    }
    if (item.containerChange) {
      lines.push(`    container: ${s(JSON.stringify(item.containerChange.from))} -> ${s(JSON.stringify(item.containerChange.to))}`);
    }
    if (item.geometry) {
      lines.push(`    geometry: ${s(item.geometry.summary)}`);
    }
  }

  if (result.contentMatches.length > 0) {
    lines.push(c.dim(`content matches (${result.contentMatches.length}):`));
    for (const match of result.contentMatches) {
      lines.push(c.dim(`  ${s(match.kind)}: ${match.base.map(s).join(', ')} -> ${match.head.map(s).join(', ')}`));
    }
  }

  return lines.join('\n') + '\n';
}
