/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR, type IfcxFile } from '@ifc-lite/ifcx';

const names = ['PredefinedType', 'ObjectType', 'ElementType'] as const;
type ClassAttributes = Partial<Record<typeof names[number], string | null>> & { ifcType?: string };

export function classCode(value: unknown): string | undefined {
  return value && typeof value === 'object' && 'code' in value && typeof value.code === 'string'
    ? value.code : undefined;
}

/**
 * Keep the latest opinion per attribute in this session's layers (#15380).
 * extractStackState drops nulls, but a rejected edit may need to undo a
 * published clear. A missing key has no effect on the base.
 */
export function publishedClassAttributes(files: readonly IfcxFile[], pathOf: (id: number) => string | undefined) {
  const byPath = new Map<string, ClassAttributes>();
  for (const file of files) {
    for (const { path, attributes } of file.data) {
      if (!attributes) continue;
      // A later draft may contain only attribute edits, without the original retype.
      const cls = attributes[ATTR.CLASS];
      if (cls !== undefined) {
        const row: ClassAttributes = byPath.get(path) ?? {};
        const code = classCode(cls);
        if (code === undefined) delete row.ifcType;
        else row.ifcType = code;
        byPath.set(path, row);
      }
      for (const name of names) {
        const value = attributes[`${ATTR.PROP_PREFIX}${name}`];
        if (typeof value !== 'string' && value !== null) continue;
        const row: ClassAttributes = byPath.get(path) ?? {};
        row[name] = value;
        byPath.set(path, row);
      }
    }
  }
  return (expressId: number) => {
    const path = pathOf(expressId);
    return path === undefined ? undefined : byPath.get(path);
  };
}
