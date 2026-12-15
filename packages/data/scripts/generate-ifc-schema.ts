#!/usr/bin/env tsx
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Generate per-IFC-version schema data for `@ifc-lite/data` from the
 * vendored `SchemaInfo.*.g.cs` files in `scripts/upstream/`.
 *
 * Output: TypeScript modules in `src/ifc-schema/generated/` covering
 * - entities (with parent, abstract flag, predefined types, direct attrs)
 * - propertysets (with applicable entities and per-property data type)
 * - partOf relations
 * - object→type relations (`IFCWALL → IFCWALLTYPE`)
 *
 * The audit module in `@ifc-lite/ids` consumes these via `getEntities`,
 * `getPropertySets`, `getPartOfRelations` and `getObjectTypeMap`.
 *
 * Usage:
 *   pnpm --filter @ifc-lite/data run generate:ifc-schema
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findMatchingBrace,
  nextArray,
  nextString,
  sectionBounds,
  tokenise,
  type AttrRow,
  type ClassInfo,
  type DataTypeRow,
  type IfcVersion,
  type PartOfRelation,
  type PsetInfo,
  type PropertyInfo,
  type Section,
} from './generate-ifc-schema-cs.js';
import {
  VERSION_KEY,
  emitAttributes,
  emitDataTypes,
  emitEntities,
  emitPartOfRelations,
  emitPropertySets,
} from './generate-ifc-schema-emit.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const upstreamDir = path.join(here, 'upstream');
const outDir = path.join(here, '..', 'src', 'ifc-schema', 'generated');

// ---------------------------------------------------------------------------
// SchemaInfo.Schemas.g.cs parser
// ---------------------------------------------------------------------------

function parseSchemas(): Record<IfcVersion, ClassInfo[]> {
  const src = fs.readFileSync(
    path.join(upstreamDir, 'SchemaInfo.Schemas.g.cs'),
    'utf8'
  );
  const versions: Record<IfcVersion, ClassInfo[]> = {
    Ifc2x3: [],
    Ifc4: [],
    Ifc4x3: [],
  };
  const sections = sectionBounds(
    src,
    'Schemas.g.cs',
    (['Ifc2x3', 'Ifc4', 'Ifc4x3'] as IfcVersion[]).map((v) => ({
      version: v,
      marker: `GetClassesIFC${v.slice(3)}()`,
    }))
  );
  for (const sec of sections) {
    const slice = src.slice(sec.from, sec.to);
    versions[sec.version] = parseClassInfoBlock(slice);
  }
  return versions;
}

function parseClassInfoBlock(src: string): ClassInfo[] {
  const out: ClassInfo[] = [];
  // Parse each `new ClassInfo(...)` invocation by walking parens. Each
  // line in the upstream is on a single line, so split on `new ClassInfo(`
  // and read until the matching close paren.
  const marker = 'new ClassInfo(';
  let cursor = src.indexOf(marker);
  while (cursor !== -1) {
    const argStart = cursor + marker.length;
    let depth = 1;
    let i = argStart;
    while (i < src.length && depth > 0) {
      const ch = src.charAt(i);
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === '"') {
        // Skip string literals (might contain unmatched parens, though
        // in this dataset they don't).
        i++;
        while (i < src.length && src.charAt(i) !== '"') {
          if (src.charAt(i) === '\\') i++;
          i++;
        }
      }
      i++;
    }
    if (depth !== 0) break;
    const inner = src.slice(argStart, i - 1);
    out.push(parseClassInfoArgs(inner));
    cursor = src.indexOf(marker, i);
  }
  return out;
}

function parseClassInfoArgs(args: string): ClassInfo {
  // Args order: name, parent, ClassType.X, predefinedTypes, source, attrs.
  // Tokens we extract: [string(name), string(parent), array(predef),
  // string(source), array(attrs)] — `ClassType.X` is consumed by the
  // tokeniser as nothing.
  const tokens = tokenise(args);
  const name = tokens.find((t) => t.kind === 'string')?.value ?? '';
  // Strip `name` from the token stream so subsequent `string` lookups
  // don't grab the same one.
  let i = tokens.findIndex((t) => t.kind === 'string') + 1;
  const parent = nextString(tokens, i);
  i = parent.next;
  const predef = nextArray(tokens, i);
  i = predef.next;
  const source = nextString(tokens, i);
  i = source.next;
  const attrs = nextArray(tokens, i);

  const isAbstract = /ClassType\.Abstract\b/.test(args);

  return {
    name,
    parent: parent.value,
    abstract: isAbstract,
    predefinedTypes: predef.value,
    source: source.value,
    attributes: attrs.value.filter((a) => a !== ''),
  };
}

// ---------------------------------------------------------------------------
// SchemaInfo.Properties.g.cs parser
// ---------------------------------------------------------------------------

