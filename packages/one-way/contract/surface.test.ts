/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const source = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const ENTRIES = ['index', 'viewer', 'drawing', 'bcf'] as const;

/** Every public name with its whole declaration, without comments. */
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
      for (const declaration of symbol.declarations ?? []) {
        const shown = ts.isFunctionDeclaration(declaration)
          ? ts.factory.updateFunctionDeclaration(declaration, declaration.modifiers, undefined, declaration.name, declaration.typeParameters, declaration.parameters, declaration.type, undefined)
          : declaration;
        lines.push(printer.printNode(ts.EmitHint.Unspecified, shown, declaration.getSourceFile()));
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

const entries = Object.fromEntries(ENTRIES.map((entry) => [entry, join(source, `${entry}.ts`)]));

// A change here is a change of what people can call. It needs a yes of its own, so it stands in a file people can read.
it('the public names and calls are the agreed ones', async () => {
  await expect(surface(entries)).toMatchFileSnapshot('./surface.txt');
}, 60_000);
