/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The ifcx-param evaluator in this process: the functions the commands call, over the wasm of the npm package. */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { digest, load } from 'ifcx-param';

export interface Evaluator {
  version: string;
  load: typeof load;
  digest: typeof digest;
}

let loaded: Promise<Evaluator> | undefined;

export function loadEvaluator(): Promise<Evaluator> {
  loaded ??= import('ifcx-param').then((module) => {
    module.initSync(readFileSync(createRequire(import.meta.url).resolve('ifcx-param/wasm')));
    return { version: module.version(), load: module.load, digest: module.digest };
  });
  return loaded;
}
