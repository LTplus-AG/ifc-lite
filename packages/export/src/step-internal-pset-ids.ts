/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isValidIfcGuid, uuidToIfcGuid, uuidV5 } from '@ifc-lite/encoding';
import { entityLineText, type PropertySetContext } from './step-property-set-readers.js';
import { skipStepTrivia } from './step-slot-grammar.js';
import { stepRecordHead } from './step-record-frame.js';

/** Fixed namespace for persisted modelling records (#9352). Never change it. */
const INTERNAL_SET_NAMESPACE = '58a2ea4c-2894-483e-88ea-c0e49265b807';
const INTERNAL_SETS = new Set(['IfcLite_StoreyAttachment', 'IfcLite_CurtainWallLayout']);

/** Name both records from the live owner, so copies cannot reuse their source's ids. */
export function internalPropertySetIds(ctx: PropertySetContext, entityId: number, name: string): { set: string; rel: string } | null {
  if (!INTERNAL_SETS.has(name)) return null;
  const view = ctx.mutationView;
  const named = view?.getAttributeMutationsForEntity(entityId).find(m => m.name === 'GlobalId');
  const positional = view?.getPositionalMutationsForEntity(entityId);
  const created = view?.readNewEntity?.(entityId) ?? view?.getNewEntity(entityId);
  const source = created ? null : entityLineText(ctx, entityId);
  const guid = positional?.has(0) ? positional.get(0) : named ? named.value : created?.attributes[0]
    ?? (source ? sourceGuid(source) : null);
  if (typeof guid !== 'string' || !isValidIfcGuid(guid)) return null;
  const set = uuidToIfcGuid(uuidV5(INTERNAL_SET_NAMESPACE, `${guid}/${name}`));
  return { set, rel: uuidToIfcGuid(uuidV5(INTERNAL_SET_NAMESPACE, `${guid}/${name}/IfcRelDefinesByProperties`)) };
}

/** The quoted first argument of a source record; only the head and that argument are read, so a later slot the strict grammar refuses does not cost the record its stable ids. */
function sourceGuid(source: string): string | undefined {
  const head = stepRecordHead(source);
  if (head === null) return undefined;
  const start = skipStepTrivia(source, head.open + 1);
  return start < 0 ? undefined : /^'([^']+)'/.exec(source.slice(start))?.[1];
}
