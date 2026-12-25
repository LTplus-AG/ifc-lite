#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard on the shape of the viewer's startup JS (#13220) and cross-chunk
 * evaluation safety:
 *
 * - index.html makes the browser fetch at most MAX_EAGER_JS_FILES JS files
 *   before first paint. Without the boot chunk group (vite-chunks.ts) Rolldown
 *   gave every module shared between startup and a lazy chunk its own chunk:
 *   671 files, most under 2 KB, all requested at once on a cold load. The eager
 *   byte ceiling in tests/perf-ratchets/bundle.json does not see that, because
 *   the bytes barely change.
 * - No two startup chunks import each other, directly or through others. In a
 *   cycle one chunk runs before a chunk it reads from, which can throw a TDZ
 *   error before any error boundary exists. A group that claims a startup
 *   module outside the boot chunk while importing from it makes one.
 * - Across ALL built chunks (including lazy chunks), no multi-chunk static
 *   import cycle may evaluate `class ... extends <Base>` where `<Base>` is a
 *   binding imported from another chunk in the same cycle. That evaluation
 *   order throws `TypeError: Class extends value undefined` at runtime, while
 *   benign vendor-internal cycles (e.g. `apache-arrow` extending local bases)
 *   are left untouched.
 *
 * Runs at the tail of the viewer's `build` script, like check-tla-chunk-await.
 */

import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { isMainEntry } from '../../../scripts/lib/is-main-entry.mjs';
import { eagerJsFiles, resolveAsset } from '../../../scripts/perf-ratchet/measure-bundle.mjs';
import { findRecursionCycles } from '../../../scripts/lib/refwalk-cycles.mjs';
import { chunkImports, lazyChunks, readIndexHtml, startupChunks } from './startup-chunks.mjs';

/** A stock build needs 6 and a hosted build 15; raise it only for a reason. */
export const MAX_EAGER_JS_FILES = 16;

/** Startup chunks (paths relative to `directory`) that sit on an import cycle, one array per cycle. */
function startupCycles(directory, chunks) {
  const graph = new Map([...chunks].map(([file, code]) => [file, new Set(chunkImports(directory, file, code))]));
  // findRecursionCycles maps every member to its cycle; keep one entry per cycle.
  return [...new Set(findRecursionCycles(graph).values())].map((cycle) => cycle.map((file) => relative(directory, file)).sort());
}

/** Local identifiers imported by `sourceFile` from any chunk inside `targetSet`. */
function importedIdsFromTargets(directory, file, sourceFile, targetSet) {
  const ids = new Set();
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const specifier = stmt.moduleSpecifier.text;
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(specifier)) continue;
    const target = specifier.startsWith('/')
      ? resolveAsset(directory, specifier)
      : resolveAsset(directory, `/${relative(directory, resolve(dirname(file), specifier))}`);
    if (!targetSet.has(target)) continue;
    const { name, namedBindings } = stmt.importClause;
    if (name) ids.add(name.text);
    if (namedBindings) {
      if (ts.isNamespaceImport(namedBindings)) {
        ids.add(namedBindings.name.text);
      } else if (ts.isNamedImports(namedBindings)) {
        for (const el of namedBindings.elements) ids.add(el.name.text);
      }
    }
  }
  return ids;
}

/** Root identifier of a superclass expression (`Base` in `Base` or `ns.Base`). */
function rootIdentifierName(expr) {
  let current = expr;
  while (ts.isParenthesizedExpression(current)) current = current.expression;
  while (ts.isPropertyAccessExpression(current)) current = current.expression;
  return ts.isIdentifier(current) ? current.text : null;
}

/** Collect binding names introduced by a declaration name (identifier or destructuring pattern). */
function collectBindingNames(binding, into) {
  if (ts.isIdentifier(binding)) {
    into.add(binding.text);
  } else if (ts.isObjectBindingPattern(binding) || ts.isArrayBindingPattern(binding)) {
    for (const el of binding.elements) {
      if (ts.isBindingElement(el)) collectBindingNames(el.name, into);
    }
  }
}

