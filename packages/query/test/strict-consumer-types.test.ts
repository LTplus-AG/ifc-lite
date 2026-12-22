/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Strict consumer compile tests for the two Query 3.0 signature changes (#14301).
 *
 * Two layers, because the change is type-only and erases to identical JS:
 *
 * 1. Compile-time assertions (`expectTypeOf`, `@ts-expect-error`) on the source
 *    types. `typecheck-tests.mjs` checks them, and the revert oracle observes
 *    a type-only change through that typecheck rather than through Vitest.
 * 2. Exact-code consumer cases. Each is a small module that imports
 *    `@ifc-lite/query` by its package name under `strict` NodeNext settings
 *    and is compiled with the TypeScript API. `paths` points that name at
 *    this package's `src/index.ts`, so a source revert needs no rebuild.
 *    `@ifc-lite/data` and `@ifc-lite/parser` resolve through the workspace
 *    links to their own `dist`, as they do for a real consumer. Turbo's `test`
 *    task depends on `build`, so those exist.
 *
 * The cases pin the exact diagnostic codes listed in the README's
 * "Migrating from 2.x" section. TS2345 for an `unknown` comparison value and
 * TS2532 for a chained unchecked `getProperties` lookup are the two breaks
 * #13430 and #13649 hit. TS18048 is the same break when the lookup is stored in
 * a variable first. Against the 2.x `any` signatures these cases compile
 * cleanly, so this file fails if either signature is widened back.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeAll, describe, expect, expectTypeOf, it } from 'vitest';
import type { PropertyValue } from '@ifc-lite/data';
import type { PropertySet } from '@ifc-lite/parser';
import type { EntityQuery, QueryInterface } from '../src/index.js';

describe('Query 3.0 source signatures (checked by typecheck-tests, #14301)', () => {
  // These assertions do nothing at run time. They fail the package's test
  // typecheck if either signature goes back to `any`: `expectTypeOf` rejects
  // `any`, and an unused `@ts-expect-error` is itself an error (TS2578).
  it('whereProperty takes exactly PropertyValue', () => {
    expectTypeOf<Parameters<EntityQuery['whereProperty']>[3]>().toEqualTypeOf<PropertyValue>();
    const typeOnly = (query: EntityQuery, raw: unknown, wrapped: { value: number }): void => {
      // @ts-expect-error TS2345: an unknown value must be narrowed first.
      query.whereProperty('Pset_WallCommon', 'FireRating', '=', raw);
      // @ts-expect-error TS2345: an object is not a PropertyValue.
      query.whereProperty('Pset_WallCommon', 'FireRating', '=', wrapped);
    };
    void typeOnly;
  });

  it('getProperties returns exactly Map<string, PropertySet>', () => {
    expectTypeOf<ReturnType<QueryInterface['getProperties']>>().toEqualTypeOf<Map<string, PropertySet>>();
    const typeOnly = (iface: QueryInterface): string =>
      // @ts-expect-error TS2532: Map.get may return undefined.
      iface.getProperties(1).get('Pset_WallCommon').name;
    void typeOnly;
  });
});

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_ENTRY = path.join(PKG_DIR, 'src', 'index.ts');
// The dependencies' built declarations, which the consumer program needs.
const DEP_ENTRIES = ['data', 'parser'].map((name) => path.join(PKG_DIR, '..', name, 'dist', 'index.d.ts'));
// Inside the package directory, so the dependencies resolve from this
// package's node_modules.
const CONSUMER_DIR = path.join(PKG_DIR, '__strict_consumer__');

const HEADER = `import { EntityQuery, QueryInterface } from '@ifc-lite/query';
import type { PropertyValue } from '@ifc-lite/data';
import type { PropertySet } from '@ifc-lite/parser';
declare const query: EntityQuery;
declare const iface: QueryInterface;
export {};
`;

/** Consumer bodies, compiled together in one program and checked per file. */
const CASES = {
  // --- EntityQuery.whereProperty -------------------------------------------
  whereUnknown: `declare const raw: unknown;
query.whereProperty('Pset_WallCommon', 'FireRating', '=', raw);`,
  whereUndefined: `query.whereProperty('Pset_WallCommon', 'FireRating', '=', undefined);`,
  // A typed object, not a literal: a literal is first checked for excess
  // properties, which reports TS2561 or TS2353 depending on its keys.
  whereObject: `declare const wrapped: { value: number };
query.whereProperty('Pset_WallCommon', 'FireRating', '=', wrapped);`,
  whereAccepted: `declare const pv: PropertyValue;
query
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .whereProperty('Pset_WallCommon', 'ThermalTransmittance', '<=', 0.25)
  .whereProperty('Pset_WallCommon', 'FireRating', 'startsWith', 'REI')
  .whereProperty('Pset_WallCommon', 'Reference', '!=', null)
  .whereProperty('Pset_WallCommon', 'Tags', '=', ['a', 1, false])
  .whereProperty('Pset_WallCommon', 'Status', '=', pv);`,
  // Callers that already pass \`any\` keep compiling; only \`unknown\` and
  // non-PropertyValue types need a change.
  whereAny: `declare const loose: any;
query.whereProperty('Pset_WallCommon', 'FireRating', '=', loose);`,
  // The README's migration guard, verbatim in shape.
  whereMigrated: `function isPropertyValue(v: unknown): v is PropertyValue {
  if (v === null) return true;
  if (Array.isArray(v)) return v.every(isPropertyValue);
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
}
declare const raw: unknown;
if (isPropertyValue(raw)) query.whereProperty('Pset_WallCommon', 'FireRating', '=', raw);
type WhereValue = Parameters<EntityQuery['whereProperty']>[3];
declare const whereValue: WhereValue;
const sameType: PropertyValue = whereValue;
if (isPropertyValue(raw)) { const back: WhereValue = raw; void back; }
void sameType;`,

  // --- QueryInterface.getProperties ----------------------------------------
  propsUnchecked: `const name: string = iface.getProperties(1).get('Pset_WallCommon').name;
void name;`,
  // The same mistake through a variable, which TypeScript reports by name.
  propsUncheckedVariable: `const pset = iface.getProperties(1).get('Pset_WallCommon');
const name: string = pset.name;
void name;`,
  propsChecked: `const props: Map<string, PropertySet> = iface.getProperties(1);
const pset = props.get('Pset_WallCommon');
if (pset) {
  const name: string = pset.name;
  const fireRating = pset.properties.get('FireRating')?.value;
  void name; void fireRating;
}
const optional = iface.getProperties(1).get('Pset_WallCommon')?.properties.size ?? 0;
const asserted = iface.getProperties(1).get('Pset_WallCommon')!.name;
void optional; void asserted;`,
  // Proves the map values are no longer \`any\`.
  propsUnknownMember: `const x = iface.getProperties(1).get('Pset_WallCommon')?.notAMember;
void x;`,
  propsWrongType: `const n: number = iface.getProperties(1).get('Pset_WallCommon')!.name;
void n;`,
} as const;

