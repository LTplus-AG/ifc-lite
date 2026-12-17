/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Permissive parse layer for the auditor.
 *
 * `parseIDS` is intentionally strict — it throws on the first structural
 * problem so application code never sees a half-parsed document. The audit
 * use case is the opposite: we want to surface every issue at once, and
 * keep going even when individual specs fail to parse. This module wraps
 * `parseIDS` and converts an `IDSParseError` into an `IDSAuditIssue`.
 *
 * For richer salvaging (e.g., parsing each `<specification>` independently
 * so one bad spec doesn't sink the whole document), see Phase 2+ — for now
 * we collect a single parse error and stop.
 */

import { IDSParseError, parseIDS, type ParseIDSOptions } from '../parser/xml-parser.js';
import type { IDSDocument } from '../types.js';
import { formatAuditMessage } from './messages.js';
import type { IDSAuditIssue, IDSAuditMessageKey } from './types.js';

export interface PermissiveParseResult {
  document?: IDSDocument;
  issues: IDSAuditIssue[];
}

const INVALID_ROOT_RE = /^Invalid root element: expected "([^"]+)", got "([^"]*)"$/;
const MISSING_FACET_CHILD_RE = /^(Entity|Attribute|Property) facet must have a (\w+) element$/;

/**
 * Try to parse `xml`. On success, returns the document with no issues. On
 * failure, returns an empty issue list with the original `IDSParseError`
 * mapped onto a structured `IDSAuditIssue`.
 */
export function permissiveParse(
  xml: string | ArrayBuffer,
  options?: ParseIDSOptions
): PermissiveParseResult {
  try {
    const document = parseIDS(xml, options);
    return { document, issues: [] };
  } catch (err) {
    return { issues: [parseErrorToIssue(err)] };
  }
}

function makeParseIssue(
  code: IDSAuditIssue['code'],
  key: IDSAuditMessageKey,
  params?: Record<string, string | number | undefined>
): IDSAuditIssue {
  const detail: Record<string, string | number | undefined> = params
    ? { key, ...params }
    : { key };
  return {
    severity: 'error',
    code,
    message: formatAuditMessage(key, detail),
    path: '',
    detail,
  };
}

function parseErrorToIssue(err: unknown): IDSAuditIssue {
  if (err instanceof IDSParseError) {
    const combined = err.details
      ? `${err.message}: ${err.details}`
      : err.message;
    // Heuristic mapping — distinguish the few error sites in `parseIDS` so
    // consumers can dispatch on `code` and localise via `detail.key`.
    if (err.message.includes('Failed to parse IDS XML')) {
      return err.details
        ? makeParseIssue('E_PARSE_XML', 'parseXmlFailed', { reason: err.details })
        : makeParseIssue('E_PARSE_XML', 'parseXmlFailedNoDetail');
    }
    if (err.message.includes('Invalid XML format')) {
      return err.details
        ? makeParseIssue('E_PARSE_XML', 'parseXmlInvalid', { reason: err.details })
        : makeParseIssue('E_PARSE_XML', 'parseXmlInvalidNoDetail');
    }
    if (err.message.includes('No DOMParser')) {
      return makeParseIssue('E_PARSE_XML', 'parseNoDomParser', {
        reason: err.details ?? '',
      });
    }
    if (err.message.includes('Invalid root element')) {
      const m = INVALID_ROOT_RE.exec(err.message);
      if (m) {
        return makeParseIssue('E_PARSE_ROOT', 'parseRootInvalid', {
          expected: m[1],
          actual: m[2],
        });
      }
      return makeParseIssue('E_PARSE_ROOT', 'parseUnknown', { reason: combined });
    }
    if (err.message.includes('facet')) {
      const m = MISSING_FACET_CHILD_RE.exec(err.message);
      if (m) {
        return makeParseIssue('E_PARSE_FACET', 'parseFacetMissingChild', {
          facet: m[1],
          child: m[2],
        });
      }
      return makeParseIssue('E_PARSE_FACET', 'parseFacetError', { reason: combined });
    }
    return makeParseIssue('E_PARSE_UNKNOWN', 'parseUnknown', { reason: combined });
  }
  const reason = err instanceof Error ? err.message : String(err);
  return makeParseIssue('E_PARSE_UNKNOWN', 'parseUnknown', { reason });
}
