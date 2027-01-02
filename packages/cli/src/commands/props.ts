/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite props <file.ifc> --id <expressId>
 *
 * Show all properties, quantities, materials, and classifications for an entity.
 */

import { createReadOnlyInheritedContext } from '../type-inherited-values.js';
import { printJson, getFlag, fatal, positionals, parseExpressId } from '../output.js';
import { sanitizeQuantitySetsForJson, sanitizeTypePropertiesForJson } from './quantity-json.js';

/** Flags that take a value: the value is never the model path (`--id 5 m.ifc`). */
const PROPS_VALUE_FLAGS = new Set(['--id']);

export async function propsCommand(args: string[]): Promise<void> {
  const [filePath] = positionals(args, PROPS_VALUE_FLAGS);
  const idStr = getFlag(args, '--id');
  if (!filePath || !idStr) fatal('Usage: ifc-lite props <file.ifc> --id <expressId>');

  const expressId = parseExpressId(idStr);
  if (expressId === undefined) fatal(`--id must be an express ID such as 42 or #42, got "${idStr}" (a GlobalId is not accepted)`);

  const { bim } = await createReadOnlyInheritedContext(filePath);

  const ref = { modelId: 'default', expressId };
  const entity = bim.entity(ref);
  if (!entity) fatal(`Entity #${expressId} not found`);

  const result: Record<string, unknown> = {
    type: entity.type,
    name: entity.name,
    globalId: entity.globalId,
    description: entity.description || undefined,
    objectType: entity.objectType || undefined,
    attributes: bim.attributes(ref),
    properties: bim.properties(ref),
    quantities: sanitizeQuantitySetsForJson(bim.quantities(ref)),
    classifications: bim.classifications(ref),
    materials: bim.materials(ref),
    typeProperties: sanitizeTypePropertiesForJson(bim.typeProperties(ref)),
    relationships: bim.relationships(ref),
  };

  printJson(result);
}
