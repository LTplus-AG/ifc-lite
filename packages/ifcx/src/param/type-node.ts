/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expandTypeNamesToDescendants } from '@ifc-lite/data';
import { ATTR, type ComposedNode } from '../types.js';
import { ownKeys } from './carrier.js';
import { paramRecord } from './inputs-hash.js';

const TYPE_KEYS = ['ifcxparam::row', 'ifcxparam::catalog'];

function classCode(node: ComposedNode | undefined): string | undefined {
  const code = paramRecord(node?.attributes.get(ATTR.CLASS))?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Every class the bundled IFC schema puts under `IfcTypeObject`, `IfcDoorStyle` included. */
let typeClasses: ReadonlySet<string> | undefined;
function isTypeClass(code: string): boolean {
  typeClasses ??= new Set(expandTypeNamesToDescendants(['IfcTypeObject'], 'IFC4X3'));
  return typeClasses.has(code.toUpperCase());
}

/**
 * The edge through which an occurrence inherits its type, named after its class: drop `Ifc`, lower-case the first
 * letter, append `Type` (`IfcSanitaryTerminal` gives `sanitaryTerminalType`). Another name that ends in `Type`, such
 * as `prototypeType`, says nothing about its target.
 */
function typeEdgeOf(code: string | undefined): string | undefined {
  return code && /^Ifc./.test(code) ? `${code[3].toLowerCase()}${code.slice(4)}Type` : undefined;
}

/** The path of the type a node is an occurrence of. */
export function typePathOf(node: ComposedNode): string | undefined {
  const edge = typeEdgeOf(classCode(node));
  const target = edge && node.inherits && Object.hasOwn(node.inherits, edge) ? node.inherits[edge] : undefined;
  return target === node.path ? undefined : target;
}

/**
 * The type nodes by path, as the ifcx-param carrier defines them, with the IFC class of the type. A type node is
 * - a node with a type class (`IfcValveType`), which is never placed, whatever it inherits,
 * - a node an occurrence inherits through its type edge, or
 * - a node with `ifcxparam::row` or `ifcxparam::catalog` of its own and no `*Type` edge.
 *
 * A classed node counts for the last two only if IFC has a type class for it, since otherwise it stays an element.
 * A type node without a class has the value `undefined`: it is no IFC entity, but its geometry is a type's too.
 */
export function typeNodes(composed: ReadonlyMap<string, ComposedNode>): Map<string, string | undefined> {
  const types = new Map<string, string | undefined>();
  const add = (path: string): void => {
    const code = classCode(composed.get(path));
    const typeClass = code && (isTypeClass(code) ? code : `${code}Type`);
    if (!typeClass || isTypeClass(typeClass)) types.set(path, typeClass);
  };
  for (const node of composed.values()) {
    const code = classCode(node);
    if (code && isTypeClass(code)) add(node.path);
    const type = typePathOf(node);
    if (type !== undefined) add(type);
    if (Object.keys(node.inherits ?? {}).some(edge => edge.endsWith('Type'))) continue;
    const own = ownKeys(node);
    if (TYPE_KEYS.some(key => own.has(key))) add(node.path);
  }
  return types;
}
