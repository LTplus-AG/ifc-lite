/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Human-readable and JSON conflict report builders for `ifc-lite git-merge`.
 */

import type { ComponentSnapshot, MergeConflict, MergeConflictKind } from '@ifc-lite/merge';
import { sanitizeTerminalText } from './errors.js';
import type { GitMergeResult } from './git-merge-engine.js';
import type { MergeModelContext } from './step-merge-state.js';
import { formatComponentKeyForDisplay } from './step-merge-state-relations.js';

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

/** Build sorted, human-readable conflict reports from raw `@ifc-lite/merge` conflicts. */
export function buildConflictReports(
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

/** Format human-readable conflict details and sanitized warnings for stderr when Git pauses a merge. */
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
  for (const warning of result.warnings) {
    lines.push(`Warning: ${s(warning)}`);
  }
  if (result.verificationFailed) {
    lines.push('Post-merge verification detected an unexplained discrepancy; output file was NOT written.');
    lines.push('Merge manually and run `git add` once resolved.');
  } else {
    lines.push('Non-conflicting edits were applied and conflicting components kept ours so the IFC file remains valid.');
    lines.push('Re-run with `--resolve ours` or `--resolve theirs`, or edit the model and run `git add` to resolve.');
  }
  return lines.join('\n') + '\n';
}
