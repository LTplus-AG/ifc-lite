/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { FederatedModel, ViewerState } from '@/store';
import { shallow } from 'zustand/shallow';

const inputsByModels = new WeakMap<ViewerState['models'], readonly unknown[]>();

/** Ordered, shallow model inputs for evidence and native review. The cache
 * writer can publish a new model record after load without changing these inputs. */
export function selectModelEvidenceInputs({ models }: Pick<ViewerState, 'models'>): readonly unknown[] {
  const known = inputsByModels.get(models);
  if (known) return known;
  const inputs: unknown[] = [];
  for (const [id, model] of models) {
    const fields = (Object.keys(model) as Array<keyof FederatedModel>).filter(key => key !== 'cacheState').sort();
    inputs.push(id, fields.length);
    for (const field of fields) inputs.push(field, model[field]);
  }
  inputsByModels.set(models, inputs);
  return inputs;
}

export function sameModelEvidence(a: ViewerState['models'], b: ViewerState['models']): boolean {
  return a === b || shallow(selectModelEvidenceInputs({ models: a }), selectModelEvidenceInputs({ models: b }));
}
