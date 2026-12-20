/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Structural element shape enforcement and XML DOM helpers for the IDS 1.0/1.1
 * XSD shape walker (`audit/structural/index.ts`).
 */

import { formatAuditMessage } from '../messages.js';
import type { IDSAuditIssue } from '../types.js';
import type { ElementShape } from './shapes.js';

export const XS_NS = 'http://www.w3.org/2001/XMLSchema';

// `xmlns`, `xmlns:*`, `xsi:*`, `xml:*` are tolerated as global hooks —
// they're not specific to any IDS element but XML allows them anywhere.
const TOLERATED_GLOBAL_ATTR_PREFIXES = new Set(['xmlns', 'xsi', 'xml']);

// ---------------------------------------------------------------------------
// Shape enforcement primitives
// ---------------------------------------------------------------------------

export function checkShape(
  el: Element,
  shape: ElementShape,
  path: string,
  issues: IDSAuditIssue[]
): void {
  // Attributes
  const allowedAttrs = new Set(shape.attrs.map((a) => a.toLowerCase()));
  for (const attr of Array.from(el.attributes ?? [])) {
    if (isNamespaceAttribute(attr)) continue;
    const name = attr.nodeName ?? '';
    if (isToleratedGlobalAttr(name)) continue;
    const rawLocalName = attr.localName ?? attr.nodeName ?? '';
    // happy-dom sometimes keeps the prefix (e.g. `xsi:schemaLocation`)
    // in localName with namespaceURI=null. Strip the prefix before
    // matching shape rules.
    const colonIdx = rawLocalName.indexOf(':');
    const localName =
      colonIdx === -1
        ? rawLocalName.toLowerCase()
        : rawLocalName.slice(colonIdx + 1).toLowerCase();
    const prefix =
      colonIdx === -1 ? '' : rawLocalName.slice(0, colonIdx).toLowerCase();
    // `xmlns="..."` and `xmlns:*` declarations.
    if (!localName || localName === 'xmlns' || prefix === 'xmlns') continue;
    // Globally tolerated XML/XSI attributes (e.g. xsi:schemaLocation,
    // xml:lang) when the prefix is known.
    if (TOLERATED_GLOBAL_ATTR_PREFIXES.has(prefix)) continue;
    if (!allowedAttrs.has(localName)) {
      const detail = {
        key: 'unexpectedAttribute',
        attribute: rawLocalName,
        element: el.localName ?? '',
      } as const;
      issues.push({
        severity: 'error',
        code: 'E_XSD_STRUCTURE',
        message: formatAuditMessage('unexpectedAttribute', detail),
        path,
        detail,
      });
    }
  }
  // Required attributes
  if (shape.requiredAttrs) {
    for (const req of shape.requiredAttrs) {
      if (!hasAttribute(el, req)) {
        const detail = {
          key: 'missingRequiredAttr',
          attribute: req,
          element: el.localName ?? '',
        } as const;
        issues.push({
          severity: 'error',
          code: 'E_XSD_REQUIRED_ATTR',
          message: formatAuditMessage('missingRequiredAttr', detail),
          path,
          detail,
        });
      }
    }
  }
  // Children
  const allowedChildren = new Set(shape.children.map((c) => c.toLowerCase()));
  const allowedXsChildren = new Set(
    (shape.xsChildren ?? []).map((c) => c.toLowerCase())
  );
  for (const child of childElements(el)) {
    const ln = (child.localName ?? '').toLowerCase();
    const isXs = child.namespaceURI === XS_NS;
    if (isXs) {
      if (!allowedXsChildren.has(ln)) {
        const detail = {
          key: 'unexpectedXsdChild',
          child: `xs:${ln}`,
          parent: el.localName ?? '',
        } as const;
        issues.push({
          severity: 'error',
          code: 'E_XSD_STRUCTURE',
          message: formatAuditMessage('unexpectedXsdChild', detail),
          path,
          detail,
        });
      }
      continue;
    }
    if (!allowedChildren.has(ln)) {
      const detail = {
        key: 'unexpectedChild',
        child: child.localName ?? '',
        parent: el.localName ?? '',
      } as const;
      issues.push({
        severity: 'error',
        code: 'E_XSD_STRUCTURE',
        message: formatAuditMessage('unexpectedChild', detail),
        path,
        detail,
      });
    }
  }
  if (shape.textOnly) {
    // Element should have no element children — text already checked
    // implicitly by children loop above.
  }
}

function hasAttribute(el: Element, name: string): boolean {
  if (typeof el.hasAttribute === 'function' && el.hasAttribute(name))
    return true;
  // xmldom returns attribute objects under `attributes`; iterate.
  for (const attr of Array.from(el.attributes ?? [])) {
    const ln = (attr.localName ?? attr.nodeName ?? '').toLowerCase();
    if (ln === name.toLowerCase()) return true;
  }
  return false;
}

function isToleratedGlobalAttr(name: string): boolean {
  if (!name) return false;
  if (name === 'xmlns') return true;
  const colon = name.indexOf(':');
  if (colon === -1) return false;
  return TOLERATED_GLOBAL_ATTR_PREFIXES.has(name.slice(0, colon));
}

/**
 * XML and XML-derived namespaces whose attributes are tolerated on any
 * IDS element regardless of the element's shape — `xmlns`, `xml:lang`,
 * `xsi:schemaLocation`, etc.
 */
const TOLERATED_ATTR_NAMESPACES = new Set([
  'http://www.w3.org/2000/xmlns/',
  'http://www.w3.org/XML/1998/namespace',
  'http://www.w3.org/2001/XMLSchema-instance',
]);

function isNamespaceAttribute(attr: Attr): boolean {
  return (
    attr.namespaceURI !== null &&
    TOLERATED_ATTR_NAMESPACES.has(attr.namespaceURI)
  );
}

export function childElements(el: Element): Element[] {
  // Some xmldom versions populate `children`; others only `childNodes`.
  if (el.children && el.children.length !== undefined) {
    return Array.from(el.children) as Element[];
  }
  const out: Element[] = [];
  const nodes = el.childNodes ?? [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i] as Node;
    if (n && n.nodeType === 1) out.push(n as Element);
  }
  return out;
}
