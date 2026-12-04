/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Reference validator check through the layer stack builder, which fetches the imported schemas
// over the network. Usage: IFC5_DEV=<IFC5-development checkout> npx --yes tsx check-bsi-stack.mts <file.ifcx>
// Exits 1 when the build fails.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dev = process.env.IFC5_DEV;
if (!dev) throw new Error('set IFC5_DEV to an IFC5-development checkout');
const layers = (p: string) => import(pathToFileURL(resolve(dev, 'src/ifcx-core/layers', p)).href);
const { IfcxLayerStackBuilder } = await layers('layer-stack.ts');
const { FetchLayerProvider } = await layers('fetch-layer-provider.ts');
const ex = JSON.parse(readFileSync(process.argv[2], 'utf8'));
class P extends FetchLayerProvider { async GetLayerByURI(uri: string) { if (uri === 'MAIN') return ex; return super.GetLayerByURI(uri); } }
const r = await new IfcxLayerStackBuilder(new P()).FromId('MAIN').Build();
console.log(r instanceof Error ? 'BUILD ERROR: ' + r.message : 'BUILD OK');
if (r instanceof Error) process.exit(1);
