/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-concept type-name extractors for scripts/check-server-browser-type-parity.mjs.
 * Split out purely to stay under the module-size budget (AGENTS.md: "Prefer
 * splitting to allowlisting") — these are read together with the allowlist
 * and CLI in the parent file, which explains WHY this shape exists at all.
 *
 * Each `rustX`/`tsX` pair extracts the set of IFC type-name string literals
 * one side's source switches on for one concept. See the parent file's
 * header for the overall approach and its limits.
 */

import { join } from 'node:path';
import { createRequire } from 'node:module';
import { loadHierarchySchemaModule } from './hierarchy-schema-loader.mjs';

// The DEFAULT for `tsRelationshipTypes`' `repoRoot` option — callers (the
// real checker, or a test driving it under `--root`) may pass their own.
// Deliberately `process.cwd()`, not a path derived from this file's own
// `import.meta.url`: the checker (like every script in this repo, per its
// own usage line) is always run from the repo root, and `dist/` is a
// property of the ACTUAL repo, not of wherever this module happens to be
// copied to (`check-server-browser-type-parity.test.mjs`'s
// "mutation control" case runs a copy of this whole file from a scripts/lib
// copy under a temp dir — deriving from `import.meta.url` there would point
// at the temp dir, which has no `packages/parser/dist/` at all).
const REPO_ROOT = process.cwd();
// Mutation harnesses copy this module outside the workspace; resolve the
// compiler from the invoking checkout, as with its built parser schema.
const ts = createRequire(join(REPO_ROOT, 'package.json'))('typescript');

/** Strips `/* … *‍/` and `//` comments — symmetric on both languages, same
 * naive strip `check-clash-degenerate-reason-parity.mjs` uses. Neither
 * source's relevant string literals contain `//`, so nothing real is eaten. */
export function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** Thrown by an extractor that has detected a shape it cannot be sure it read
 * completely (see below) — a distinct failure mode from "found zero types"
 * (the existing vacuity guard): the extractor DID find types, but a sibling
 * binding it does not know how to read exists alongside the one it does, so
 * its result may silently be missing whatever that sibling carries. Caught
 * by `checkConcept` in the parent script and reported loudly rather than
 * compared as if it were complete. */
export class ExtractorUnderReadError extends Error {}

/**
 * Guards the exact silent-pass shape found in review of #3979: the Rust
 * `rel_types` extractor (and its TS mirror, the three `*_REL_TYPES` Sets
 * below) only reads ONE bounded region. A later patch that adds a genuinely
 * new set of types via a SIBLING binding — e.g.
 * `let extra_rel_types = [...]` next to `let rel_types = [...]` — is
 * syntactically ordinary and would compile/run fine, but this extractor
 * would never see the new types at all: verified in an isolated repro
 * (`--root /tmp/parity-test2`) that adding such a sibling array stays GREEN
 * even though the server now genuinely handles a type the allowlist still
 * lists as a Rust-side gap. Rather than parsing Rust properly (out of
 * scope), this scans the WHOLE stripped source for any OTHER binding that
 * matches `bindingPattern`, is not in `recognizedNames`, and whose captured
 * body contains at least one string literal shaped like an IFC type name —
 * and refuses to guess by throwing instead of silently under-reporting.
 *
 * `nameFilter` narrows `bindingPattern` matches to those actually worth
 * inspecting (e.g. only names containing `REL_TYPES`): several *_TYPES sets
 * in these same files are legitimately unrelated concepts (geometry types,
 * spatial types, property container types), and scanning every binding for
 * "contains an uppercase quoted literal" would flag all of them, which would
 * make the real, unmutated tree fail this check — the one control this
 * hardening must never break.
 */
export function assertNoUnrecognizedSiblingBindings(
  code,
  { bindingPattern, valuePattern, nameFilter, recognizedNames, label },
) {
  for (const m of code.matchAll(bindingPattern)) {
    const name = m[1];
    const body = m[2];
    if (recognizedNames.includes(name)) continue;
    if (nameFilter && !nameFilter.test(name)) continue;
    if (valuePattern.test(body)) {
      throw new ExtractorUnderReadError(
        `${label}: found a binding \`${name}\` alongside the recognized one(s) (${recognizedNames.join(', ')}) that looks like it carries IFC type name literals this extractor does not read. The extractor may be under-reading; update it.`,
      );
    }
  }
}

/** Extracts every relationship type of the committed slot vector
 * (`apps/server/tests/golden/relationship-slots.json`). The Rust server gates
 * relationship extraction through core's registry (`RelSlots::for_type`, C6-4);
 * the Rust test `slots_tests.rs` pins that lookup to this vector row for row,
 * and `relationship-schema-slots.test.ts` pins the TS plan to it, so the
 * vector is the executable coverage surface of the Rust side. Unparseable
 * text yields an empty set, which the vacuity guard reports. */
export function rustRelationshipTypes(src) {
  let doc;
  try {
    doc = JSON.parse(src);
  } catch {
    return new Set();
  }
  const slots = doc && typeof doc === 'object' ? doc.slots : undefined;
  if (!slots || typeof slots !== 'object') return new Set();
  return new Set(Object.keys(slots).filter((key) => /^IFCREL[A-Z0-9]+$/.test(key)));
}

/** Union of the three Sets that gate what the TS columnar parser collects as
 * a relationship edge: HIERARCHY_REL_TYPES (the eager index-time gate),
 * PROPERTY_REL_TYPES and ASSOCIATION_REL_TYPES (the on-demand gates for
 * property/material/classification/document rels). Together these are the
 * TS-side analogue of the Rust `rel_types` array — one flat list of every
 * IfcRel* type the parser is willing to route to a relationship extractor. */
// HIERARCHY_REL_TYPES stopped being a literal array at #4205: it is now
// `new Set([...getAllConcreteRelationshipTypes()].filter(t =>
// !NON_HIERARCHY_REL_TYPES.has(t)))` (returned by `buildHierarchyRelTypes()`
// since it is built on first use), a schema-derived set with no string
// literals in columnar-parser-indexes.ts at all — the literal-array regex
// below simply never matches it and (before this fix) the loop silently
// `continue`d past it, dropping every type ONLY reachable through
// HIERARCHY_REL_TYPES (IFCRELAGGREGATES, IFCRELDEFINESBYTYPE, ... — the
// exact 9 types check-server-browser-type-parity started reporting as
// "server has, TS doesn't" on #4672). Recognized here by name so a
// genuinely different 4th derived shape still falls through to the
// under-read guard below instead of being silently assumed equivalent.
const HIERARCHY_DERIVED_MARKER = /getAllConcreteRelationshipTypes\(\)/;

/** Resolves the schema-derived HIERARCHY_REL_TYPES contents from the BUILT
 * package rather than re-deriving the walk over `allAttributes` here (that
 * would be a second copy of `computeSlotPlan`'s logic, exactly the
 * duplication AGENTS.md's generator rules warn against) — `packages/parser`
 * is guaranteed built before this checker runs (the `node-tests` CI job
 * `needs: [changes, build]` and downloads `build-output` into `packages/`
 * first). Local runs need `pnpm build` (or `pnpm --filter @ifc-lite/parser
 * build`) first for the same reason any other dist-consuming check does.
 *
 * `sourcePath` is a TEST-ONLY escape hatch (see
 * `hierarchy-schema-loader.mjs`, and #4672): it lets
 * `check-server-browser-type-parity.test.mjs` prove a mutation to the REAL
 * `getAllConcreteRelationshipTypes()` walk turns this gate red, without
 * rebuilding `dist/` or re-deriving the walk under test. The real checker
 * never passes it, so this parameter changes nothing about the path above. */
function schemaDerivedHierarchyRelTypes(repoRoot, { sourcePath } = {}) {
  const distPath = join(repoRoot, 'packages/parser/dist/relationship-schema-slots.js');
  let mod;
  try {
    mod = loadHierarchySchemaModule({ distPath, sourcePath });
  } catch (e) {
    throw new ExtractorUnderReadError(
      `tsRelationshipTypes: HIERARCHY_REL_TYPES is schema-derived (getAllConcreteRelationshipTypes()) but ${sourcePath ?? distPath} could not be loaded — build @ifc-lite/parser first (pnpm build). (${e.message})`,
    );
  }
  if (typeof mod.getAllConcreteRelationshipTypes !== 'function') {
    throw new ExtractorUnderReadError(
      `tsRelationshipTypes: ${sourcePath ?? distPath} no longer exports getAllConcreteRelationshipTypes() — the extractor is under-reading a renamed/moved export.`,
    );
  }
  return mod.getAllConcreteRelationshipTypes();
}

/** `HIERARCHY_REL_TYPES` -> `buildHierarchyRelTypes`: the builder a lazily
 * built gate set is written as (the parser's hierarchy gate since the schema
 * registries are decoded on first use: it is built on first call, not when
 * the module loads). Its `return new Set([...])` is read exactly like the
 * literal `export const NAME = new Set([...])` form. */
export function relTypesBuilderName(name) {
  return 'build' + name.toLowerCase().split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
}

export function tsRelationshipTypes(src, { repoRoot = REPO_ROOT, hierarchySourcePath } = {}) {
  const code = stripComments(src);
  const RECOGNIZED = ['HIERARCHY_REL_TYPES', 'PROPERTY_REL_TYPES', 'ASSOCIATION_REL_TYPES'];
  // Mirrors the Rust-side guard above: a future 4th `export const
  // SOMETHING_REL_TYPES = new Set([...])` added alongside these three would
  // otherwise be silently invisible to this union (the same shape as the
  // `extra_rel_types` repro, on the TS side). Narrowed to names containing
  // `REL_TYPES` so it does not fire on this file's other, unrelated `*_TYPES`
  // sets (GEOMETRY_TYPES, SPATIAL_TYPES, PROPERTY_ENTITY_TYPES, ...). The
  // pattern now tolerates a type annotation and whitespace before `[` so it
  // still sees (and can sibling-check) the schema-derived HIERARCHY_REL_TYPES
  // shape, not just a plain literal array.
  assertNoUnrecognizedSiblingBindings(code, {
    bindingPattern: /export const (\w+)(?:\s*:\s*[^=\n]+)?\s*=\s*new Set\(\s*\[([\s\S]*?)\]/g,
    valuePattern: /'[A-Z][A-Z0-9]{3,}'/,
    nameFilter: /REL_TYPES/,
    recognizedNames: RECOGNIZED,
    label: 'tsRelationshipTypes',
  });
  // The same guard over the lazily built form: a 4th `function
  // buildSomethingRelTypes() { return new Set([...]) }` is as invisible to the
  // union as a 4th constant would be.
  assertNoUnrecognizedSiblingBindings(code, {
    bindingPattern: /function (\w+)\s*\(\s*\)[^{]*\{\s*return new Set\(\s*\[([\s\S]*?)\]/g,
    valuePattern: /'[A-Z][A-Z0-9]{3,}'|getAllConcreteRelationshipTypes\(\)/,
    nameFilter: /RelTypes/,
    recognizedNames: RECOGNIZED.map(relTypesBuilderName),
    label: 'tsRelationshipTypes',
  });
  const found = new Set();
  for (const name of RECOGNIZED) {
    const m =
      new RegExp(`export const ${name}(?:\\s*:\\s*[^=\\n]+)?\\s*=\\s*new Set\\(\\s*\\[([\\s\\S]*?)\\]`).exec(code) ??
      new RegExp(`function ${relTypesBuilderName(name)}\\s*\\(\\s*\\)[^{]*\\{\\s*return new Set\\(\\s*\\[([\\s\\S]*?)\\]`).exec(code);
    if (!m) {
      throw new ExtractorUnderReadError(
        `tsRelationshipTypes: could not find a \`export const ${name} = new Set([...])\` or \`function ${relTypesBuilderName(name)}() { return new Set([...]) }\` (literal or schema-derived) definition — the extractor is under-reading.`,
      );
    }
    if (HIERARCHY_DERIVED_MARKER.test(m[1])) {
      for (const t of schemaDerivedHierarchyRelTypes(repoRoot, { sourcePath: hierarchySourcePath })) found.add(t);
      continue;
    }
    for (const x of m[1].matchAll(/'([A-Z0-9]+)'/g)) found.add(x[1]);
  }
  return found;
}

/** Extracts the `matches!(type_name.to_uppercase().as_str(), "A" | "B" | ...)`
 * arms in spatial.rs: is_spatial_type is the full set; is_building_like_spatial_type
 * and is_space_like_spatial_type are SUBSETS used for different purposes
 * (deciding a "building-like" or "space-like" root), not independent
 * concepts, so only is_spatial_type is compared here.
 *
 * Same silent-pass shape as `rustRelationshipTypes` above: is_spatial_type is
 * ONE bounded region, so a later patch recognizing a new spatial type only via a
 * SIBLING predicate (a 4th `fn is_X_spatial_type(type_name: &str) -> bool`, or
 * the older `let is_X_spatial_type = |type_name: &str|` closure, beside the three
 * recognized ones) would never be read by this regex. Guarded the same way. */
export function rustSpatialTypes(src) {
  const code = stripComments(src);
  // fn or closure predicate (see above); group 1 = name, group 2 = matches! arms.
  const predicatePattern =
    /(?:fn|let)\s+(\w+)\s*(?:\(\s*type_name:\s*&str\s*\)\s*->\s*bool|=\s*\|type_name:\s*&str\|)\s*\{\s*matches!\(\s*type_name\.to_uppercase\(\)\.as_str\(\),([\s\S]*?)\)\s*\}/g;
  assertNoUnrecognizedSiblingBindings(code, {
    bindingPattern: predicatePattern,
    valuePattern: /"[A-Z][A-Z0-9]{3,}"/,
    nameFilter: /spatial_type/i,
    recognizedNames: ['is_spatial_type', 'is_building_like_spatial_type', 'is_space_like_spatial_type'],
    label: 'rustSpatialTypes',
  });
  const m = [...code.matchAll(predicatePattern)].find(([, name]) => name === 'is_spatial_type');
  if (!m) return new Set();
  return new Set([...m[2].matchAll(/"([A-Z0-9]+)"/g)].map((x) => x[1]));
}

/** The TS canonical spatial-type list is ENUM-based
 * (`packages/data/src/spatial-types.ts`), not string literals: an
 * `IfcTypeEnum.IfcSpace` reference. Its member name IS the IFC type name
 * (`IfcSpace` -> `IFCSPACE`), so uppercasing each identifier after the
 * `IfcTypeEnum.` prefix reconstructs the same string-literal universe the
 * Rust side spells out directly — the two sides encode the identical
 * information in different syntaxes, and this is a faithful decode of the
 * enum form, not a guess. */
export function tsSpatialTypes(src) {
  const code = stripComments(src);
  // Same silent-pass shape as `tsRelationshipTypes` above: SPATIAL_STRUCTURE_TYPE_ENUMS
  // is ONE bounded region. A later patch adding a genuinely new spatial type
  // only via a 5th `export const X_TYPE_ENUMS = [...] as const;` sibling
  // (alongside the master list and its three known subset lists) would never
  // be read here.
  assertNoUnrecognizedSiblingBindings(code, {
    bindingPattern: /export const (\w+) = \[([\s\S]*?)\] as const;/g,
    valuePattern: /IfcTypeEnum\.Ifc[A-Za-z0-9]+/,
    nameFilter: /_TYPE_ENUMS$/,
    recognizedNames: [
      'SPATIAL_STRUCTURE_TYPE_ENUMS',
      'BUILDING_LIKE_SPATIAL_TYPE_ENUMS',
      'STOREY_LIKE_SPATIAL_TYPE_ENUMS',
      'SPACE_LIKE_SPATIAL_TYPE_ENUMS',
    ],
    label: 'tsSpatialTypes',
  });
  const m = /export const SPATIAL_STRUCTURE_TYPE_ENUMS = \[([\s\S]*?)\] as const;/.exec(code);
  if (!m) return new Set();
  return new Set(
    [...m[1].matchAll(/IfcTypeEnum\.(Ifc[A-Za-z0-9]+)/g)].map((x) => x[1].toUpperCase()),
  );
}

/** The IfcProperty subtype the server's `match` names, plus
 * `IFCCOMPLEXPROPERTY` if ever referenced (it currently is not — that
 * absence IS the #3963 defect this gate exists to catch). */
export function rustPropertyTypes(src) {
  const code = stripComments(src);
  const found = new Set();
  // `match ty.as_str() { "IFCPROPERTY..." => ... }` — restricted to actual
  // match ARMS (`=>`), which excludes the unrelated `IFCPROPERTYSET` literal
  // used elsewhere in this file as the *container* type's job filter
  // (`job.type_name.eq_ignore_ascii_case("IFCPROPERTYSET")`), not an
  // IfcProperty VALUE-shape arm.
  for (const m of code.matchAll(/"(IFCPROPERTY[A-Z]+|IFCCOMPLEXPROPERTY)"\s*=>/g)) found.add(m[1]);
  return found;
}

/** The TS side's `switch (typeUpper)` names 5 of the 6 IfcProperty value
 * subtypes as explicit `case` literals; `IFCPROPERTYSINGLEVALUE` is instead
 * the switch's unconditional `default` arm (the doc comment above the
 * function names it: "IfcPropertySingleValue: direct value"), so it carries
 * no quoted literal for a regex to find. It is added back in explicitly here
 * rather than left as a false "TS is missing SINGLEVALUE" divergence — the
 * single case where this extractor's information is NOT the literal text
 * alone, and it is called out for exactly that reason. IfcComplexProperty is
 * handled by a SEPARATE dispatcher (`parsePropertyValueWithComplex`) via an
 * `=== 'IFCCOMPLEXPROPERTY'` comparison rather than a `case`, so the pattern
 * below matches both `case '...'` and `=== '...'` against the same prefix. */
export function tsPropertyTypes(src) {
  const code = stripComments(src);
  const found = new Set(['IFCPROPERTYSINGLEVALUE']);
  for (const m of code.matchAll(/(?:case|===)\s*'(IFCPROPERTY[A-Z]+|IFCCOMPLEXPROPERTY)'/g)) {
    found.add(m[1]);
  }
  return found;
}

/** The `IfcQuantity*` types the server's if/else-if chain recognizes, via
 * `eq_ignore_ascii_case("IFCQUANTITY...")`. `IfcPhysicalComplexQuantity` is
 * never named here at all (it falls through the final `else` and is
 * silently dropped) — contrast the TS side, which names and skips it
 * explicitly (see below). */
export function rustQuantityTypes(src) {
  const code = stripComments(src);
  const found = new Set();
  // Every quoted keyword: `QuantityKind::keyword`'s arms (C6-8, #7783), or an
  // `eq_ignore_ascii_case("...")` chain should one come back.
  for (const m of code.matchAll(/"(IFCQUANTITY[A-Z]+|IFCPHYSICALCOMPLEXQUANTITY)"/g)) {
    found.add(m[1]);
  }
  return found;
}

/** TS quantity types come from two files: `QUANTITY_TYPE_MAP`'s keys
 * (columnar-parser-indexes.ts) are the resolved `IfcQuantity*` leaf types;
 * `quantity-collect.ts` separately NAMES `IfcPhysicalComplexQuantity` (as
 * `COMPLEX_QUANTITY_TYPE`) purely to skip it — a deliberate, tracked gap
 * (#3254), not a resolved quantity type, but still a type name this side
 * "switches on" (an explicit `if (qtyTypeUpper === COMPLEX_QUANTITY_TYPE) continue`),
 * so it belongs in the set this gate compares. */
export function tsQuantityTypes(mapSrc, collectSrc) {
  const found = new Set();
  const mapCode = stripComments(mapSrc);
  // Same silent-pass shape as `tsRelationshipTypes`/`tsSpatialTypes` above:
  // QUANTITY_TYPE_MAP is ONE bounded region in columnar-parser-indexes.ts. A
  // later patch recognizing a new IfcQuantity* leaf type only via a sibling
  // `export const X_QUANTITY_MAP = {...}` (or similarly named object)
  // alongside it would never be read here.
  assertNoUnrecognizedSiblingBindings(mapCode, {
    bindingPattern: /export const (\w+)(?::[^=]+)?\s*=\s*\{([\s\S]*?)\};/g,
    valuePattern: /'IFCQUANTITY[A-Z]+'/,
    nameFilter: /QUANTITY/i,
    recognizedNames: ['QUANTITY_TYPE_MAP'],
    label: 'tsQuantityTypes',
  });
  const m = /QUANTITY_TYPE_MAP[^{]*\{([\s\S]*?)\};/.exec(mapCode);
  if (m) {
    for (const x of m[1].matchAll(/'(IFCQUANTITY[A-Z]+)'/g)) found.add(x[1]);
  }
  const collectCode = stripComments(collectSrc);
  const c = /const COMPLEX_QUANTITY_TYPE = '([A-Z]+)';/.exec(collectCode);
  if (c) found.add(c[1]);
  return found;
}

/** The `IfcMaterial*` variants the server's `match ty.as_str()` in
 * `resolve_material` names. */
export function rustMaterialTypes(src) {
  const code = stripComments(src);
  const found = new Set();
  for (const m of code.matchAll(/"(IFCMATERIAL[A-Z]*)"\s*=>/g)) found.add(m[1]);
  return found;
}

/** Dispatch is a typeUpper case, equality (#7194) or index into a file-local table.
 * Parse syntax so comments, text and unindexed tables cannot create support. */
export function tsMaterialTypes(src) {
  const found = new Set();
  const source = ts.createSourceFile('material-dispatch.ts', src, ts.ScriptTarget.Latest, true);
  const add = text => { if (/^IFCMATERIAL[A-Z]*$/.test(text)) found.add(text); };
  const isTypeUpper = node => ts.isIdentifier(node) && node.text === 'typeUpper';
  const tables = new Map();
  const collect = node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
        && ts.isObjectLiteralExpression(node.initializer)) tables.set(node.name.text, node.initializer);
    ts.forEachChild(node, collect);
  };
  const visit = node => {
    if (ts.isCaseClause(node) && isTypeUpper(node.parent.parent.expression) && ts.isStringLiteral(node.expression)) add(node.expression.text);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
        && isTypeUpper(node.left) && ts.isStringLiteral(node.right)) add(node.right.text);
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && isTypeUpper(node.argumentExpression)) {
      for (const { name } of tables.get(node.expression.text)?.properties ?? []) if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name))) add(name.text);
    }
    ts.forEachChild(node, visit);
  };
  collect(source);
  visit(source);
  return found;
}
