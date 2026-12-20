/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ScriptEditOperation, ScriptEditorSelection, ScriptEditorTextChange } from './types.js';
import type { PatchScriptDiagnostic } from './script-diagnostics.js';
import { createPatchDiagnostic } from './script-diagnostics.js';
import {
  type ScriptMutationIntent,
  validateScriptReplacementCandidate,
} from './script-preservation.js';
import {
  buildBaseMutations,
  hasOverlappingBaseMutation,
  rebaseIndex,
  replaceRange,
  validateRange,
} from './script-edit-ops-rebase.js';

export {
  extractScriptEditOps,
  filterUnappliedScriptOps,
  type ParsedScriptEditOps,
  type ScriptEditParseOptions,
} from './script-edit-ops-parser.js';

export interface ApplyScriptEditOpsResult {
  ok: boolean;
  content: string;
  selection: ScriptEditorSelection;
  revision: number;
  appliedOpIds: string[];
  changes?: ScriptEditorTextChange[];
  status: 'ok' | 'revision_conflict' | 'range_error' | 'semantic_error';
  error?: string;
  diagnostic?: PatchScriptDiagnostic;
}

export function applyScriptEditOperations(params: {
  content: string;
  selection: ScriptEditorSelection;
  revision: number;
  operations: ScriptEditOperation[];
  priorAcceptedOps?: ScriptEditOperation[];
  acceptedBaseRevision?: number;
  baseContentSnapshot?: string;
  intent?: ScriptMutationIntent;
}): ApplyScriptEditOpsResult {
  const { operations, revision } = params;
  const expectedBaseRevision = params.acceptedBaseRevision ?? revision;
  const baseContent = params.baseContentSnapshot ?? params.content;
  let content = params.content;
  let selection = params.selection;
  const appliedOpIds: string[] = [];
  const changes: ScriptEditorTextChange[] = [];
  const baseMutations = buildBaseMutations(params.priorAcceptedOps ?? [], baseContent.length);
  // Both `replaceSelection` and `replaceAll` invalidate every positional
  // offset taken from the base snapshot, and `buildBaseMutations` returns []
  // for BOTH (they hit its `default` arm) -- so a later positional op rebases
  // through an empty mutation list and lands at a stale offset.
  //
  // `replaceSelection` was already carried across calls here; `replaceAll` was
  // not. The intra-batch invariant is enforced separately below
  // (`operations.length > 1 && ... 'replaceAll'`), but the batch is the
  // STREAMING DELTA, not the whole response: ChatPanel re-parses per chunk and
  // `filterUnappliedScriptOps` strips already-applied ops, so a `replaceAll`
  // in one fence and an `insert` in the next arrive as two batches of ONE
  // each -- and that guard never fires.
  let contentReplacedSeen = (params.priorAcceptedOps ?? []).some(
    (op) => op.type === 'replaceSelection' || op.type === 'replaceAll',
  );

  const failWith = (
    status: Exclude<ApplyScriptEditOpsResult['status'], 'ok'>,
    diagnostic?: PatchScriptDiagnostic,
  ): ApplyScriptEditOpsResult => ({
    ok: false,
    content: params.content,
    selection: params.selection,
    revision,
    appliedOpIds: [],
    status,
    error: diagnostic?.message,
    diagnostic,
  });
  const failDiag = (
    status: Exclude<ApplyScriptEditOpsResult['status'], 'ok'>,
    code: PatchScriptDiagnostic['code'],
    message: string,
    details?: Record<string, unknown>,
  ): ApplyScriptEditOpsResult => failWith(status, createPatchDiagnostic(code, message, 'error', details));

  if (operations.length === 0) {
    return { ok: true, content, selection, revision, appliedOpIds, changes, status: 'ok' };
  }

  if (operations.length > 1 && operations.some((op) => op.type === 'replaceAll')) {
    return failDiag(
      'semantic_error',
      'patch_semantic_error',
      'A replaceAll edit must be the only operation in its batch; it cannot be combined with positional ops.',
      {
        failureKind: 'mixed_repair_scopes',
        fixHint: 'Emit replaceAll on its own, or use only positional ops (insert/replaceRange/append) in one batch.',
      },
    );
  }

  if (params.intent === 'repair') {
    const metadataError = validateRepairBatchMetadata(operations);
    if (metadataError) return failWith('semantic_error', metadataError);
  }

  for (const op of operations) {
    if (op.baseRevision !== expectedBaseRevision) {
      return failDiag(
        'revision_conflict',
        'patch_revision_conflict',
        `Edit op "${op.opId}" targets revision ${op.baseRevision}, but expected base revision is ${expectedBaseRevision}.`,
        {
          attemptedOpIds: operations.map((candidate) => candidate.opId),
          opBaseRevision: op.baseRevision,
          currentEditorRevision: revision,
          expectedBaseRevision,
          appliedOpIds: [...appliedOpIds],
        },
      );
    }

    if (op.type === 'replaceAll') {
      const replacementCheck = validateScriptReplacementCandidate({
        previousContent: params.content,
        candidateContent: op.text,
        intent: params.intent ?? 'create',
        source: 'replaceAll',
      });
      if (!replacementCheck.ok) return failWith('semantic_error', replacementCheck.diagnostic);
      content = op.text;
      selection = { from: op.text.length, to: op.text.length };
      appliedOpIds.push(op.opId);
      changes.push({ from: 0, to: params.content.length, insert: op.text });
      continue;
    }

    if (op.type === 'append') {
      const at = content.length;
      content = replaceRange(content, at, at, op.text);
      selection = { from: at + op.text.length, to: at + op.text.length };
      appliedOpIds.push(op.opId);
      changes.push({ from: at, to: at, insert: op.text });
      baseMutations.push({ from: baseContent.length, to: baseContent.length, delta: op.text.length, opId: op.opId });
      continue;
    }

    if (op.type === 'replaceSelection') {
      if (params.intent === 'repair') {
        return failDiag(
          'semantic_error',
          'patch_semantic_error',
          `replaceSelection op "${op.opId}" is not allowed for automated repair turns.`,
          {
            opId: op.opId,
            fixHint: 'Use replaceRange with the exact failing range and include `expectedText` from the current script.',
          },
        );
      }
      const issue = validateRange(selection.from, selection.to, content.length);
      if (issue) {
        return failDiag('range_error', 'patch_range_error', `replaceSelection failed: ${issue}`, {
          opId: op.opId,
          range: { from: selection.from, to: selection.to },
          contentLength: content.length,
        });
      }
      content = replaceRange(content, selection.from, selection.to, op.text);
      const cursor = selection.from + op.text.length;
      changes.push({ from: selection.from, to: selection.to, insert: op.text });
      selection = { from: cursor, to: cursor };
      appliedOpIds.push(op.opId);
      contentReplacedSeen = true;
      continue;
    }

    if (op.type === 'insert') {
      if (contentReplacedSeen) {
        return failDiag(
          'semantic_error',
          'patch_semantic_error',
          `insert op "${op.opId}" cannot follow a whole-content edit (replaceSelection or replaceAll) in the same patch set.`,
          {
            opId: op.opId,
            fixHint: 'Use only positional ops from the same base snapshot, or emit a single replaceSelection patch.',
          },
        );
      }
      const issue = validateRange(op.at, op.at, baseContent.length);
      if (issue) {
        return failDiag('range_error', 'patch_range_error', `insert failed against base snapshot: ${issue}`, {
          opId: op.opId,
          at: op.at,
          baseContentLength: baseContent.length,
        });
      }
      const rebasedAt = rebaseIndex(op.at, baseMutations);
      if (rebasedAt === null) {
        return failDiag(
          'revision_conflict',
          'patch_revision_conflict',
          `insert op "${op.opId}" targets a stale location in the original script snapshot.`,
          {
            opId: op.opId,
            at: op.at,
            fixHint: 'Re-read the current script and regenerate ops against the latest unchanged base snapshot.',
          },
        );
      }
      content = replaceRange(content, rebasedAt, rebasedAt, op.text);
      const cursor = rebasedAt + op.text.length;
      changes.push({ from: rebasedAt, to: rebasedAt, insert: op.text });
      selection = { from: cursor, to: cursor };
      appliedOpIds.push(op.opId);
      baseMutations.push({ from: op.at, to: op.at, delta: op.text.length, opId: op.opId });
      continue;
    }

    if (contentReplacedSeen) {
      return failDiag(
        'semantic_error',
        'patch_semantic_error',
        `replaceRange op "${op.opId}" cannot follow a whole-content edit (replaceSelection or replaceAll) in the same patch set.`,
        {
          opId: op.opId,
          range: { from: op.from, to: op.to },
          fixHint: 'Use positional ops only, or emit a single replaceSelection patch for the selected region.',
        },
      );
    }

    const issue = validateRange(op.from, op.to, baseContent.length);
    if (issue) {
      return failDiag('range_error', 'patch_range_error', `replaceRange failed against base snapshot: ${issue}`, {
        opId: op.opId,
        range: { from: op.from, to: op.to },
        baseContentLength: baseContent.length,
      });
    }
    if (params.intent === 'repair') {
      if (typeof op.expectedText !== 'string') {
        return failDiag(
          'semantic_error',
          'patch_semantic_error',
          `replaceRange op "${op.opId}" must include \`expectedText\` for repair turns.`,
          {
            opId: op.opId,
            range: { from: op.from, to: op.to },
            fixHint: 'Copy the exact current text from the failing range into `expectedText` before replacing it.',
          },
        );
      }
      const actualText = baseContent.slice(op.from, op.to);
      if (actualText !== op.expectedText) {
        return failDiag(
          'revision_conflict',
          'patch_revision_conflict',
          `replaceRange op "${op.opId}" no longer matches the expected text in the base snapshot.`,
          {
            opId: op.opId,
            range: { from: op.from, to: op.to },
            expectedText: op.expectedText,
            actualText,
            fixHint: 'Re-read the latest script and regenerate the repair patch against the exact current text.',
          },
        );
      }
    }
    if (hasOverlappingBaseMutation(op.from, op.to, baseMutations)) {
      return failDiag(
        'revision_conflict',
        'patch_revision_conflict',
        `replaceRange op "${op.opId}" overlaps an earlier edit against the same base snapshot.`,
        {
          opId: op.opId,
          range: { from: op.from, to: op.to },
          appliedOpIds: [...appliedOpIds],
          fixHint: 'Regenerate non-overlapping ops in order from the latest script snapshot.',
        },
      );
    }

    const rebasedFrom = rebaseIndex(op.from, baseMutations);
    const rebasedTo = rebaseIndex(op.to, baseMutations);
    if (rebasedFrom === null || rebasedTo === null) {
      return failDiag(
        'revision_conflict',
        'patch_revision_conflict',
        `replaceRange op "${op.opId}" targets stale text in the original script snapshot.`,
        {
          opId: op.opId,
          range: { from: op.from, to: op.to },
          appliedOpIds: [...appliedOpIds],
          fixHint: 'Re-read the current script and regenerate ops against the latest unchanged base snapshot.',
        },
      );
    }

    content = replaceRange(content, rebasedFrom, rebasedTo, op.text);
    const cursor = rebasedFrom + op.text.length;
    changes.push({ from: rebasedFrom, to: rebasedTo, insert: op.text });
    selection = { from: cursor, to: cursor };
    appliedOpIds.push(op.opId);
    baseMutations.push({ from: op.from, to: op.to, delta: op.text.length - (op.to - op.from), opId: op.opId });
  }

  return { ok: true, content, selection, revision: revision + 1, appliedOpIds, changes, status: 'ok' };
}

