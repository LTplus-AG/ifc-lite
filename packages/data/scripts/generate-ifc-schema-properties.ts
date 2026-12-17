/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Parser for upstream `SchemaInfo.Properties.g.cs` (per-IFC-version property
 * sets and their property definitions). Extracted from `generate-ifc-schema.ts`
 * under the module-size budget.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  findMatchingBrace,
  sectionBounds,
  tokenise,
  type IfcVersion,
  type PropertyInfo,
  type PsetInfo,
} from './generate-ifc-schema-cs.js';

export function parseProperties(upstreamDir: string): Record<IfcVersion, PsetInfo[]> {
  const src = fs.readFileSync(
    path.join(upstreamDir, 'SchemaInfo.Properties.g.cs'),
    'utf8'
  );
  const out: Record<IfcVersion, PsetInfo[]> = {
    Ifc2x3: [],
    Ifc4: [],
    Ifc4x3: [],
  };
  for (const sec of sectionBounds(
    src,
    'Properties.g.cs',
    (['Ifc2x3', 'Ifc4', 'Ifc4x3'] as IfcVersion[]).map((v) => ({
      version: v,
      marker: `GetPropertiesIFC${v.slice(3)}`,
    }))
  )) {
    out[sec.version] = parsePropertyBlock(src.slice(sec.from, sec.to));
  }
  return out;
}

function parsePropertyBlock(src: string): PsetInfo[] {
  const out: PsetInfo[] = [];
  const marker = 'new PropertySetInfo(';
  let cursor = src.indexOf(marker);
  while (cursor !== -1) {
    const argStart = cursor + marker.length;
    // Find the matching close paren — this invocation is multi-line and
    // contains many nested `new XxxPropertyType(...)` calls, so we walk
    // depth properly.
    let depth = 1;
    let i = argStart;
    while (i < src.length && depth > 0) {
      const ch = src.charAt(i);
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === '"') {
        i++;
        while (i < src.length && src.charAt(i) !== '"') {
          if (src.charAt(i) === '\\') i++;
          i++;
        }
      } else if (ch === '/' && src.charAt(i + 1) === '/') {
        // Skip line comments.
        while (i < src.length && src.charAt(i) !== '\n') i++;
      }
      i++;
    }
    if (depth !== 0) break;
    const inner = src.slice(argStart, i - 1);
    const parsed = parsePsetArgs(inner);
    if (parsed) out.push(parsed);
    cursor = src.indexOf(marker, i);
  }
  return out;
}

function parsePsetArgs(args: string): PsetInfo | null {
  // The pset call shape:
  //   new PropertySetInfo("Name", new IPropertyTypeInfo[] { ... },
  //       new[] { "IfcWall", ... });
  // Pull out the pset name (1st quoted string), the property-type array,
  // and the applicable-entities array.
  const nameMatch = args.match(/"([^"\\]*(?:\\.[^"\\]*)*)"/);
  if (!nameMatch) return null;
  const name = nameMatch[1];
  const afterName = args.slice(nameMatch.index! + nameMatch[0].length);

  // First find the IPropertyTypeInfo[] block — between `new IPropertyTypeInfo[] {`
  // and the matching `}`. The opening sequence may have arbitrary
  // whitespace between the type and the brace.
  const headRx = /new\s+IPropertyTypeInfo\s*\[\s*\]\s*\{/;
  const headMatch = afterName.match(headRx);
  let propsBlock = '';
  let afterPropsBlock = afterName;
  if (headMatch && headMatch.index !== undefined) {
    const openBrace = headMatch.index + headMatch[0].length - 1;
    const close = findMatchingBrace(afterName, openBrace);
    if (close !== -1) {
      propsBlock = afterName.slice(openBrace + 1, close);
      afterPropsBlock = afterName.slice(close + 1);
    }
  }

  const properties = parsePropertiesInner(propsBlock);

  // Last `new[] { ... }` (or equivalent) is the applicable-entities
  // array. Use the tokeniser so we ignore strings that live inside
  // `Definition = "..."` initialisers.
  const tail = tokenise(afterPropsBlock);
  let applicableEntities: string[] = [];
  for (const t of tail) {
    if (t.kind === 'array') applicableEntities = t.items;
  }
  return { name, properties, applicableEntities };
}

function parsePropertiesInner(block: string): PropertyInfo[] {
  const out: PropertyInfo[] = [];
  const propMarkers = [
    'SingleValuePropertyType',
    'EnumerationPropertyType',
    'ListPropertyType',
    'BoundedPropertyType',
    'ReferencePropertyType',
    'TableValuePropertyType',
    'ComplexPropertyType',
  ];
  // Split on each "new XxxPropertyType(" call.
  const callRx = new RegExp(
    `new\\s+(${propMarkers.join('|')})\\(`,
    'g'
  );
  let m: RegExpExecArray | null;
  while ((m = callRx.exec(block)) !== null) {
    const kind = m[1];
    const argStart = m.index + m[0].length;
    let depth = 1;
    let i = argStart;
    while (i < block.length && depth > 0) {
      const ch = block.charAt(i);
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === '"') {
        i++;
        while (i < block.length && block.charAt(i) !== '"') {
          if (block.charAt(i) === '\\') i++;
          i++;
        }
      }
      i++;
    }
    if (depth !== 0) break;
    const inner = block.slice(argStart, i - 1);
    const parsed = parsePropertyCall(kind, inner);
    if (parsed) out.push(parsed);
  }
  return out;
}

function parsePropertyCall(
  kind: string,
  args: string
): PropertyInfo | null {
  const tokens = tokenise(args);
  const strings = tokens
    .filter((t): t is { kind: 'string'; value: string } => t.kind === 'string')
    .map((t) => t.value);
  const arrays = tokens
    .filter((t): t is { kind: 'array'; items: string[] } => t.kind === 'array')
    .map((t) => t.items);
  const name = strings[0];
  if (!name) return null;
  switch (kind) {
    case 'SingleValuePropertyType':
      return { name, kind: 'single', dataType: strings[1] };
    case 'EnumerationPropertyType':
      return { name, kind: 'enumeration', enumeration: arrays[0] ?? [] };
    case 'ListPropertyType':
      return { name, kind: 'list', dataType: strings[1] };
    case 'BoundedPropertyType':
      return { name, kind: 'bounded', dataType: strings[1] };
    case 'ReferencePropertyType':
      return { name, kind: 'reference', dataType: strings[1] };
    default:
      return { name, kind: 'unknown' };
  }
}
