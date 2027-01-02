/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** ifc-lite's kernel for parametric definitions in this process: it evaluates one instance and meshes it, booleans included. */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { evaluateIfcxParamSlice } from '@ifc-lite/wasm/ifcx-param';

export type Bake = typeof evaluateIfcxParamSlice;

let loaded: Promise<Bake> | undefined;

export function loadKernel(): Promise<Bake> {
  loaded ??= import('@ifc-lite/wasm/ifcx-param').then((module) => {
    module.initSync({ module: readFileSync(createRequire(import.meta.url).resolve('@ifc-lite/wasm/ifcx-param_bg.wasm')) });
    return module.evaluateIfcxParamSlice;
  });
  return loaded;
}