type CaseName = keyof typeof CASES;

const STRICT: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
  paths: { '@ifc-lite/query': [SRC_ENTRY] },
};

function fileOf(name: string): string {
  return path.join(CONSUMER_DIR, `${name}.ts`);
}

/** Compile every case as its own module; return the diagnostic codes per case. */
function compileCases(names: readonly CaseName[], options: ts.CompilerOptions): Map<CaseName, number[]> {
  const sources = new Map(names.map((n) => [fileOf(n), HEADER + CASES[n]]));
  const host = ts.createCompilerHost(options, true);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (f) => sources.has(f) || fileExists.call(host, f);
  host.readFile = (f) => sources.get(f) ?? readFile.call(host, f);
  host.getSourceFile = (f, lang, onError, shouldCreate) => {
    const text = sources.get(f);
    return text !== undefined
      ? ts.createSourceFile(f, text, lang, true)
      : getSourceFile.call(host, f, lang, onError, shouldCreate);
  };
  const program = ts.createProgram([...sources.keys()], options, host);

  const global = program.getGlobalDiagnostics().map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  expect(global, 'global diagnostics in the consumer program').toEqual([]);

  const out = new Map<CaseName, number[]>();
  for (const name of names) {
    const sf = program.getSourceFile(fileOf(name));
    if (!sf) throw new Error(`consumer case ${name} was not part of the program`);
    const diags = [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)];
    out.set(name, diags.map((d) => d.code));
  }
  return out;
}

describe('strict consumers of @ifc-lite/query 3.x (#14301)', () => {
  let codes: Map<CaseName, number[]>;

  beforeAll(() => {
    for (const entry of DEP_ENTRIES) {
      expect(
        existsSync(entry),
        `${entry} is missing: build the dependencies first, e.g. \`pnpm turbo build --filter=@ifc-lite/query\``,
      ).toBe(true);
    }
    codes = compileCases(Object.keys(CASES) as CaseName[], STRICT);
  }, 60_000);

  it('resolves @ifc-lite/query and its dependencies', () => {
    // A module resolution failure (TS2307) would make every type `any` and let
    // the negative cases below pass for the wrong reason.
    for (const [name, list] of codes) expect(list, name).not.toContain(2307);
  });

  describe('EntityQuery.whereProperty value: PropertyValue', () => {
    it('rejects an unknown value with TS2345', () => {
      expect(codes.get('whereUnknown')).toEqual([2345]);
    });

    it('rejects undefined and a typed non-PropertyValue object with TS2345', () => {
      expect(codes.get('whereUndefined')).toEqual([2345]);
      expect(codes.get('whereObject')).toEqual([2345]);
    });

    it('accepts every PropertyValue shape', () => {
      expect(codes.get('whereAccepted')).toEqual([]);
    });

    it('still accepts callers that pass any', () => {
      expect(codes.get('whereAny')).toEqual([]);
    });

    it('compiles the documented migration (type guard, parameter type)', () => {
      expect(codes.get('whereMigrated')).toEqual([]);
    });
  });

  describe('QueryInterface.getProperties returns Map<string, PropertySet>', () => {
    it('rejects a chained unchecked lookup with TS2532', () => {
      expect(codes.get('propsUnchecked')).toEqual([2532]);
    });

    it('rejects an unchecked lookup stored in a variable with TS18048', () => {
      expect(codes.get('propsUncheckedVariable')).toEqual([18048]);
    });

    it('compiles checked, optional-chained and asserted lookups', () => {
      expect(codes.get('propsChecked')).toEqual([]);
    });

    it('types the map values as PropertySet, not any', () => {
      expect(codes.get('propsUnknownMember')).toEqual([2339]);
      expect(codes.get('propsWrongType')).toEqual([2322]);
    });

    it('only breaks consumers that enable strictNullChecks', () => {
      const loose = compileCases(['propsUnchecked', 'propsUncheckedVariable'], {
        ...STRICT,
        strict: false,
        strictNullChecks: false,
      });
      expect(loose.get('propsUnchecked')).toEqual([]);
      expect(loose.get('propsUncheckedVariable')).toEqual([]);
    });
  });
});
