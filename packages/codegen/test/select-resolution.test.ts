/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { parseExpressRules } from '../src/express/declaration-parser.js';
import { SchemaIndex } from '../src/validators/schema-index.js';
import { emitZodSchemas } from '../src/validators/zod-emitter.js';

class CountingIndex extends SchemaIndex {
  lookups = 0;

  override type(name: string) {
    this.lookups++;
    return super.type(name);
  }

  override entity(name: string) {
    this.lookups++;
    return super.entity(name);
  }
}

function emit(declarations: string) {
  const index = new CountingIndex(parseExpressRules('SCHEMA Example;\n' + declarations + '\nEND_SCHEMA;'));
  const output = emitZodSchemas(index, '', './runtime.js', 'zod');
  return { output, lookups: index.lookups };
}

it.each([16, 64, 256])('resolves a forward SELECT shared by %i types with linear lookups (#15259)', count => {
  const names = Array.from({ length: count }, (_, i) => 'Part' + i);
  const schema = (members: string) => [
    'TYPE Code = STRING; END_TYPE;',
    'TYPE Price = REAL; END_TYPE;',
    ...names.map(name => `ENTITY ${name}; END_ENTITY;`),
    ...names.map((_, i) => `TYPE Choice${i} = SELECT (${members}); END_TYPE;`),
    `TYPE Shared = SELECT (${names.join(', ')}, Code); END_TYPE;`,
  ].join('\n');

  // Every entity alternative emits the same reference schema. A repeated value
  // type must keep its first position, including through case-insensitive lookup.
  const nested = emit(schema('Price, sHARED, Code'));
  expect(nested.output).toBe(emit(schema('Price, Part0, Code')).output);
  expect(nested.lookups).toBeLessThanOrEqual(12 * count);
});

it('keeps the first-seen order for each entry into a recursive SELECT (#15259)', () => {
  const types = `
    TYPE X = REAL; END_TYPE;
    TYPE Y = INTEGER; END_TYPE;
    TYPE Z = STRING; END_TYPE;
  `;
  const recursive = emit(types + `
    TYPE A = SELECT (X, B, Y); END_TYPE;
    TYPE B = SELECT (A, Z); END_TYPE;
    TYPE Both = SELECT (B, A); END_TYPE;
  `);
  const expanded = emit(types + `
    TYPE A = SELECT (X, Z, Y); END_TYPE;
    TYPE B = SELECT (X, Y, Z); END_TYPE;
    TYPE Both = SELECT (X, Y, Z); END_TYPE;
  `);
  expect(recursive.output).toBe(expanded.output);
});
