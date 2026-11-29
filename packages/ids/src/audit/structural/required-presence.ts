/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IDSAuditIssue } from '../types.js';

/** Check required values against the raw XML, where parser placeholders are distinguishable. */
export function checkInfoTitlePresence(el: Element, issues: IDSAuditIssue[]): void {
  const title = Array.from(el.children).find(
    (child) => (child.localName ?? '').toLowerCase() === 'title'
  );
  if (title && (title.textContent ?? '').trim()) return;

  // The parser substitutes "Untitled IDS" when the source title is absent
  // or empty. A literal with that value is still valid author content.
  issues.push({
    severity: 'warning',
    code: 'E_XSD_REQUIRED_ATTR',
    message: 'IDS document is missing a non-empty <info><title> element',
    path: 'info.title',
  });
}

/** Check a specification name without mistaking its parser placeholder for authored text. */
export function checkSpecificationNamePresence(
  el: Element,
  path: string,
  issues: IDSAuditIssue[]
): void {
  if (!el.hasAttribute('name') || (el.getAttribute('name') ?? '').trim()) return;
  issues.push({
    severity: 'error',
    code: 'E_XSD_REQUIRED_ATTR',
    message: 'specification is missing a non-empty @name attribute',
    path: `${path}.name`,
  });
}
