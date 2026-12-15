/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The coverage ledger's `fixture` column: which committed `.ifc` sample, in
 * which schema, carries a STEP record of each class. The generator owns the
 * directory list; this module walks it and reports what resolved.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function walkIfcFiles(absDir) {
  const out = [];
  if (!existsSync(absDir)) return out;
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const abs = join(absDir, entry.name);
    if (entry.isDirectory()) out.push(...walkIfcFiles(abs));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.ifc')) out.push(abs);
  }
  return out;
}

// Fixture attribution MUST be scoped to the fixture file's own declared
// schema (its HEADER's FILE_SCHEMA), never pooled across schemas — a fixture
// is only evidence for the schema it actually declares (#4474 review
// finding: a global map let an IFC4 sample get cited as IFC2X3 evidence).
//
// `IFC4X3_ADD2` / `IFC4X3_RC1..4` etc. all collapse onto the ledger's own
// `IFC4X3` section key (the ledger doesn't track AddendumX/RC granularity
// anywhere else either). Anything else — a header naming a schema this
// ledger has no section for (e.g. `IFC4X2`), or a file with no parseable
// FILE_SCHEMA header at all — is skipped outright: it is NEVER attributed to
// any section, not bucketed into a default/"unknown" section that could
// still leak into a row.
const FILE_SCHEMA_RE = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/;

function normalizeFixtureSchema(headerName) {
  const upper = headerName.toUpperCase();
  if (upper === 'IFC2X3') return 'IFC2X3';
  if (upper === 'IFC4') return 'IFC4';
  if (/^IFC4X3(_ADD\d+|_RC\d+)?$/.test(upper)) return 'IFC4X3';
  return null; // not one of this ledger's SCHEMAS — never attributed
}

/**
 * schema -> Map<UPPER STEP keyword, path (relative to root) of the first
 * fixture IN THAT SCHEMA, in sorted-path order, whose STEP records include
 * that class>. First-found only (the ledger names ONE example per schema,
 * not every fixture that qualifies). Also counts the files skipped for a
 * missing header or a schema outside `schemas`. `schemas` must include
 * IFC2X3, IFC4 and IFC4X3, the keys the header normalisation produces.
 */
export function scanFixtureCorpus(root, dirs, schemas) {
  const bySchema = new Map(schemas.map((s) => [s, new Map()]));
  let skippedNoHeader = 0;
  let skippedUnknownSchema = 0;
  const files = [];
  for (const dir of dirs) files.push(...walkIfcFiles(join(root, dir)));
  files.sort();
  const recordRe = /^#\d+\s*=\s*([A-Z][A-Z0-9]*)\s*\(/gm;
  for (const abs of files) {
    // Repo-relative with forward slashes on every host: the ledger is a
    // committed artifact, and a Windows checkout must regenerate it
    // byte-identically to CI's Linux runner.
    const rel = abs.slice(root.length + 1).split('\\').join('/');
    const text = readFileSync(abs, 'utf8');
    const headerMatch = text.match(FILE_SCHEMA_RE);
    if (!headerMatch) {
      skippedNoHeader++;
      continue; // no parseable FILE_SCHEMA header — never attributed to any section
    }
    const schema = normalizeFixtureSchema(headerMatch[1]);
    if (!schema) {
      skippedUnknownSchema++;
      continue; // header names a schema this ledger has no section for — never attributed
    }
    const map = bySchema.get(schema);
    for (const m of text.matchAll(recordRe)) {
      const type = m[1];
      if (!map.has(type)) map.set(type, rel);
    }
  }
  return { bySchema, skippedNoHeader, skippedUnknownSchema };
}

/**
 * Per-schema fixture-resolve counts, printed on every run: after scoping
 * `fixture` to each file's own declared schema, far fewer rows resolve a
 * path than the old (buggy, cross-schema-pooled) count — that drop is
 * expected. A schema with ZERO resolved rows would mean the generator found
 * no committed fixture anywhere declaring that schema, which is a real,
 * useful finding about the corpus and must be surfaced loudly rather than
 * rendered silently as "every row is —".
 */
export function reportFixtureResolution(sections, schemas, { skippedNoHeader, skippedUnknownSchema }) {
  for (const schema of schemas) {
    const rows = sections.get(schema);
    const resolved = rows.filter((r) => r.fixture !== '—').length;
    console.log(`  fixture(${schema}): ${resolved}/${rows.length} rows resolve a same-schema fixture`);
    if (resolved === 0) {
      console.warn(
        `⚠️  fixture(${schema}): ZERO rows resolve a fixture — no committed .ifc under FIXTURE_DIRS declares FILE_SCHEMA('${schema}...'). ` +
          'This is a true statement about the corpus, not a bug; every row in this schema will render "—" in the fixture column.',
      );
    }
  }
  if (skippedNoHeader > 0) {
    console.log(`  fixture: skipped ${skippedNoHeader} file(s) with no parseable FILE_SCHEMA header`);
  }
  if (skippedUnknownSchema > 0) {
    console.log(
      `  fixture: skipped ${skippedUnknownSchema} file(s) whose FILE_SCHEMA names a schema outside ${JSON.stringify(schemas)}`,
    );
  }
}