function validateRepairBatchMetadata(operations: ScriptEditOperation[]): PatchScriptDiagnostic | null {
  const nonLocalOps = operations.filter((op) => op.scope && op.scope !== 'local');
  const scopes = new Set(nonLocalOps.map((op) => op.scope));
  const targetRootCauses = new Set(operations.map((op) => op.targetRootCause).filter((value): value is string => Boolean(value)));
  const semanticError = (message: string, failureKind: string, fixHint: string) =>
    createPatchDiagnostic('patch_semantic_error', message, 'error', { failureKind, fixHint });

  if (scopes.size > 1) {
    return semanticError(
      'Repair patch mixes incompatible scopes in one batch. Use one coordinated scope per repair response.',
      'mixed_repair_scopes',
      'Emit one local/block/structural repair batch at a time.',
    );
  }
  if (targetRootCauses.size > 1) {
    return semanticError(
      'Repair patch targets multiple root causes in one batch. Focus on one grouped root cause per response.',
      'mixed_root_causes',
      'Choose one root cause and patch only the related evidence spans in this response.',
    );
  }

  const sharedScope = nonLocalOps[0]?.scope;
  if (sharedScope === 'block' || sharedScope === 'structural') {
    if (targetRootCauses.size === 0) {
      return semanticError(
        `A ${sharedScope} repair batch must declare \`targetRootCause\` so the system can track the broader fix session.`,
        'missing_root_cause_metadata',
        'Set the same `targetRootCause` on each coordinated repair op.',
      );
    }
    const groupIds = new Set(nonLocalOps.map((op) => op.groupId).filter((value): value is string => Boolean(value)));
    if (groupIds.size !== 1) {
      return semanticError(
        `A ${sharedScope} repair batch must use one shared \`groupId\` across its coordinated ops.`,
        'missing_group_metadata',
        'Assign the same `groupId` to every coordinated op in the batch.',
      );
    }
  }

  return null;
}
