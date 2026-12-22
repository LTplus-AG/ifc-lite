/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { composeFederated } from '../federated-composition.js';
import { LayerStack } from '../layer-stack.js';
import type { IfcxFile } from '../types.js';
import { checkBakedNodes } from './baked-nodes.js';
import type { ParamDiagnostic } from './evaluator.js';
import { PARAM_BAKED, PARAM_DERIVED } from './inputs-hash.js';

/** The known stored-bake digest failures of a layer stack, weakest layer first.
 * Does not tessellate, evaluate, or alter any layer. */
export function storedBakeDiagnostics(files: readonly IfcxFile[]): ParamDiagnostic[] {
  if (!files.some(file => file.data.some(node => node.attributes &&
    (Object.hasOwn(node.attributes, PARAM_BAKED) || Object.hasOwn(node.attributes, PARAM_DERIVED))))) return [];
  const stack = new LayerStack();
  for (const [index, file] of files.entries()) stack.addLayer(file, new ArrayBuffer(0), `layer-${index}`);
  const diagnostics: ParamDiagnostic[] = [];
  for (const [node, { error }] of checkBakedNodes(composeFederated(stack).composed)) {
    if (error?.code === 'outputDigest') {
      diagnostics.push({ path: node.path, status: 'invalid', code: error.code, message: error.message });
    }
  }
  return diagnostics;
}