/** Unwrap parens to check if an expression is an immediately invoked function expression. */
function unwrapFunctionLike(expr) {
  let current = expr;
  while (ts.isParenthesizedExpression(current)) current = current.expression;
  return ts.isFunctionExpression(current) || ts.isArrowFunction(current) ? current : null;
}

/**
 * Find imported identifiers referenced in `class ... extends <Base>` clauses
 * evaluated synchronously during module initialization (excluding deferred
 * class expressions inside non-invoked function/method/accessor bodies).
 */
function eagerClassExtendsBases(sourceFile, importedFromCycle) {
  const bases = new Set();

  const inspectClass = (node, shadowed) => {
    if (node.heritageClauses) {
      for (const clause of node.heritageClauses) {
        if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
        for (const typeNode of clause.types) {
          const root = rootIdentifierName(typeNode.expression);
          if (root && importedFromCycle.has(root) && !shadowed.has(root)) bases.add(root);
          // Superclass expressions can contain nested eager classes (e.g. `class Derived extends (class extends Base {}) {}`).
          visit(typeNode.expression, shadowed);
        }
      }
    }
    // Computed property names, static field initializers, and static blocks run during class evaluation.
    for (const member of node.members) {
      if (member.name && ts.isComputedPropertyName(member.name)) visit(member.name.expression, shadowed);
      if (ts.isClassStaticBlockDeclaration(member)) {
        visitBlock(member.body, shadowed);
      } else if (ts.isPropertyDeclaration(member) && member.initializer) {
        const isStatic = member.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
        if (isStatic) visit(member.initializer, shadowed);
      }
    }
  };

  const collectScopeShadowing = (statements, parentShadowed) => {
    const next = new Set(parentShadowed);
    for (const stmt of statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) collectBindingNames(decl.name, next);
      } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name) {
        next.add(stmt.name.text);
      }
    }
    return next;
  };

  const visitBlock = (block, parentShadowed) => {
    const blockShadowed = collectScopeShadowing(block.statements, parentShadowed);
    for (const stmt of block.statements) visit(stmt, blockShadowed);
  };

  const visitParameterBinding = (binding, scopeShadowed) => {
    if (ts.isIdentifier(binding)) {
      scopeShadowed.add(binding.text);
    } else if (ts.isObjectBindingPattern(binding) || ts.isArrayBindingPattern(binding)) {
      for (const el of binding.elements) {
        if (!ts.isBindingElement(el)) continue;
        if (el.propertyName && ts.isComputedPropertyName(el.propertyName)) {
          visit(el.propertyName.expression, scopeShadowed);
        }
        if (el.initializer) visit(el.initializer, scopeShadowed);
        visitParameterBinding(el.name, scopeShadowed);
      }
    }
  };

  const visit = (node, shadowed) => {
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      inspectClass(node, shadowed);
      return;
    }
    // Non-invoked functions/methods/accessors defer execution past module initialization.
    if (
      ts.isFunctionDeclaration(node)
      || ts.isFunctionExpression(node)
      || ts.isArrowFunction(node)
      || ts.isMethodDeclaration(node)
      || ts.isGetAccessorDeclaration(node)
      || ts.isSetAccessorDeclaration(node)
      || ts.isConstructorDeclaration(node)
    ) {
      return;
    }
    if (ts.isBlock(node)) {
      visitBlock(node, shadowed);
      return;
    }
    if (ts.isCallExpression(node)) {
      for (const arg of node.arguments) visit(arg, shadowed);
      const iife = unwrapFunctionLike(node.expression);
      if (iife) {
        const fnShadowed = new Set(shadowed);
        if (ts.isFunctionExpression(iife) && iife.name) fnShadowed.add(iife.name.text);
        for (const param of iife.parameters) {
          if (param.initializer) visit(param.initializer, fnShadowed);
          visitParameterBinding(param.name, fnShadowed);
        }
        if (ts.isBlock(iife.body)) visitBlock(iife.body, fnShadowed);
        else visit(iife.body, fnShadowed);
        return;
      }
      visit(node.expression, shadowed);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, shadowed));
  };

  const topShadowed = new Set();
  for (const stmt of sourceFile.statements) visit(stmt, topShadowed);
  return bases;
}

