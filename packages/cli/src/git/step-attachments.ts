/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Attachments: STEP records nothing points to, but which point AT geometry, a
 * material, a profile or a property (styles, colour and texture maps, shape
 * aspects, material properties, layers, resource relationships, ...).
 *
 * A walk along forward references never meets them, so the merge has to look
 * them up from the record they describe. Two kinds exist:
 *
 * - `single`: belongs to its target and travels with it. A record type not
 *   listed here belongs to every record it refers to.
 * - `list`: one record gathers many unrelated members (a layer). Membership is
 *   merged per member; the other members are never dragged along.
 *
 * The tables only say when an attachment may be REMOVED together with its
 * target. A type missing from them is kept, never lost.
 */

import type { ParsedStep, StepRecord } from '@ifc-lite/export';
import { getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import {
  canonicalSubgraphHash,
  normalizeStepToken,
  parseStepRecordSlots,
  refsInStepText,
  slotRefId,
  slotRefList,
  type AttachmentIndex,
} from './step-graph.js';

type RecordLike = Pick<StepRecord, 'type' | 'body'>;

/** Target attribute (or slot index) of attachments that belong to one record. */
const SINGLE_TARGET: Readonly<Record<string, string | number>> = {
  IFCSTYLEDITEM: 0,
  IFCINDEXEDCOLOURMAP: 'MappedTo',
  IFCINDEXEDTRIANGLETEXTUREMAP: 'MappedTo',
  IFCINDEXEDPOLYGONALTEXTUREMAP: 'MappedTo',
  IFCTEXTUREMAP: 'MappedTo',
  IFCSHAPEASPECT: 'PartOfProductDefinitionShape',
  IFCMATERIALDEFINITIONREPRESENTATION: 3,
  IFCMATERIALPROPERTIES: 'Material',
  IFCEXTENDEDMATERIALPROPERTIES: 'Material',
  IFCFUELPROPERTIES: 'Material',
  IFCGENERALMATERIALPROPERTIES: 'Material',
  IFCHYGROSCOPICMATERIALPROPERTIES: 'Material',
  IFCMECHANICALMATERIALPROPERTIES: 'Material',
  IFCOPTICALMATERIALPROPERTIES: 'Material',
  IFCPRODUCTSOFCOMBUSTIONPROPERTIES: 'Material',
  IFCTHERMALMATERIALPROPERTIES: 'Material',
  IFCWATERPROPERTIES: 'Material',
  IFCPROFILEPROPERTIES: 'ProfileDefinition',
  IFCGENERALPROFILEPROPERTIES: 'ProfileDefinition',
  IFCSTRUCTURALPROFILEPROPERTIES: 'ProfileDefinition',
  IFCSTRUCTURALSTEELPROFILEPROPERTIES: 'ProfileDefinition',
};

/** Member slot of attachments that gather many records. */
const LIST_TARGET: Readonly<Record<string, number>> = {
  IFCPRESENTATIONLAYERASSIGNMENT: 2,
  IFCPRESENTATIONLAYERWITHSTYLE: 2,
  IFCEXTERNALREFERENCERELATIONSHIP: 3,
  IFCRESOURCEAPPROVALRELATIONSHIP: 2,
  IFCRESOURCECONSTRAINTRELATIONSHIP: 3,
};

/** Coordinate reference records, compared and taken over as one unit. */
export const GEOREF_TYPES: ReadonlySet<string> = new Set([
  'IFCMAPCONVERSION',
  'IFCMAPCONVERSIONSCALED',
  'IFCRIGIDOPERATION',
  'IFCPROJECTEDCRS',
]);

/** Model-level records every merge keeps. */
export const INFRA_TYPES: ReadonlySet<string> = new Set([
  'IFCPROJECT',
  'IFCREPRESENTATIONCONTEXT',
  'IFCGEOMETRICREPRESENTATIONCONTEXT',
  'IFCGEOMETRICREPRESENTATIONSUBCONTEXT',
  'IFCUNITASSIGNMENT',
  'IFCOWNERHISTORY',
  ...GEOREF_TYPES,
]);

export interface AttachmentTargets {
  readonly kind: 'single' | 'list';
  readonly slotIndex: number;
  readonly ids: readonly number[];
}

/** Known targets of an attachment, or `null` when its type or target is unknown. */
export function attachmentTargets(record: RecordLike): AttachmentTargets | null {
  const listSlot = LIST_TARGET[record.type];
  if (listSlot !== undefined) {
    const ids = slotRefList(parseStepRecordSlots(record)[listSlot] ?? '');
    return ids && ids.length > 0 ? { kind: 'list', slotIndex: listSlot, ids } : null;
  }
  const spec = SINGLE_TARGET[record.type];
  if (spec === undefined) return null;
  const slotIndex = typeof spec === 'number' ? spec : getAttributeNamesAcrossSchemas(record.type).indexOf(spec);
  if (slotIndex < 0) return null;
  const id = slotRefId(parseStepRecordSlots(record)[slotIndex] ?? '');
  return id === null ? null : { kind: 'single', slotIndex, ids: [id] };
}

/** `#id`-independent identity of a list attachment: everything except its members. */
function listSignature(
  record: RecordLike,
  memberSlot: number,
  parsed: ParsedStep,
  anchors: ReadonlyMap<number, string>,
): string {
  const slots = parseStepRecordSlots(record).map((slot, index) => {
    if (index === memberSlot) return '*';
    const refs = refsInStepText(slot);
    return refs.length === 0 ? normalizeStepToken(slot) : canonicalSubgraphHash(refs, parsed, anchors, new Map());
  });
  return `${record.type}(${slots.join('|')})`;
}

export interface ModelAttachments extends AttachmentIndex {
  /** Target id -> `single` attachments that travel with it. */
  get(id: number): readonly number[] | undefined;
  /** Member id -> signatures of the list attachments it belongs to. */
  readonly memberSignatures: ReadonlyMap<number, readonly string[]>;
  /** Member id -> list attachment ids it belongs to. */
  readonly listsByMember: ReadonlyMap<number, readonly number[]>;
  readonly signatureByList: ReadonlyMap<number, string>;
  readonly listBySignature: ReadonlyMap<string, number>;
  /** Records nothing refers to, other than elements, relations and model-level records. */
  readonly looseHeads: readonly number[];
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** Ids at least one other record refers to. */
export function referencedIds(records: ReadonlyMap<number, Pick<StepRecord, 'id' | 'body'>>): Set<number> {
  const referenced = new Set<number>();
  for (const record of records.values()) {
    for (const ref of refsInStepText(record.body)) if (ref !== record.id) referenced.add(ref);
  }
  return referenced;
}

const SHARED_GEOM_PRIMITIVES: ReadonlySet<string> = new Set([
  'IFCAXIS2PLACEMENT3D',
  'IFCAXIS2PLACEMENT2D',
  'IFCCARTESIANPOINT',
  'IFCDIRECTION',
]);

/** Index every attachment of one model. `anchors` holds the elements, placements and contexts. */
export function buildModelAttachments(
  parsed: ParsedStep,
  isElement: (id: number) => boolean,
  anchors: ReadonlyMap<number, string>,
): ModelAttachments {
  const referenced = referencedIds(parsed.instances);
  const byTarget = new Map<number, number[]>();
  const memberSignatures = new Map<number, string[]>();
  const listsByMember = new Map<number, number[]>();
  const signatureByList = new Map<number, string>();
  const listBySignature = new Map<string, number>();
  const looseHeads: number[] = [];

  for (const record of parsed.instances.values()) {
    if (isElement(record.id) || record.type.startsWith('IFCREL') || INFRA_TYPES.has(record.type)) continue;
    const isHead = !referenced.has(record.id);
    if (isHead) looseHeads.push(record.id);
    const targets = attachmentTargets(record);
    if (targets?.kind === 'list') {
      const signature = listSignature(record, targets.slotIndex, parsed, anchors);
      signatureByList.set(record.id, signature);
      if (!listBySignature.has(signature)) listBySignature.set(signature, record.id);
      for (const member of new Set(targets.ids)) {
        push(memberSignatures, member, signature);
        push(listsByMember, member, record.id);
      }
    } else if (targets) {
      push(byTarget, targets.ids[0], record.id);
    } else if (isHead) {
      for (const ref of new Set(refsInStepText(record.body))) {
        const refRec = parsed.instances.get(ref);
        if (!anchors.has(ref) && (!refRec || !SHARED_GEOM_PRIMITIVES.has(refRec.type))) {
          push(byTarget, ref, record.id);
        }
      }
    }
  }
  return {
    get: (id) => byTarget.get(id),
    memberSignatures,
    listsByMember,
    signatureByList,
    listBySignature,
    looseHeads,
  };
}
