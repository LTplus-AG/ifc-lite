/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Reference federation check: federates two files in both orders with the reference `Federate`
// and loads each result with schema validation on, nothing fetched.
// Usage: IFC5_DEV=<IFC5-development checkout> npx --yes tsx check-bsi-federate.mts <a.ifcx> <b.ifcx>
// Exits 1 when either order fails to load.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dev = process.env.IFC5_DEV;
if (!dev) throw new Error('set IFC5_DEV to an IFC5-development checkout');
const { Federate, LoadIfcxFile } = await import(pathToFileURL(resolve(dev, 'src/ifcx-core/workflows.ts')).href);
const [a, b] = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, 'utf8')));
if (!a || !b) throw new Error('usage: check-bsi-federate.mts <a.ifcx> <b.ifcx>');
let failed = 0;
for (const files of [[a, b], [b, a]]) {
  const label = files.map((f) => f.header.id).join(' then ');
  try {
    const root = LoadIfcxFile(Federate(structuredClone(files)), true, true) as { children: Map<string, unknown> };
    console.log(`${label}: loaded, roots ${root.children.size}`);
  } catch (e) { failed++; console.log(`${label}: ${e instanceof Error ? e.message : String(e)}`); }
}
if (failed) process.exit(1);
