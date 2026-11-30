/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getHostProtocolSchemas } from '../src/schema/index.js';

const HOST_PROTOCOL_SCHEMAS = getHostProtocolSchemas();
import type { Transcript } from '../src/testing/index.js';

export const TRANSCRIPT_DIR = fileURLToPath(new URL('../transcripts/', import.meta.url));
export const SCHEMA_DIR = fileURLToPath(new URL('../schemas/', import.meta.url));

export function transcripts(): Transcript[] {
  return readdirSync(TRANSCRIPT_DIR).filter((f) => f.endsWith('.json')).sort()
    .map((f) => JSON.parse(readFileSync(TRANSCRIPT_DIR + f, 'utf8')) as Transcript);
}

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validators = Object.fromEntries(Object.entries(HOST_PROTOCOL_SCHEMAS).map(([name, schema]) => [name, ajv.compile(schema)]));

/** Validate a message against the schema of its version and direction; returns the errors, or null. */
export function schemaErrors(version: 1 | 2, from: 'host' | 'viewer', message: unknown): string | null {
  const validate = validators[`v${version}-${from}-message`];
  return validate(message) ? null : ajv.errorsText(validate.errors);
}
