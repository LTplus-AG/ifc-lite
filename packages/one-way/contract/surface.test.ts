/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { exports: addresses } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { exports: Record<string, { import: string }> };
/** Each public address of the package with the source behind it. */
const entries = Object.fromEntries(Object.entries(addresses).map(([address, { import: built }]) => [address, join(root, built.replace('./dist/', 'src/').replace(/\.js$/, '.ts'))]));

/** A declaration as callers see it: without what happens inside a function or a class. */
function outside(declaration: ts.Declaration): ts.Node {
  const { factory } = ts;
  if (ts.isFunctionDeclaration(declaration)) {
    return factory.updateFunctionDeclaration(declaration, declaration.modifiers, undefined, declaration.name, declaration.typeParameters, declaration.parameters, declaration.type, undefined);
  }
  if (ts.isClassDeclaration(declaration)) {
    const members = declaration.members.map((member) => (ts.isConstructorDeclaration(member) ? factory.updateConstructorDeclaration(member, member.modifiers, member.parameters, undefined)
      : ts.isMethodDeclaration(member) ? factory.updateMethodDeclaration(member, member.modifiers, member.asteriskToken, member.name, member.questionToken, member.typeParameters, member.parameters, member.type, undefined) : member));
    return factory.updateClassDeclaration(declaration, declaration.modifiers, declaration.name, declaration.typeParameters, declaration.heritageClauses, members);
  }
  return declaration;
}

/** Every public name with its whole declaration, without comments. `type only`: gone when the program runs. */
function surface(files: Readonly<Record<string, string>>): string {
  const program = ts.createProgram(Object.values(files), {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], strict: true, noEmit: true, types: [],
  });
  const checker = program.getTypeChecker();
  const printer = ts.createPrinter({ removeComments: true });
  const lines: string[] = [];
  for (const [entry, path] of Object.entries(files)) {
    const file = program.getSourceFile(path);
    const module = file && checker.getSymbolAtLocation(file);
    if (!module) throw new Error(`${path} has no exports.`);
    lines.push(`== ${entry}`);
    for (const exported of checker.getExportsOfModule(module).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      const typeOnly = !(symbol.flags & ts.SymbolFlags.Value) || (exported.declarations ?? []).some((d) => ts.isExportSpecifier(d) && (d.isTypeOnly || d.parent.parent.isTypeOnly));
      lines.push(`-- ${exported.name}${typeOnly ? ' (type only)' : ''}`);
      for (const declaration of symbol.declarations ?? []) lines.push(printer.printNode(ts.EmitHint.Unspecified, outside(declaration), declaration.getSourceFile()));
    }
  }
  return `${lines.join('\n')}\n`;
}

// A change here is a change of what people can call. It needs a yes of its own, so it stands in a file people can read.
it('the public names and calls are the agreed ones', async () => {
  await expect(surface(entries)).toMatchFileSnapshot('./surface.txt');
}, 60_000);
