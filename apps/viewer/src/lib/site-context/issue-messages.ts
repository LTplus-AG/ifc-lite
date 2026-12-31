/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The remarks of the site context sources in the language of the user.
 *
 * The sources write English, partly in workers and into the files of loaded layers, and one issue code
 * covers several messages. So the message itself finds its translation: the English catalogue texts are
 * its patterns. A text no pattern knows stays as its source wrote it.
 */

import { getLocale, registerEnglish } from '@/i18n';
import { siteIssuesEn } from '@/i18n/catalogues/site-issues.en';
import { resolve } from '@/i18n/registry';
import type { TranslationParameter } from '@/i18n/types';
import type { Translate } from '../refusal';

registerEnglish(siteIssuesEn);

type IssueKey = keyof typeof siteIssuesEn;

/** Placeholders for amounts, which also choose the plural form. */
const AMOUNTS: ReadonlySet<string> = new Set([
  'count', 'total', 'extruded', 'estimated', 'grounded', 'spacing', 'status', 'windows', 'requests',
]);
/** Placeholders for comma-separated numeric totals (e.g. "12" or "12, 14"), kept as written text. */
const AMOUNT_LISTS: ReadonlySet<string> = new Set(['matches']);

interface Pattern {
  key: IssueKey;
  names: string[];
  source: string;
  whole: RegExp;
}

let patterns: Pattern[] | undefined;

function issuePatterns(): Pattern[] {
  patterns ??= (Object.keys(siteIssuesEn) as IssueKey[]).map(key => {
    const names: string[] = [];
    // Odd parts are the placeholder names.
    const source = siteIssuesEn[key].split(/\{(\w+)\}/).map((part, index) => {
      if (index % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      names.push(part);
      return AMOUNTS.has(part)
        ? '(\\d+(?:\\.\\d+)?)'
        : AMOUNT_LISTS.has(part)
          ? '(\\d+(?:,\\s*\\d+)*)'
          : '(.+)';
    }).join('');
    return { key, names, source, whole: new RegExp(`^${source}$`, 's') };
  });
  return patterns;
}

function translate({ key, names }: Pattern, values: readonly string[], t: Translate): string {
  const params: Record<string, TranslationParameter> = {};
  names.forEach((name, index) => {
    // A cause can be one of these messages itself.
    params[name] = AMOUNTS.has(name)
      ? Number(values[index])
      : AMOUNT_LISTS.has(name)
        ? values[index]
        : issueText(values[index], t);
  });
  return t(key, params);
}

/** The phrases that only complete another message, and are too short to look for within a text. */
const isCause = (key: IssueKey) => key.startsWith('siteContext.issue.bag.cause');

/** `message` in the current language, or unchanged where it is not a known one. */
export function issueText(message: string, t: Translate = resolve): string {
  if (getLocale() === 'en') return message;
  for (const pattern of issuePatterns()) {
    const match = pattern.whole.exec(message);
    if (match) return translate(pattern, match.slice(1), t);
  }
  // A failed load reports the failures of all its sources in one text.
  let text = message;
  for (const pattern of issuePatterns()) {
    if (isCause(pattern.key) || pattern.names.some(name => !AMOUNTS.has(name) && !AMOUNT_LISTS.has(name))) continue;
    text = text.replace(new RegExp(pattern.source, 'g'), (...match: string[]) => translate(pattern, match.slice(1, 1 + pattern.names.length), t));
  }
  return text;
}
