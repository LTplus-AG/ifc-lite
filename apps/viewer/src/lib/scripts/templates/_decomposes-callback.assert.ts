/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export {} // module boundary (stripped by transpiler)

// Compile-only type pin — not a user-facing template (#16138). Verifies that
// `entities.map(bim.query.decomposes)` keeps type-checking alongside the
// two-argument `{ transitive: true }` call against `bim-globals.d.ts`.
const entities = bim.query.byType('IfcWall');
const mapped: BimEntity[][] = entities.map(bim.query.decomposes);
const deep: BimEntity[] = entities[0] ? bim.query.decomposes(entities[0], { transitive: true }) : [];
void mapped;
void deep;
