/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What `check-codegen-sync.mjs` expects in the parser's per-version registry mirrors. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * `schema-registry-decoder.ts` in the parser's `ifc4x3/` and `ifc2x3/`
 * mirrors. The generated decoder is the same for every schema, so these two
 * re-export the IFC4 mirror's copy and a bundle of all three registries
 * carries it once. That is only right while the text IS the same:
 * `mirrorSubset` refuses a schema whose decoder differs.
 */
export const SHARED_DECODER_REEXPORT = `/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The decoder is the same for every schema. The three registries here share one copy, so a bundle carries it once.
export * from '../schema-registry-decoder.js';
`;

/** Write into `subset` what the parser's mirror of `schemaOut` must hold, given the IFC4 generation it shares a decoder with. */
export function mirrorSubset(schemaOut, ifc4Out, subset) {
  const decoder = 'schema-registry-decoder.ts';
  if (readFileSync(join(schemaOut, decoder), 'utf8') !== readFileSync(join(ifc4Out, decoder), 'utf8')) {
    throw new Error(`${decoder} differs between ${schemaOut} and ${ifc4Out}: the parser's mirrors can no longer share one`);
  }
  mkdirSync(subset, { recursive: true });
  writeFileSync(join(subset, 'schema-registry.ts'), readFileSync(join(schemaOut, 'schema-registry.ts')));
  writeFileSync(join(subset, decoder), SHARED_DECODER_REEXPORT);
}
