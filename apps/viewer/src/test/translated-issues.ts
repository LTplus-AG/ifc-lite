/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import de from '@/i18n/locales/de';
import { getLocale, registerLocale, setLocale } from '@/i18n';
import { resolve } from '@/i18n/registry';
import { shownIssue, type ViewerSiteIssue } from '@/lib/site-context/shown-issue';

/**
 * What a source really reported still finds its translation. The catalogue holds the sources' English
 * sentences word for word, so a source that rewords one would otherwise fall back to English unnoticed.
 */
export function assertIssuesTranslated(issues: ReadonlyArray<ViewerSiteIssue>): void {
  assert.ok(issues.length > 0, 'the source reported something');
  const locale = getLocale();
  registerLocale('de', de);
  setLocale('de');
  try {
    for (const issue of issues) {
      assert.notEqual(shownIssue(issue, resolve), issue.message, `no translation for: ${issue.message}`);
    }
  } finally {
    setLocale(locale);
  }
}
