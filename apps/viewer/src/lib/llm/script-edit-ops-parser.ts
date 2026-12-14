/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ScriptEditOperation } from './types.js';
import type { PatchScriptDiagnostic } from './script-diagnostics.js';
import { createPatchDiagnostic } from './script-diagnostics.js';
import type { ScriptMutationIntent } from './script-preservation.js';

const EDIT_FENCE_LANGUAGES = new Set(['ifc-script-edits', 'ifc-script-edit']);
const SEARCH_REPLACE_START = '<<<<<<< SEARCH';
const SEARCH_REPLACE_SEPARATOR = '=======';
const SEARCH_REPLACE_END = '>>>>>>> REPLACE';

type RawEditsEnvelope = {
  scriptEdits?: unknown;
  ops?: unknown;
};

export interface ParsedScriptEditOps {
  operations: ScriptEditOperation[];
  parseErrors: string[];
  parseDiagnostics: PatchScriptDiagnostic[];
}

export interface ScriptEditParseOptions {
  baseRevision?: number;
  baseContent?: string;
  intent?: ScriptMutationIntent;
  requestedRepairScope?: ScriptEditOperation['scope'];
  targetRootCause?: string;
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function asRepairScope(value: unknown): ScriptEditOperation['scope'] | undefined {
  return value === 'local' || value === 'block' || value === 'structural' || value === 'full_rewrite'
    ? value
    : undefined;
}

function parseOperation(raw: unknown, index: number): { op?: ScriptEditOperation; error?: string } {
  if (!raw || typeof raw !== 'object') {
    return { error: `scriptEdits[${index}] must be an object.` };
  }

  const record = raw as Record<string, unknown>;
  const opId = typeof record.opId === 'string' ? record.opId.trim() : '';
  const type = typeof record.type === 'string' ? record.type.trim() : '';
  const baseRevision = asFiniteNumber(record.baseRevision);
  const groupId = typeof record.groupId === 'string' ? record.groupId.trim() || undefined : undefined;
  const scope = asRepairScope(record.scope);
  const atomic = asBoolean(record.atomic);
  const targetRootCause = typeof record.targetRootCause === 'string' ? record.targetRootCause.trim() || undefined : undefined;

  if (!opId) return { error: `scriptEdits[${index}] is missing a valid opId.` };
  if (baseRevision === null) return { error: `scriptEdits[${index}] is missing a valid baseRevision.` };

  const text = typeof record.text === 'string' ? record.text : '';
  const shared = { opId, baseRevision, groupId, scope, atomic, targetRootCause };

  switch (type) {
    case 'insert': {
      const at = asFiniteNumber(record.at);
      if (at === null) return { error: `insert op "${opId}" is missing a valid "at" index.` };
      return { op: { type, ...shared, at, text } };
    }
    case 'replaceRange': {
      const from = asFiniteNumber(record.from);
      const to = asFiniteNumber(record.to);
      const expectedText = typeof record.expectedText === 'string' ? record.expectedText : undefined;
      if (from === null || to === null) {
        return { error: `replaceRange op "${opId}" requires numeric "from" and "to".` };
      }
      return { op: { type, ...shared, from, to, text, expectedText } };
    }
    case 'replaceSelection':
      return { op: { type, ...shared, text } };
    case 'append':
      return { op: { type, ...shared, text } };
    case 'replaceAll':
      return { op: { type, ...shared, text } };
    default:
      return { error: `scriptEdits[${index}] has unsupported type "${type}".` };
  }
}

function stableHash(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function addParseDiagnostic(
  parseErrors: string[],
  parseDiagnostics: PatchScriptDiagnostic[],
  message: string,
  details: Record<string, unknown>,
) {
  const diagnostic = createPatchDiagnostic('patch_semantic_error', message, 'error', details);
  parseErrors.push(diagnostic.message);
  parseDiagnostics.push(diagnostic);
}

function parseJsonFence(
  body: string,
  seenIds: Set<string>,
  operations: ScriptEditOperation[],
  parseErrors: string[],
  parseDiagnostics: PatchScriptDiagnostic[],
) {
  let parsed: RawEditsEnvelope | null = null;
  try {
    parsed = JSON.parse(body) as RawEditsEnvelope;
  } catch (error) {
    addParseDiagnostic(parseErrors, parseDiagnostics, `Invalid JSON in ifc-script-edits block: ${error instanceof Error ? error.message : String(error)}`, {
      failureKind: 'parse_error',
      fixHint: 'Return one valid `ifc-script-edits` fence. For broad model compatibility, prefer exact SEARCH/REPLACE blocks instead of raw JSON ops.',
      rootCauseKey: 'malformed_repair_reply',
    });
    return false;
  }

  const rawOps = Array.isArray(parsed.scriptEdits) ? parsed.scriptEdits : Array.isArray(parsed.ops) ? parsed.ops : null;
  if (!rawOps) {
    addParseDiagnostic(parseErrors, parseDiagnostics, 'No "scriptEdits" array found in ifc-script-edits block.', {
      failureKind: 'parse_error',
      fixHint: 'Return either a JSON `scriptEdits` array or one or more exact SEARCH/REPLACE blocks inside the fence.',
      rootCauseKey: 'malformed_repair_reply',
    });
    return false;
  }

  rawOps.forEach((raw, index) => {
    const { op, error } = parseOperation(raw, index);
    if (error) {
      addParseDiagnostic(parseErrors, parseDiagnostics, error, {
        failureKind: 'parse_error',
        fixHint: 'Return valid edit objects for every entry in `scriptEdits`.',
        rootCauseKey: 'malformed_repair_reply',
      });
      return;
    }
    if (!op || seenIds.has(op.opId)) return;
    seenIds.add(op.opId);
    operations.push(op);
  });
  return true;
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const matches: number[] = [];
  let fromIndex = 0;
  while (fromIndex <= haystack.length) {
    const index = haystack.indexOf(needle, fromIndex);
    if (index === -1) break;
    matches.push(index);
    fromIndex = index + 1;
  }
  return matches;
}

function parseSearchReplaceFence(
  body: string,
  options: ScriptEditParseOptions | undefined,
  seenIds: Set<string>,
  operations: ScriptEditOperation[],
  parseErrors: string[],
  parseDiagnostics: PatchScriptDiagnostic[],
) {
  const normalizedBody = body.replace(/\r\n/g, '\n');
  if (
    !normalizedBody.includes(SEARCH_REPLACE_START)
    && !normalizedBody.includes(SEARCH_REPLACE_SEPARATOR)
    && !normalizedBody.includes(SEARCH_REPLACE_END)
  ) {
    return false;
  }

  const baseRevision = options?.baseRevision;
  if (typeof options?.baseContent !== 'string' || typeof baseRevision !== 'number' || !Number.isInteger(baseRevision)) {
    addParseDiagnostic(parseErrors, parseDiagnostics, 'SEARCH/REPLACE edits require the current script content and revision context.', {
      failureKind: 'missing_editor_context',
      fixHint: 'Only emit SEARCH/REPLACE edits when SCRIPT EDITOR CONTEXT is present.',
      rootCauseKey: 'malformed_repair_reply',
    });
    return true;
  }

  const blockRegex = /<<<<<<< SEARCH\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>> REPLACE/g;
  const matches: Array<{ search: string; replace: string; index: number }> = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(normalizedBody)) !== null) {
    const gap = normalizedBody.slice(cursor, match.index).trim();
    if (gap.length > 0) {
      addParseDiagnostic(parseErrors, parseDiagnostics, 'Unexpected text appeared between SEARCH/REPLACE blocks.', {
        failureKind: 'parse_error',
        fixHint: 'Return only SEARCH/REPLACE blocks inside the `ifc-script-edits` fence.',
        snippet: gap,
        rootCauseKey: 'malformed_repair_reply',
      });
      return true;
    }
    matches.push({ search: match[1], replace: match[2], index: matches.length });
    cursor = blockRegex.lastIndex;
  }

