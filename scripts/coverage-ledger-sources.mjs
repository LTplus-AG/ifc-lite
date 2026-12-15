/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Text parsers for three of the coverage ledger's columns. Each takes the
 * source text the generator read and returns what it names; the generator
 * owns the paths and the vacuity guards.
 */

/** relationships: the `IfcRel*` classes relationship-type.ts's `NAMES` map
 *  (behind `relationshipTypeName()`) maps a `RelationshipType` member to.
 *  #4205 moved this map there from relationship-graph.ts's `RelationshipTypeToString`. */
export function extractRelationshipClasses(src) {
  const start = src.indexOf('export function relationshipTypeName');
  if (start === -1) throw new Error('coverage-ledger: relationshipTypeName not found in relationship-type.ts');
  const namesStart = src.indexOf('const NAMES:');
  const close = src.indexOf('};', namesStart);
  if (namesStart === -1 || namesStart > start || close === -1) {
    throw new Error('coverage-ledger: could not bound the `NAMES` map ahead of relationshipTypeName');
  }
  const body = src.slice(namesStart, close);
  return new Set([...body.matchAll(/:\s*'(IfcRel[A-Za-z0-9]+)'/g)].map((m) => m[1]));
}

// The slot table is declared once through `processor_families! { schema; ... }`
// (#7955 C1): each `Family => [IfcA, IfcB] => constructor;` row is one TYPES
// slot. The macro_rules definition itself only carries `$ifc_type`
// placeholders, so only the invocation is read.
export function extractGeometryTypes(src) {
  const start = src.indexOf('processor_families! {');
  if (start === -1) throw new Error('coverage-ledger: `processor_families! {` invocation not found in processor_registry.rs');
  const close = src.indexOf('\n}', start);
  if (close === -1) throw new Error('coverage-ledger: could not bound the processor_families! invocation');
  const body = src.slice(start, close).replace(/\/\/[^\n]*/g, '');
  const types = new Set();
  for (const row of body.matchAll(/=>\s*\[([^\]]*)\]\s*=>/g)) {
    for (const name of row[1].matchAll(/\b(Ifc\w+)/g)) types.add(name[1].toUpperCase());
  }
  return types;
}

/** convertible: one of schema-converter.ts's `[['IFCA', 'IFCB'], ...]` rename maps. */
export function extractRenameMap(src, constName) {
  const start = src.indexOf(`const ${constName}`);
  if (start === -1) throw new Error(`coverage-ledger: const ${constName} not found in schema-converter.ts`);
  const open = src.indexOf('[', src.indexOf('=', start));
  const close = src.indexOf(']);', open);
  if (open === -1 || close === -1) throw new Error(`coverage-ledger: could not bound ${constName}`);
  const body = src.slice(open, close);
  const map = new Map();
  for (const m of body.matchAll(/\['(IFC[A-Z0-9]+)',\s*'(IFC[A-Z0-9]+)'\]/g)) {
    map.set(m[1], m[2]);
  }
  return map;
}
