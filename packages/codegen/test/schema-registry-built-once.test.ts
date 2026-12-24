/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One generation needs the registry three times: in the string it returns, in
 * the file it writes and in the list of relationship types. It must build it once.
 */

import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateFromSchema } from '../src/index.js';
import { buildSchemaRegistry, encodeSchemaRegistry } from '../src/schema-registry-codec.js';

vi.mock('../src/schema-registry-codec.js', async (importOriginal) => {
  const codec = await importOriginal<typeof import('../src/schema-registry-codec.js')>();
  return {
    ...codec,
    buildSchemaRegistry: vi.fn(codec.buildSchemaRegistry),
    encodeSchemaRegistry: vi.fn(codec.encodeSchemaRegistry),
  };
});

const outputDir = mkdtempSync(join(tmpdir(), 'codegen-registry-once-'));
afterEach(() => rmSync(outputDir, { recursive: true, force: true }));

it('builds and encodes the registry once per generation', () => {
  const returned = generateFromSchema(`
    SCHEMA ONCE;

    ENTITY IfcRelationship;
      Name : OPTIONAL IfcLabel;
    END_ENTITY;

    ENTITY IfcRelJoins
      SUBTYPE OF (IfcRelationship);
    END_ENTITY;

    END_SCHEMA;
  `, outputDir).schemaRegistry;

  expect(buildSchemaRegistry).toHaveBeenCalledTimes(1);
  expect(encodeSchemaRegistry).toHaveBeenCalledTimes(1);

  // Both forms carry the same encoded registry.
  const encodedLine = (code: string): string | undefined => /^const ENCODED_SCHEMA_REGISTRY = .*$/m.exec(code)?.[0];
  const written = readFileSync(join(outputDir, 'schema-registry.ts'), 'utf-8');
  expect(encodedLine(returned)).toContain('IfcRelJoins');
  expect(encodedLine(written)).toBe(encodedLine(returned));
});
