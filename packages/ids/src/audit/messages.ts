/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Audit message formatting and localisation helpers.
 *
 * Every audit pass builds its default English message through
 * `formatAuditMessage(key, params)` and attaches `detail.key` plus every
 * interpolated value. At the end of `auditIDSDocument` / `auditIDSStructure`,
 * `localiseAuditIssues` renders each issue through the resolved
 * `TranslationService` (if any) without parsing the English text.
 */

import type { TranslationService } from '../types.js';
import { interpolate } from '../translation/describe-constraint.js';
import { createTranslationService } from '../translation/index.js';
import { auditEn, type IDSAuditMessageKey } from '../translation/locales/audit-en.js';
import type { IDSAuditIssue, IDSAuditOptions } from './types.js';

function definedParams(
  detail: Record<string, string | number | undefined>
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(detail)) {
    if (k !== 'key' && v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

/** Format an audit message using the canonical English template. */
export function formatAuditMessage(
  key: IDSAuditMessageKey,
  params?: Record<string, string | number | undefined>
): string {
  const template = auditEn[key];
  if (!params) return template;
  const defined = definedParams(params);
  return Object.keys(defined).length > 0 ? interpolate(template, defined) : template;
}

/**
 * Resolve the translator to apply to audit issues.
 *
 * `options.translator` takes precedence over `options.locale` (including when
 * `locale` is `'en'`, so a custom English translator is always invoked).
 * When neither is supplied — or `locale === 'en'` without a custom translator —
 * returns `undefined` and the default English messages are kept as-is.
 */
export function resolveAuditTranslator(
  options: Pick<IDSAuditOptions, 'translator' | 'locale'>
): TranslationService | undefined {
  if (options.translator) return options.translator;
  if (options.locale && options.locale !== 'en') {
    return createTranslationService(options.locale);
  }
  return undefined;
}

/**
 * Localise audit issues using `translator.t('audit.<key>', detail)`.
 * Falls back to the default English `issue.message` if an issue has no key
 * or if a custom partial translator does not recognise the key.
 */
const MORE_SUFFIX_RE = /, … (\d+) more$/;

function translateFragment(
  translator: TranslationService,
  key: IDSAuditMessageKey,
  params?: Record<string, string | number>
): string | undefined {
  const fullKey = `audit.${key}`;
  const translated = translator.t(fullKey, params);
  return translated && translated !== fullKey ? translated : undefined;
}

function localiseMoreSuffix(value: string, translator: TranslationService): string {
  const match = MORE_SUFFIX_RE.exec(value);
  if (!match) return value;
  const translated = translateFragment(translator, 'moreCount', { count: Number(match[1]) });
  return translated ? `${value.slice(0, match.index)}, ${translated}` : value;
}

const KNOWN_REASON_MATCHERS: ReadonlyArray<{
  re: RegExp;
  key: IDSAuditMessageKey;
  params?: (m: RegExpExecArray) => Record<string, string | number>;
}> = [
  {
    re: /^XSD character-class subtraction is not supported in JS regex$/,
    key: 'regexReasonSubtractionUnsupported',
  },
  {
    re: /^pattern ends with a lone backslash$/,
    key: 'regexReasonLoneBackslash',
  },
  {
    re: /^(\\[pP]) must be followed by \{name\}$/,
    key: 'regexReasonUnicodeEscapeMissingName',
    params: (m) => ({ escape: m[1] }),
  },
  {
    re: /^(\\[pP]\{[^}]*\}) names no Unicode block XML Schema defines$/,
    key: 'regexReasonUnknownUnicodeBlock',
    params: (m) => ({ escape: m[1] }),
  },
  {
    re: /^(\\[pP]\{[^}]*\}) is not an XSD category or block escape$/,
    key: 'regexReasonInvalidCategoryOrBlock',
    params: (m) => ({ escape: m[1] }),
  },
  {
    re: /^(\\[\s\S]) is not a valid XSD regex escape$/,
    key: 'regexReasonInvalidEscape',
    params: (m) => ({ escape: m[1] }),
  },
  {
    re: /^exceeds (\d+)-character limit$/,
    key: 'regexReasonExceedsLengthLimit',
    params: (m) => ({ limit: Number(m[1]) }),
  },
  {
    re: /^catastrophic-backtracking shape$/,
    key: 'regexReasonCatastrophicBacktracking',
  },
  {
    re: /^Parser returned a document with no root element\.$/,
    key: 'parseReasonNoRootElement',
  },
];

const DOM_PARSER_UNAVAILABLE_RE =
  /^Neither globalThis\.DOMParser nor @xmldom\/xmldom is available: ([\s\S]*)$/;
const DOM_PARSER_LOAD_FAILED_RE = /^@xmldom\/xmldom could not be loaded: ([\s\S]*)$/;

function localiseDomParserCause(cause: string, translator: TranslationService): string {
  if (cause === 'this runtime has no globalThis.DOMParser and is not Node.') {
    return translateFragment(translator, 'parseReasonDomParserNotNode') ?? cause;
  }
  if (cause === '@xmldom/xmldom did not export a DOMParser.') {
    return translateFragment(translator, 'parseReasonDomParserMissingExport') ?? cause;
  }
  if (cause === 'unknown reason') {
    return translateFragment(translator, 'parseReasonUnknown') ?? cause;
  }
  const loadMatch = DOM_PARSER_LOAD_FAILED_RE.exec(cause);
  if (loadMatch) {
    return (
      translateFragment(translator, 'parseReasonDomParserLoadFailed', {
        detail: loadMatch[1],
      }) ?? cause
    );
  }
  return cause;
}

function localiseKnownReason(reason: string, translator: TranslationService): string {
  const domMatch = DOM_PARSER_UNAVAILABLE_RE.exec(reason);
  if (domMatch) {
    const cause = localiseDomParserCause(domMatch[1], translator);
    return (
      translateFragment(translator, 'parseReasonDomParserUnavailable', { cause }) ?? reason
    );
  }
  for (const matcher of KNOWN_REASON_MATCHERS) {
    const match = matcher.re.exec(reason);
    if (!match) continue;
    const translated = translateFragment(
      translator,
      matcher.key,
      matcher.params ? matcher.params(match) : undefined
    );
    return translated ?? reason;
  }
  return reason;
}

export function localiseAuditIssues(
  issues: IDSAuditIssue[],
  translator?: TranslationService
): IDSAuditIssue[] {
  if (!translator) return issues;
  return issues.map((issue) => {
    const key = issue.detail?.key;
    if (typeof key !== 'string' || key.length === 0) return issue;
    const fullKey = `audit.${key}`;
    const params = issue.detail ? definedParams(issue.detail) : undefined;
    if (params) {
      if (typeof params.required === 'string' && params.required.includes('" or "')) {
        const orWord = translateFragment(translator, 'orConjunction');
        if (orWord) {
          params.required = params.required.replaceAll('" or "', `" ${orWord} "`);
        }
      }
      if (key === 'entityRequirementImpossible') {
        if (typeof params.required === 'string') {
          params.required = localiseMoreSuffix(params.required, translator);
        }
        if (typeof params.applicable === 'string') {
          params.applicable = localiseMoreSuffix(params.applicable, translator);
        }
      }
      if (typeof params.reason === 'string') {
        params.reason = localiseKnownReason(params.reason, translator);
      }
    }
    const translated = translator.t(
      fullKey,
      params && Object.keys(params).length > 0 ? params : undefined
    );
    if (!translated || translated === fullKey) return issue;
    return { ...issue, message: translated };
  });
}