function parseProperties(): Record<IfcVersion, PsetInfo[]> {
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

  const properties = parseProperties_inner(propsBlock);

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

// ---------------------------------------------------------------------------
// SchemaInfo.Properties.g.cs parsers (per-pset and per-property items)
// ---------------------------------------------------------------------------

function parseProperties_inner(block: string): PropertyInfo[] {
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

// ---------------------------------------------------------------------------
// SchemaInfo.PartOfRelations.g.cs parser
// ---------------------------------------------------------------------------

function parsePartOfRelations(): Record<IfcVersion, PartOfRelation[]> {
  const src = fs.readFileSync(
    path.join(upstreamDir, 'SchemaInfo.PartOfRelations.g.cs'),
    'utf8'
  );
  const out: Record<IfcVersion, PartOfRelation[]> = {
    Ifc2x3: [],
    Ifc4: [],
    Ifc4x3: [],
  };
  const sections: Section[] = [
    { version: 'Ifc2x3', marker: 'IfcSchemaVersions.Ifc2x3' },
    { version: 'Ifc4', marker: 'IfcSchemaVersions.Ifc4' },
    { version: 'Ifc4x3', marker: 'IfcSchemaVersions.Ifc4x3' },
  ];
  for (const sec of sectionBounds(src, 'PartOfRelations.g.cs', sections)) {
    const slice = src.slice(sec.from, sec.to);
    const callRx = /new PartOfRelationInformation\("([^"]+)",\s*"([^"]+)",\s*"([^"]+)"\)/g;
    let m: RegExpExecArray | null;
    while ((m = callRx.exec(slice)) !== null) {
      out[sec.version].push({
        relation: m[1],
        owner: m[2],
        member: m[3],
      });
    }
  }
  // The upstream Xbim snapshot predates the IDS XSD merge of voids + fills
  // into a single `IFCRELVOIDSELEMENT IFCRELFILLSELEMENT` enumeration value
  // (issue #1205). Inject it for every version so the schema auditor accepts
  // the combined token. `owner`/`member` are both `IFCELEMENT`: the reachable
  // "whole" is the voided building element (an IfcElement, e.g. a wall) and
  // the "part" is any element on the chain (a window/door, or the opening —
  // IfcOpeningElement is itself an IfcElement subtype).
  for (const version of Object.keys(out) as IfcVersion[]) {
    if (out[version].length === 0) continue;
    out[version].push({
      relation: 'IFCRELVOIDSELEMENT IFCRELFILLSELEMENT',
      owner: 'IFCELEMENT',
      member: 'IFCELEMENT',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// SchemaInfo.ObjectTypes.g.cs parser (object → type relations)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// SchemaInfo.MeasureNames.g.cs parser (IFC dataType → backing XSD type)
// ---------------------------------------------------------------------------

function parseDataTypes(): DataTypeRow[] {
  const src = fs.readFileSync(
    path.join(upstreamDir, 'SchemaInfo.MeasureNames.g.cs'),
    'utf8'
  );
  const out: DataTypeRow[] = [];
  const marker = 'new IfcDataTypeInformation(';
  let cursor = src.indexOf(marker);
  while (cursor !== -1) {
    const argStart = cursor + marker.length;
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
      }
      i++;
    }
    if (depth !== 0) break;
    const inner = src.slice(argStart, i - 1);
    const tokens = tokenise(inner);
    const strings = tokens.filter(
      (t): t is { kind: 'string'; value: string } => t.kind === 'string'
    );
    const arrays = tokens.filter(
      (t): t is { kind: 'array'; items: string[] } => t.kind === 'array'
    );
    if (strings.length >= 2 && arrays.length >= 1) {
      const name = strings[0].value.toUpperCase();
      const versions = arrays[0].items.filter((v) =>
        ['Ifc2x3', 'Ifc4', 'Ifc4x3'].includes(v)
      ) as IfcVersion[];
      // The last quoted string in the call is the backing type; entries
      // either have 2 strings (name + backing) or many more (when a
      // nested IfcMeasureInformation sits between them).
      const backingType = strings[strings.length - 1].value;
      if (backingType.startsWith('xs:')) {
        out.push({ name, versions, backingType });
      }
    }
    cursor = src.indexOf(marker, i);
  }
  return out;
}

// ---------------------------------------------------------------------------
// SchemaInfo.Attributes.g.cs parser
// ---------------------------------------------------------------------------

function parseAttributes(): Record<IfcVersion, AttrRow[]> {
  const src = fs.readFileSync(
    path.join(upstreamDir, 'SchemaInfo.Attributes.g.cs'),
    'utf8'
  );
  const out: Record<IfcVersion, AttrRow[]> = {
    Ifc2x3: [],
    Ifc4: [],
    Ifc4x3: [],
  };
  const sections: Section[] = [
    { version: 'Ifc2x3', marker: 'GetAttributesIFC2x3' },
    // No trailing `(` needed to disambiguate from `GetAttributesIFC4x3`:
    // `indexOfMarker` already requires a non-identifier character next.
    { version: 'Ifc4', marker: 'GetAttributesIFC4' },
    { version: 'Ifc4x3', marker: 'GetAttributesIFC4x3' },
  ];
  for (const sec of sectionBounds(src, 'Attributes.g.cs', sections)) {
    const slice = src.slice(sec.from, sec.to);
    const calls = slice.split('AddAttribute(').slice(1);
    for (const call of calls) {
      // Find the matching close paren.
      let depth = 1;
      let i = 0;
      while (i < call.length && depth > 0) {
        const ch = call.charAt(i);
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        else if (ch === '"') {
          i++;
          while (i < call.length && call.charAt(i) !== '"') {
            if (call.charAt(i) === '\\') i++;
            i++;
          }
        }
        i++;
      }
      if (depth !== 0) continue;
      const args = call.slice(0, i - 1);
      const tokens = tokenise(args);
      const strings = tokens.filter(
        (t): t is { kind: 'string'; value: string } => t.kind === 'string'
      );
      const arrays = tokens.filter(
        (t): t is { kind: 'array'; items: string[] } => t.kind === 'array'
      );
      if (strings.length < 1 || arrays.length < 2) continue;
      const name = strings[0].value;
      const allEntities = arrays[1].items.map((e) => e.toUpperCase());
      const hasSimpleValue = arrays.length >= 3;
      // The 4th array (`new[] { "xs:integer", "xs:double", … }`) is
      // the union of XSD types the attribute's slot accepts across
      // the entity group in this call. Stored verbatim so consumers
      // can reason about strict-cast semantics (xs:integer rejects
      // decimal literals, etc.).
      const xsdTypes = arrays.length >= 3 ? [...arrays[2].items] : [];
      out[sec.version].push({
        name,
        entities: allEntities,
        hasSimpleValue,
        xsdTypes,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// SchemaInfo.ObjectTypes.g.cs parser (object → type relations)
// ---------------------------------------------------------------------------

function parseObjectTypes(): Record<IfcVersion, [string, string][]> {
  const src = fs.readFileSync(
    path.join(upstreamDir, 'SchemaInfo.ObjectTypes.g.cs'),
    'utf8'
  );
  const out: Record<IfcVersion, [string, string][]> = {
    Ifc2x3: [],
    Ifc4: [],
    Ifc4x3: [],
  };
  // Unlike the other SchemaInfo.*.g.cs sources, the upstream ObjectTypes
  // file has no `GetRelationTypesIFC2x3` method at all — IFC2X3 genuinely
  // contributes 0 obj→type pairs, so a missing marker there is expected
  // and must not throw the way it does in the sibling parsers below. The
  // IFC4 and IFC4X3 methods do exist, so a missing marker for those is a
  // drifted upstream, not an absence — hence `optional`.
  const sections: Section[] = [
    { version: 'Ifc2x3', marker: 'GetRelationTypesIFC2x3', optional: true },
    { version: 'Ifc4', marker: 'GetRelationTypesIFC4' },
    { version: 'Ifc4x3', marker: 'GetRelationTypesIFC4x3' },
  ];
  for (const sec of sectionBounds(src, 'ObjectTypes.g.cs', sections)) {
    const slice = src.slice(sec.from, sec.to);
    const callRx = /AddRelationType\("([^"]+)",\s*"([^"]+)"\)/g;
    let m: RegExpExecArray | null;
    while ((m = callRx.exec(slice)) !== null) {
      out[sec.version].push([m[1], m[2]]);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(): void {
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  console.log('Parsing upstream IDS-Audit-tool schema data…');
  const classes = parseSchemas();
  const psets = parseProperties();
  const relations = parsePartOfRelations();
  const objectTypes = parseObjectTypes();
  const dataTypes = parseDataTypes();
  const attrs = parseAttributes();

  for (const [v, list] of Object.entries(classes) as [IfcVersion, ClassInfo[]][]) {
    console.log(`  ${VERSION_KEY[v]}: ${list.length} entities, ${psets[v].length} psets, ${relations[v].length} partOf relations, ${objectTypes[v].length} obj→type pairs`);
  }
  console.log('Emitting TypeScript modules…');
  emitEntities(outDir, classes, objectTypes);
  emitPropertySets(outDir, psets);
  emitPartOfRelations(outDir, relations);
  emitDataTypes(outDir, dataTypes);
  emitAttributes(outDir, attrs);
  console.log('Done.');
}

main();
