/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Extracts the type declarations `scripts/generate-bim-globals.mjs` emits for
 * names the sandbox schema references but does not spell out
 * (`Promise<BimClash.ClashResult>`). The groups to extract live in
 * `bim-derived-type-groups.mjs`.
 *
 * They are EXTRACTED from the sources each group lists, never transcribed: a
 * hand-written copy of `packages/clash`'s types here or in the generator would
 * be a fresh ungated drift surface, in a generator that exists because an
 * ungated surface rotted (#2418, #2422).
 *
 * Emitted inside each group's `declare namespace` so that (a) cross-references
 * between the extracted declarations resolve verbatim, with no identifier
 * rewriting, and (b) exactly one name enters the ambient global scope —
 * names at top level cannot collide with a script author's own declarations.
 *
 * Refusals (an ambiguous or unresolvable name) throw `BimDerivedTypeError`,
 * whose message the generator prints before exiting 1.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

/** A refusal whose message is the whole user-facing diagnostic. */
export class BimDerivedTypeError extends Error {}

/**
 * Type names that resolve without a declaration of ours: TypeScript keywords
 * and the `lib` globals the templates tsconfig loads (ES2022, no DOM).
 */
const AMBIENT_TYPE_NAMES = new Set([
  'Array', 'ReadonlyArray', 'Record', 'Readonly', 'Partial', 'Required', 'Pick',
  'Omit', 'Exclude', 'Extract', 'NonNullable', 'Map', 'ReadonlyMap', 'Set',
  'ReadonlySet', 'Promise', 'Date', 'RegExp', 'Error', 'Function', 'Object',
]);

/**
 * Collect top-level types and string tuples used by typeof type aliases,
 * keyed by name. Later files do not override earlier ones — a duplicate name
 * across sources is ambiguous, so it is refused rather than silently resolved.
 */
function collectDeclarations(root, sources) {
  const byName = new Map();
  for (const rel of sources) {
    const path = join(root, rel);
    const text = readFileSync(path, 'utf-8');
    const sourceFile = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true);
    const candidates = sourceFile.statements.flatMap(statement => {
      if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
        return [{ name: statement.name.text, node: statement, sourceFile, source: rel }];
      }
      if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) return [];
      return statement.declarationList.declarations.flatMap(node => {
        const init = node.initializer;
        if (!ts.isIdentifier(node.name) || !init || !ts.isAsExpression(init) ||
            init.type.getText(sourceFile) !== 'const' || !ts.isArrayLiteralExpression(init.expression) ||
            !init.expression.elements.every(ts.isStringLiteral)) return [];
        const name = node.name.text;
        return [{ name, node, sourceFile, source: rel, text: `const ${name}: readonly ${init.expression.getText(sourceFile)};` }];
      });
    });
    for (const entry of candidates) {
      const { name } = entry;
      const existing = byName.get(name);
      if (existing && existing.source !== rel) {
        throw new BimDerivedTypeError(
          `❌ Type '${name}' is declared in both ${existing.source} and ${rel}. ` +
            'BIM_DERIVED_TYPE_GROUPS must resolve every name unambiguously.',
        );
      }
      byName.set(name, entry);
    }
  }
  return byName;
}