/**
 * Multi-chunk SCCs across all built JS files where any chunk executes
 * `class ... extends <Base>` during module initialization referencing a binding
 * imported from another chunk in the same SCC (real cross-chunk TDZ hazard).
 */
function crossChunkExtendsHazards(directory, allChunks) {
  const graph = new Map([...allChunks].map(([file, code]) => [file, new Set(chunkImports(directory, file, code))]));
  const components = [...new Set(findRecursionCycles(graph).values())].filter((cycle) => cycle.length > 1);
  const hazards = [];
  for (const cycle of components) {
    const cycleSet = new Set(cycle);
    for (const file of cycle) {
      const code = allChunks.get(file) ?? '';
      const sourceFile = ts.createSourceFile(file, code, ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS);
      const importedFromCycle = importedIdsFromTargets(directory, file, sourceFile, cycleSet);
      if (importedFromCycle.size === 0) continue;
      const bases = eagerClassExtendsBases(sourceFile, importedFromCycle);
      if (bases.size > 0) {
        const members = cycle.map((member) => relative(directory, member)).sort();
        hazards.push(
          `${relative(directory, file)} extends [${[...bases].sort().join(', ')}] across ${members.length}-chunk cycle `
          + `(${members.slice(0, 6).join(' <-> ')}${members.length > 6 ? ', ...' : ''})`,
        );
      }
    }
  }
  return hazards.sort();
}

/** The eager JS files of a built viewer `dist/`; throws on micro-chunk storms, startup cycles, or cross-chunk `class extends` TDZ cycles. */
export async function checkStartupChunks(directory) {
  const { files } = eagerJsFiles(directory, await readIndexHtml(directory));
  if (files.length > MAX_EAGER_JS_FILES) {
    throw new Error(`index.html loads ${files.length} JS files eagerly, more than ${MAX_EAGER_JS_FILES}. `
      + 'Startup modules belong in the boot chunk (apps/viewer/vite-chunks.ts, viewerCodeSplitting): '
      + 'a module that startup loads is probably claimed by a group outside bootDefersTo, or matched by notBootCode.');
  }
  const eager = await startupChunks(directory);
  const cycles = startupCycles(directory, eager);
  if (cycles.length) {
    throw new Error(`Startup chunks import each other: ${cycles.map((cycle) => cycle.join(' <-> ')).join('; ')}. `
      + 'A chunk group or vendor chunk holds a startup module that imports from the boot chunk, which imports it back. '
      + 'Let the boot group take that module, or, for a vendor chunk, add the dependency it reads from boot to its vendorChunk bucket '
      + '(apps/viewer/vite-chunks.ts).');
  }
  const allChunks = new Map(eager);
  for await (const [file, code] of lazyChunks(directory, eager)) allChunks.set(file, code);
  const extendsHazards = crossChunkExtendsHazards(directory, allChunks);
  if (extendsHazards.length) {
    throw new Error(`Circular chunks evaluate class extends across an import cycle (TDZ hazard): ${extendsHazards.join('; ')}. `
      + 'A non-recursive lazy chunk group probably left sibling modules unclaimed so they landed in an upper-layer chunk '
      + '(check apps/viewer/vite-chunks-lazy.ts).');
  }
  return files;
}

if (isMainEntry(import.meta.url)) {
  const directory = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
  const files = await checkStartupChunks(directory);
  console.log(`startup chunks: index.html loads ${files.length} JS files eagerly (max ${MAX_EAGER_JS_FILES}), no startup cycles or cross-chunk class-extends TDZ cycles.`);
}
