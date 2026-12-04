/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Reference validator check: single-file load with schema validation on, nothing fetched.
// Usage: IFC5_DEV=<IFC5-development checkout> npx --yes tsx check-bsi.mts <file.ifcx>
// Exits 1 when the validator reports any error. To list more than the first error it drops the
// offending attribute and loads again, at most 500 times. An error it cannot attribute, or one
// whose attribute is already gone, stops the loop, so each error is listed once.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dev = process.env.IFC5_DEV;
if (!dev) throw new Error('set IFC5_DEV to an IFC5-development checkout');
const { LoadIfcxFile } = await import(pathToFileURL(resolve(dev, 'src/ifcx-core/workflows.ts')).href);
const file = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const f = structuredClone(file); const errors: string[] = [];
for (let i = 0; i < 500; i++) {
  try { LoadIfcxFile(f, true, true); break; } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    errors.push(message);
    const mm = /Missing schema "([^"]+)" referenced by \["([^"]+)"\]/.exec(message);
    const m = /\["([^"]+)"\]\.attributes\["([^"]+)"\]/.exec(message);
    const [path, key] = mm ? [mm[2], mm[1]] : m ? [m[1], m[2]] : [null, null];
    let dropped = 0;
    for (const n of f.data) if (n.path === path && n.attributes && Object.hasOwn(n.attributes, key as string)) { delete n.attributes[key as string]; dropped++; }
    if (!dropped) break;
  }
}
console.log('validator errors:', errors.length);
for (const e of errors) console.log('  -', e);
if (errors.length) process.exit(1);
type Tree = { children: Map<string, Tree> };
const root = LoadIfcxFile(file, false, true) as Tree;
let nodes = 0; const walk = (n: Tree) => { nodes++; for (const c of n.children.values()) walk(c); }; walk(root);
console.log('composed tree nodes under the artificial root:', nodes, 'roots:', [...root.children.keys()].join(', '));