  const trailing = normalizedBody.slice(cursor).trim();
  if (trailing.length > 0) {
    addParseDiagnostic(
      parseErrors,
      parseDiagnostics,
      matches.length === 0
        ? 'Malformed SEARCH/REPLACE block in ifc-script-edits fence.'
        : 'Unexpected trailing text after SEARCH/REPLACE blocks.',
      {
        failureKind: 'parse_error',
        fixHint: 'Each block must use `<<<<<<< SEARCH`, `=======`, and `>>>>>>> REPLACE` exactly, with no extra prose in the fence.',
        snippet: trailing,
        rootCauseKey: 'malformed_repair_reply',
      },
    );
    return true;
  }

  const scope = options.intent === 'repair'
    ? (options.requestedRepairScope ?? (matches.length > 1 ? 'block' : 'local'))
    : undefined;
  const groupId = options.intent === 'repair' && (scope === 'block' || scope === 'structural')
    ? `search-replace-${stableHash(normalizedBody)}`
    : undefined;

  for (const block of matches) {
    if (block.search.length === 0) {
      addParseDiagnostic(parseErrors, parseDiagnostics, 'SEARCH/REPLACE blocks must include a non-empty SEARCH section copied from the current script.', {
        failureKind: 'empty_search_block',
        fixHint: 'To insert new code, include unchanged surrounding context in SEARCH and add the new text inside REPLACE.',
        rootCauseKey: 'malformed_repair_reply',
      });
      continue;
    }

    const occurrences = findAllOccurrences(options.baseContent, block.search);
    if (occurrences.length === 0) {
      addParseDiagnostic(parseErrors, parseDiagnostics, `SEARCH block ${block.index + 1} does not match the current script.`, {
        failureKind: 'no_unique_match',
        snippet: block.search,
        expectedBaseRevision: options.baseRevision,
        fixHint: 'Copy the SEARCH text exactly from the CURRENT script revision before replacing it.',
        rootCauseKey: 'stale_patch_target',
      });
      continue;
    }
    if (occurrences.length > 1) {
      addParseDiagnostic(parseErrors, parseDiagnostics, `SEARCH block ${block.index + 1} matches multiple locations in the current script.`, {
        failureKind: 'multiple_matches',
        snippet: block.search,
        fixHint: 'Include more unchanged surrounding context in SEARCH so it matches exactly one location.',
        rootCauseKey: 'malformed_repair_reply',
      });
      continue;
    }

    const from = occurrences[0];
    const opId = `sr-${block.index}-${stableHash(block.search)}-${stableHash(block.replace)}`;
    if (seenIds.has(opId)) continue;
    seenIds.add(opId);
    operations.push({
      opId,
      type: 'replaceRange',
      baseRevision,
      from,
      to: from + block.search.length,
      expectedText: block.search,
      text: block.replace,
      groupId,
      scope,
      targetRootCause: options.intent === 'repair' ? options.targetRootCause : undefined,
    });
  }

  return true;
}

export function extractScriptEditOps(markdown: string, options?: ScriptEditParseOptions): ParsedScriptEditOps {
  const operations: ScriptEditOperation[] = [];
  const parseErrors: string[] = [];
  const parseDiagnostics: PatchScriptDiagnostic[] = [];
  const seenIds = new Set<string>();
  const fenceRegex = /```([\w-]+)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(markdown)) !== null) {
    const language = (match[1] ?? '').toLowerCase();
    if (!EDIT_FENCE_LANGUAGES.has(language)) continue;
    const body = match[2] ?? '';
    const parsedSearchReplace = parseSearchReplaceFence(
      body,
      options,
      seenIds,
      operations,
      parseErrors,
      parseDiagnostics,
    );
    if (parsedSearchReplace) continue;
    parseJsonFence(body, seenIds, operations, parseErrors, parseDiagnostics);
  }

  return { operations, parseErrors, parseDiagnostics };
}

export function filterUnappliedScriptOps(
  operations: ScriptEditOperation[],
  appliedOpIds: Set<string>,
): ScriptEditOperation[] {
  return operations.filter((op) => !appliedOpIds.has(op.opId));
}
