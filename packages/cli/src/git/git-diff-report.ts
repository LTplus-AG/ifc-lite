/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Human-readable terminal formatter for `ifc-lite git-diff` results.
 */

import { sanitizeTerminalText } from './errors.js';
import type { DiffCounts, DiffScope } from '@ifc-lite/diff';
import type { ElementDiffDetail, ElementSummary } from './element-details.js';

export interface GitDiffInput {
  /** Path label shown in the diff header (Git's `path` argument or file path). */
  readonly displayPath: string;
  /** Destination path when Git reports a 9-argument rename. */
  readonly renameTo?: string;
  /** Old file mode from Git (e.g. `100644`), when known. */
  readonly oldMode?: string;
  /** New file mode from Git (e.g. `100755`), when known. */
  readonly newMode?: string;
  /** True when Git invoked the external diff driver with a single unmerged path. */
  readonly unmerged?: boolean;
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

export interface GitDiffContentMatchItem {
  readonly globalId: string;
  readonly ifcType: string;
  readonly name?: string;
}

export interface GitDiffContentMatchSummary {
  readonly kind: string;
  readonly base: readonly string[];
  readonly head: readonly string[];
  readonly baseItems: readonly GitDiffContentMatchItem[];
  readonly headItems: readonly GitDiffContentMatchItem[];
}

export interface GitDiffResult {
  readonly path: string;
  readonly renameTo?: string;
  readonly modeChange?: { readonly from: string; readonly to: string };
  readonly status: 'added' | 'deleted' | 'modified' | 'unchanged' | 'unmerged';
  readonly bytesDiffer?: boolean;
  readonly scope: DiffScope;
  readonly geometryMode: 'wasm-mesh' | 'step-canonical' | 'none';
  readonly counts: DiffCounts;
  readonly added: readonly ElementSummary[];
  readonly deleted: readonly ElementSummary[];
  readonly modified: readonly ElementDiffDetail[];
  readonly contentMatches: readonly GitDiffContentMatchSummary[];
  readonly warnings: readonly string[];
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

const UNCOMPARED_NOTE =
  'Not compared (for example): presentation styles/colours, IfcMapConversion, FILE_SCHEMA/STEP headers, ' +
  'OwnerHistory, groups/systems, property/pset descriptions, wall connections (IfcRelConnectsPathElements), ' +
  'document links, material layer flags (e.g. IsVentilated), and reference-typed attributes.';

const REPORT_SCOPE_NOTE =
  'note: compares elements, attributes, properties, quantities, materials, types, classifications, containment, and geometry; ' +
  'other IFC data (for example styles/colours, descriptions, connections, document links, STEP headers) is not compared.';

function formatElementTag(item: { ifcType: string; globalId: string; name?: string; container?: string }): string {
  const namePart = item.name ? ` "${s(item.name)}"` : '';
  const containerPart = item.container ? ` [${s(item.container)}]` : '';
  return `${s(item.ifcType)} ${s(item.globalId)}${namePart}${containerPart}`;
}

function formatContentMatchItem(item: GitDiffContentMatchItem): string {
  const namePart = item.name ? ` "${s(item.name)}"` : '';
  return `${s(item.ifcType)} ${s(item.globalId)}${namePart}`;
}

/** Render a `GitDiffResult` as a human-readable, element-level Git diff report. */
export function formatGitDiffReport(result: GitDiffResult, options: { color?: boolean } = {}): string {
  const c = palette(options.color ?? false);
  const lines: string[] = [];

  if (result.status === 'unmerged') {
    lines.push(c.yellow(`* Unmerged path ${s(result.path)}`));
    return lines.join('\n') + '\n';
  }

  const targetPath = result.renameTo ?? result.path;
  lines.push(c.bold(`diff --ifc a/${s(result.path)} b/${s(targetPath)}`));
  if (result.renameTo && result.renameTo !== result.path) {
    lines.push(c.cyan(`rename from ${s(result.path)}`));
    lines.push(c.cyan(`rename to ${s(result.renameTo)}`));
  }
  if (result.modeChange) {
    lines.push(c.cyan(`old mode ${s(result.modeChange.from)}`));
    lines.push(c.cyan(`new mode ${s(result.modeChange.to)}`));
  }

  for (const warning of result.warnings) {
    lines.push(c.yellow(`warning: ${s(warning)}`));
  }

  if (result.status === 'unchanged') {
    if (result.bytesDiffer) {
      lines.push(
        c.dim(
          `File bytes differ, but no difference was found in the compared data (${result.counts.unchanged} unchanged, scope: ${result.scope}). ${UNCOMPARED_NOTE}`,
        ),
      );
    } else {
      lines.push(c.dim(`No semantic element changes (${result.counts.unchanged} unchanged, scope: ${result.scope}).`));
    }
    return lines.join('\n') + '\n';
  }

  const modeNote = result.geometryMode !== 'none' ? `, geometry: ${result.geometryMode}` : '';
  const matchNote = result.contentMatches.length > 0 ? `, ${result.contentMatches.length} re-GUIDed/content-matched` : '';
  lines.push(
    c.cyan(
      `summary: +${result.counts.added} added, ~${result.counts.modified} modified, ` +
        `-${result.counts.deleted} deleted, ${result.counts.unchanged} unchanged${matchNote} (scope: ${result.scope}${modeNote})`,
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

    let emittedDetail = false;
    for (const attr of item.attributes) {
      emittedDetail = true;
      lines.push(`    attr ${s(attr.name)}: ${s(JSON.stringify(attr.from))} -> ${s(JSON.stringify(attr.to))}`);
    }
    for (const prop of item.properties) {
      emittedDetail = true;
      if (prop.kind === 'added') {
        lines.push(c.green(`    + prop ${s(prop.set)}.${s(prop.name)}: ${s(JSON.stringify(prop.to ?? ''))}`));
      } else if (prop.kind === 'removed') {
        lines.push(c.red(`    - prop ${s(prop.set)}.${s(prop.name)}: ${s(JSON.stringify(prop.from ?? ''))}`));
      } else {
        lines.push(`    prop ${s(prop.set)}.${s(prop.name)}: ${s(JSON.stringify(prop.from ?? ''))} -> ${s(JSON.stringify(prop.to ?? ''))}`);
      }
    }
    for (const qty of item.quantities) {
      emittedDetail = true;
      const from = qty.fromText === undefined ? qty.from : s(qty.fromText);
      const to = qty.toText === undefined ? qty.to : s(qty.toText);
      if (qty.kind === 'added') {
        lines.push(c.green(`    + qty ${s(qty.set)}.${s(qty.name)}: ${to}`));
      } else if (qty.kind === 'removed') {
        lines.push(c.red(`    - qty ${s(qty.set)}.${s(qty.name)}: ${from}`));
      } else {
        lines.push(`    qty ${s(qty.set)}.${s(qty.name)}: ${from} -> ${to}`);
      }
    }
    if (item.typeAssignments) {
      emittedDetail = true;
      for (const addedType of item.typeAssignments.added) lines.push(c.green(`    + type ${s(addedType)}`));
      for (const removedType of item.typeAssignments.removed) lines.push(c.red(`    - type ${s(removedType)}`));
    }
    if (item.materials) {
      emittedDetail = true;
      for (const addedMat of item.materials.added) lines.push(c.green(`    + material ${s(addedMat)}`));
      for (const removedMat of item.materials.removed) lines.push(c.red(`    - material ${s(removedMat)}`));
    }
    if (item.classifications) {
      emittedDetail = true;
      for (const addedCls of item.classifications.added) lines.push(c.green(`    + classification ${s(addedCls)}`));
      for (const removedCls of item.classifications.removed) lines.push(c.red(`    - classification ${s(removedCls)}`));
    }
    if (item.containerChange) {
      emittedDetail = true;
      lines.push(`    container: ${s(JSON.stringify(item.containerChange.from))} -> ${s(JSON.stringify(item.containerChange.to))}`);
    }
    if (item.geometry) {
      emittedDetail = true;
      lines.push(`    geometry: ${s(item.geometry.summary)}`);
    }
    if (!emittedDetail && !item.ifcTypeChange && item.changedComponents.length > 0) {
      lines.push(`    changed: ${item.changedComponents.map(s).join(', ')}`);
    }
  }

  if (result.contentMatches.length > 0) {
    lines.push(c.yellow(`content matches / GlobalId changes (${result.contentMatches.length}):`));
    for (const match of result.contentMatches) {
      const baseDesc = match.baseItems.map(formatContentMatchItem).join(', ');
      const headDesc = match.headItems.map(formatContentMatchItem).join(', ');
      lines.push(`  ~ [${s(match.kind)}] ${baseDesc} -> ${headDesc}`);
    }
  }

  lines.push(c.dim(REPORT_SCOPE_NOTE));
  return lines.join('\n') + '\n';
}
