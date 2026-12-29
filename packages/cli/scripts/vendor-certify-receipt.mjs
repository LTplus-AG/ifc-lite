/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Copies the built `@ifc-lite/certify-receipt` into `dist/vendor` and points the
 * compiled command at the copy. That package is private, so a runtime
 * dependency on it would make `npm install @ifc-lite/cli` fail.
 */

import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const source = dirname(createRequire(import.meta.url).resolve('@ifc-lite/certify-receipt'));
const target = join(dist, 'vendor', 'certify-receipt');
rmSync(target, { recursive: true, force: true });
cpSync(source, target, { recursive: true, filter: path => !/browser\.|\.map$/.test(path) });

const command = join(dist, 'commands', 'verify-receipt.js');
const text = readFileSync(command, 'utf8');
const vendored = text.replaceAll("'@ifc-lite/certify-receipt/node'", "'../vendor/certify-receipt/node.js'");
// A second build without a change in the source finds the import already replaced.
if (!vendored.includes("'../vendor/certify-receipt/node.js'") || vendored.includes('@ifc-lite/certify-receipt')) {
  throw new Error('dist/commands/verify-receipt.js does not import @ifc-lite/certify-receipt/node as expected');
}
writeFileSync(command, vendored);
