// SPDX-License-Identifier: MPL-2.0
/**
 * Re-export shared PredefinedType schema-domain validation from `@ifc-lite/data`
 * alongside the mutation-overlay named-edit projection (#15380).
 */
import {
  resolvePredefinedTypeChoice,
  type PredefinedTypeResolution,
  type PredefinedTypeSourceKind,
} from '@ifc-lite/data';
import type { ModelSchema } from './schema-attribute-names.js';

export { resolvePredefinedTypeChoice, type PredefinedTypeResolution, type PredefinedTypeSourceKind };

/**
 * An entity's named edits as the saved file has them after its class change
 * `target`, for a reader that lays them over the source attributes. The class's
 * own choice is no named edit: it comes first here, as `USERDEFINED` with its
 * label when the class does not know it. A carried value that the class cannot
 * hold is left out.
 */
export function namedEditsAfterClassChange(
  edits: ReadonlyArray<{ name: string; value: string }>,
  target: { newType: string; predefinedType?: string | null } | null | undefined,
  schema?: ModelSchema,
): ReadonlyArray<{ name: string; value: string }> {
  if (!target) return edits;
  const { newType, predefinedType } = target;
  if (!predefinedType) {
    return edits.filter(({ name, value }) => name !== 'PredefinedType'
      || !resolvePredefinedTypeChoice(newType, value, 'named', schema).warning);
  }
  const others = edits.filter(({ name }) => name !== 'PredefinedType');
  const choice = resolvePredefinedTypeChoice(newType, predefinedType, 'class', schema);
  if (choice.warning) return others;
  const { objectType, objectTypeAttribute } = choice;
  return [
    { name: 'PredefinedType', value: choice.predefinedType ?? '$' },
    // An edit of the label itself wins, as in STEP.
    ...(objectType !== undefined && objectTypeAttribute && !others.some(({ name }) => name === objectTypeAttribute) ? [{ name: objectTypeAttribute, value: objectType }] : []),
    ...others,
  ];
}
