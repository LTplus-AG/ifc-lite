/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export * from '../../../../../packages/create/src/in-store/element-transform-plan.js';

import { planElementTransform as planRoots, type TransformPlanInput, type TransformPlan } from '../../../../../packages/create/src/in-store/element-transform-plan.js';
import { placementGraph } from '@/lib/model-placement/placement-dependents';

/** The writer already defers selected descendants to their roots. Include unselected descendants in viewer previews. */
export function planElementTransform(input: TransformPlanInput): TransformPlan {
  const plan = planRoots(input);
  const carried = placementGraph(input.dataStore, input.view).dependents(plan.roots.map((root) => root.expressId));
  return { ...plan, carried: [...new Set([...plan.carried, ...carried])] };
}
