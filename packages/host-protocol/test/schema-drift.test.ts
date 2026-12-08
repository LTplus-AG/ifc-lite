/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The committed `schemas/*.json` are generated from `src/schema`. This fails
 * when they drift; `pnpm --filter @ifc-lite/host-protocol schema:write`
 * rewrites them.
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getHostProtocolSchemas } from '../src/schema/index.js';

const HOST_PROTOCOL_SCHEMAS = getHostProtocolSchemas();
import { SCHEMA_DIR } from './helpers.js';

const render = (schema: unknown) => `${JSON.stringify(schema, null, 2)}\n`;

describe('committed JSON Schemas', () => {
  if (process.env.HOST_PROTOCOL_WRITE_SCHEMAS === '1') {
    for (const [name, schema] of Object.entries(HOST_PROTOCOL_SCHEMAS)) writeFileSync(`${SCHEMA_DIR}${name}.json`, render(schema));
  }

  it('are exactly the generated ones, with no extra file', () => {
    expect(readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.json')).sort()).toEqual(Object.keys(HOST_PROTOCOL_SCHEMAS).map((n) => `${n}.json`).sort());
    for (const [name, schema] of Object.entries(HOST_PROTOCOL_SCHEMAS)) {
      expect(readFileSync(`${SCHEMA_DIR}${name}.json`, 'utf8'), `schemas/${name}.json is stale: run schema:write`).toBe(render(schema));
    }
  });
});