/** Every identifier used in a type position inside `node`, skipping omitted members. */
function referencedTypeNames(node, omitted = [], sourceFile = undefined) {
  const names = new Set();
  const typeParameters = new Set(node.typeParameters?.map(parameter => parameter.name.text));
  const skip = new Set(omitted);
  const visit = n => {
    if (skip.size > 0 && ts.isPropertySignature(n) && n.name && sourceFile && skip.has(n.name.getText(sourceFile))) return;
    if (ts.isTypeReferenceNode(n)) {
      // Only the leftmost identifier of a qualified name matters; the extracted
      // sources use none, but a `ns.Type` must not be read as `Type`.
      const root = ts.isQualifiedName(n.typeName) ? undefined : n.typeName.text;
      if (root && !typeParameters.has(root)) names.add(root);
    } else if (ts.isTypeQueryNode(n) && ts.isIdentifier(n.exprName)) {
      names.add(n.exprName.text);
    }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(node, visit);
  return names;
}

/** The text of `node` without the members named in `omitted`; a name it does not have is refused. */
function withoutMembers(node, sourceFile, omitted) {
  const start = node.getStart(sourceFile);
  let body = node.getText(sourceFile);
  const members = omitted.map(name => {
    const member = node.members?.find(m => m.name?.getText(sourceFile) === name);
    if (!member) throw new BimDerivedTypeError(`❌ '${node.name.text}' has no member '${name}' to omit from the script types.`);
    return member;
  });
  // From the last one back, so the earlier positions stay valid.
  for (const member of members.sort((a, b) => b.pos - a.pos)) {
    body = body.slice(0, member.pos - start) + body.slice(member.end - start);
  }
  return body;
}

/**
 * The declaration's own text plus its JSDoc.
 *
 * `getFullText()` would drag in every preceding comment — for the first
 * declaration in a file that includes the MPL licence header — so take only the
 * LAST leading comment block, and only when it is JSDoc.
 */
function declarationText(entry, omitted = []) {
  if (entry.text) return entry.text;
  const { node, sourceFile } = entry;
  const full = sourceFile.getFullText();
  const body = withoutMembers(node, sourceFile, omitted);
  const ranges = ts.getLeadingCommentRanges(full, node.getFullStart()) ?? [];
  const last = ranges[ranges.length - 1];
  if (!last) return body;
  const comment = full.slice(last.pos, last.end);
  if (!comment.startsWith('/**')) return body;
  return `${comment}\n${body}`;
}

/**
 * Emit the transitive closure of `group.roots` as a `declare namespace`
 * body. Roots come first, in declared order, then dependencies in discovery
 * order — deterministic, which the `--check` gate depends on.
 */
function derivedTypeGroupLines(root, group) {
  const declarations = collectDeclarations(root, group.sources);
  const emitted = [];
  const seen = new Set();
  const queue = [...group.roots];

  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const entry = declarations.get(name);
    if (!entry) {
      throw new BimDerivedTypeError(
        `❌ Cannot extract type '${name}': it is referenced by the sandbox bim type surface ` +
          `but declared in none of:\n${group.sources.map(s => `     ${s}`).join('\n')}\n` +
          '   Add the file that declares it to this group\'s sources in scripts/lib/bim-derived-type-groups.mjs.',
      );
    }
    emitted.push(entry);
    for (const ref of entry.text ? [] : referencedTypeNames(entry.node, group.omit?.[entry.name], entry.sourceFile)) {
      if (AMBIENT_TYPE_NAMES.has(ref) || seen.has(ref)) continue;
      queue.push(ref);
    }
  }

  const lines = [
    `// ── ${group.title} ${'─'.repeat(Math.max(1, 66 - group.title.length))}`,
    '//',
    '// Extracted by the generator from the sources below — these declarations are',
    '// the engine\'s own text, not a copy maintained in the generator:',
    ...group.sources.map(source => `//   ${source}`),
    ...Object.entries(group.omit ?? {}).map(([name, members]) => `// Left out, as a script cannot use it: ${members.map(m => `${name}.${m}`).join(', ')}`),
    '',
    `declare namespace ${group.namespace} {`,
  ];
  for (const entry of emitted) {
    for (const line of declarationText(entry, group.omit?.[entry.name]).split('\n')) {
      lines.push(line === '' ? '' : `  ${line}`);
    }
    lines.push('');
  }
  // Drop the trailing blank line before the closing brace.
  lines.pop();
  lines.push('}');
  return lines;
}

/**
 * Every group's `declare namespace` block, blank-line separated, for the
 * generated header. Paths in `groups[].sources` are relative to `root`.
 */
export function derivedTypeLines(root, groups) {
  return groups.flatMap((group, index) => [
    ...(index === 0 ? [] : ['']), ...derivedTypeGroupLines(root, group),
  ]);
}
