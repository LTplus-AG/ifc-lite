/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// glb.mjs IN.glb OUT.glb [positionBits]: positions only, welded, ordered for the cache, quantised, meshopt-compressed.
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// The landing page depends on the CLI only, so its libraries are found through it.
const cli = createRequire(realpathSync(new URL('../../node_modules/@gltf-transform/cli/package.json', import.meta.url)));
const use = (name) => import(pathToFileURL(cli.resolve(name)).href);
const { NodeIO } = await use('@gltf-transform/core');
const { EXTMeshoptCompression, KHRMeshQuantization } = await use('@gltf-transform/extensions');
const { prune, quantize, reorder, weld } = await use('@gltf-transform/functions');
const { MeshoptEncoder } = await use('meshoptimizer');

const [source, target, bits = '16'] = process.argv.slice(2);
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const document = await io.read(source);
for (const mesh of document.getRoot().listMeshes()) {
  for (const primitive of mesh.listPrimitives()) {
    for (const name of primitive.listSemantics()) if (name === 'NORMAL') primitive.setAttribute(name, null);
    primitive.setMaterial(null);
  }
}
await document.transform(weld(), reorder({ encoder: MeshoptEncoder }), quantize({ quantizePosition: Number(bits) }), prune({ keepAttributes: true }));
document.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
await io.write(target, document);
