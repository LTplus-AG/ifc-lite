/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IDSAuditIssue } from '../types.js';

/** Check required values against the raw XML, where parser placeholders are distinguishable. */
export function checkInfoTitlePresence(root: Element, issues: IDSAuditIssue[]): void {
  const infos = childElements(root).filter(
    (child) => (child.localName ?? '').toLowerCase() === 'info'
  );
  const hasTitle = infos.some((info) =>
    childElements(info).some(
      (child) =>
        (child.localName ?? '').toLowerCase() === 'title' &&
        (child.textContent ?? '').trim()
    )
  );
  if (hasTitle) return;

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
  const name = Array.from(el.attributes).find((attr) => attr.name === 'name')?.value;
  if (name?.trim()) return;
  issues.push({
    severity: 'error',
    code: 'E_XSD_REQUIRED_ATTR',
    message: 'specification is missing a non-empty @name attribute',
    path: `${path}.name`,
  });
}

export function childElements(el: Element): Element[] {
  // Some xmldom versions populate `children`; others only `childNodes`.
  if (el.children && el.children.length !== undefined) {
    return Array.from(el.children) as Element[];
  }
  const out: Element[] = [];
  const nodes = el.childNodes ?? [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i] as Node;
    if (node && node.nodeType === 1) out.push(node as Element);
  }
  return out;
}
