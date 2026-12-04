/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Reference validator check: single-file load with schema validation on, nothing fetched.
// Usage: IFC5_DEV=<IFC5-development checkout> npx --yes tsx check-bsi.ts <file.ifcx>
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dev = process.env.IFC5_DEV;
if (!dev) throw new Error('set IFC5_DEV to an IFC5-development checkout');
const { LoadIfcxFile } = await import(pathToFileURL(resolve(dev, 'src/ifcx-core/workflows.ts')).href);
const file = JSON.parse(readFileSync(process.argv[2], 'utf8'));
// Collect every error: on each failure drop the offending attribute and retry.
const f = structuredClone(file); const errors: string[] = [];
for (let i = 0; i < 500; i++) {
  try { LoadIfcxFile(f, true, true); break; } catch (e: any) {
    errors.push(e.message);
    const mm = /Missing schema "([^"]+)" referenced by \["([^"]+)"\]/.exec(e.message);
    const m = /\["([^"]+)"\]\.attributes\["([^"]+)"\]/.exec(e.message);
    const [path, key] = mm ? [mm[2], mm[1]] : m ? [m[1], m[2]] : [null, null];
    if (!path) break;
    for (const n of f.data) if (n.path === path && n.attributes) delete n.attributes[key!];
  }
}
console.log('validator errors:', errors.length);
for (const e of errors) console.log('  -', e);
const root: any = LoadIfcxFile(file, false, true);
let nodes = 0; const walk = (n: any) => { nodes++; for (const c of n.children.values()) walk(c); }; walk(root);
console.log('composed tree nodes under the artificial root:', nodes, 'roots:', [...root.children.keys()].join(', '));
