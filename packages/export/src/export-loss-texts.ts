/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * More English lines for `export-warning-details.ts` (#14777): values written
 * rounded or left out, schedule data IFC4 has no place for, edits a delta
 * cannot carry, IFC2X3 relations that changed, and what an anonymized export
 * could not make anonymous. A parameter that ends in `En` holds English words
 * for this line only; the others hold the same facts without words, for other
 * languages.
 */

/** A property or quantity `name` in `set`. `element` is `#id` or `#id (GlobalId)`. `value` is the value given: text in quotes, or a number. */
export interface SetValue { name: string; set: string; element: string; value: string }
/** Attribute `attribute` of the edited record `#id`. */
export interface AttributeValue { attribute: string; id: number; type: string; value: string }
/** `attributes` are the IFC names of what is missing. */
export interface ScheduleLoss { count: number; type: string; lostEn: string; attributes: string }
/** `ids` names the first records and how many more there are, as `#1, #2, … (+3)`. */
export interface Undelivered { count: number; ids: string; idsEn: string }
/** Record `#id` whose `attribute` leads to `#target`. */
export interface PlacementSlot { id: number; attribute: string; target: number }

const propertyAt = ({ name, set, element, value }: SetValue) => `Property '${name}' in '${set}' of ${element}: ${value}`;
const attributeAt = ({ attribute, id, type, value }: AttributeValue) => `Attribute ${attribute} of #${id} (${type}): ${value}`;
const wholeOnly = (written: string, holder: string) => `was written as ${written}, because this ${holder} holds whole numbers only.`;
const notWhole = (holder: string) => `cannot be written as a whole number, so the ${holder} was written without a value.`;
const notFinite = (holder: string) => `is not a finite number, so the ${holder} was written without a value.`;

const OWN_LINE = "a full export applies one by rewriting the entity's own line, and a delta contains no source lines";
const REMOVAL = 'a removal produces no replacement content for a delta to carry (a full export applies it by omitting the removed lines)';

function undelivered(nouns: string, why: string) {
  return ({ count, idsEn }: Undelivered): string => `deltaOnly export carried no ${nouns} for ${count} existing ${count === 1 ? 'entity' : 'entities'} `
    + `(${idsEn}): ${why}. Export with deltaOnly disabled to apply ${count === 1 ? 'it' : 'them'}.`;
}

const setsSwapped = (kind: string) => ({ name, idsEn }: { name: string; ids: string; idsEn: string }): string =>
  `IFC2X3 lets only one relation name a set, so the ${kind} sets named "${name}" changed places on ${idsEn}. All of them were written, but an edit by that name can now reach a different one.`;

const assignmentLost = ({ id, target, ids }: { id: number; target: number; ids: string }) => `Relationship #${id} (IFCRELDEFINESBYTYPE) lost its type assignment to #${target} for ${ids} after retyping.`;

export const LOSS_TEXT = {
  // Values that are not in the file as they were given
  propertyRounded: (at: SetValue & { written: string }) => `${propertyAt(at)} ${wholeOnly(at.written, 'property')}`,
  propertyNotWhole: (at: SetValue) => `${propertyAt(at)} ${notWhole('property')}`,
  propertyNotFinite: (at: SetValue) => `${propertyAt(at)} ${notFinite('property')}`,
  attributeRounded: (at: AttributeValue & { written: string }) => `${attributeAt(at)} ${wholeOnly(at.written, 'attribute')}`,
  attributeNotWhole: (at: AttributeValue) => `${attributeAt(at)} ${notWhole('attribute')}`,
  attributeNotFinite: (at: AttributeValue) => `${attributeAt(at)} ${notFinite('attribute')}`,
  quantityRounded: ({ name, set, element, value, written }: SetValue & { written: string }) => `Quantity '${name}' in '${set}' of ${element}: ${value} ${wholeOnly(written, 'quantity')}`,
  // IFC2X3 schedule and order records in IFC4 and later
  scheduleNotConverted: ({ count, type, lostEn }: ScheduleLoss) => `${count} ${type} record(s) were not converted: ${lostEn} missing from the exported file.`,
  scheduleAsTask: ({ count, type, lostEn }: ScheduleLoss) => `${count} ${type} record(s) were written as IfcTask: ${lostEn} missing from the exported file.`,
  // Edits a delta has no line for
  deltaAttributes: undelivered('attribute edits', OWN_LINE),
  deltaGeoreferencing: undelivered('georeferencing edits', "they are queued as attribute edits on the existing IfcProjectedCRS / IfcMapConversion, which a full export applies by rewriting that entity's own line"),
  deltaRetypes: undelivered('retypes', OWN_LINE),
  deltaPositional: undelivered('positional edits', OWN_LINE),
  deltaPropertySets: undelivered('property-set changes', REMOVAL),
  deltaQuantitySets: undelivered('quantity-set changes', REMOVAL),
  // Relations changed by a retype, or because a set may have only one in IFC2X3
  typeAssignmentLost: assignmentLost,
  typeAssignmentWithheld: (at: { id: number; target: number; ids: string }) => `${assignmentLost(at)} The empty relationship was withheld.`,
  propertySetsSwapped: setsSwapped('property'),
  quantitySetsSwapped: setsSwapped('quantity'),
  relationEditDropped: ({ id, editsEn }: { id: number; edits: string; editsEn: string }) => `IFC2X3 lets only one relation name a set, so #${id} was joined with another relation. Its edited ${editsEn} not written.`,
  // What an anonymized export left as it was
  anonymizePlacementKind: ({ id, type }: { id: number; type: string }) => `#${id} (${type}) is a root placement this export cannot zero — only IfcLocalPlacement roots are supported; left untouched, so its absolute position is still in the file.`,
  anonymizeSeveralRoots: ({ count }: { count: number }) => `${count} independent root placements were each zeroed to the origin; their original relative offset from one another is not preserved.`,
  anonymizePlacementCycle: ({ start, id }: { start: number; id: number }) => `Placement chain from #${start} revisits #${id} (PlacementRelTo cycle); left untouched.`,
  anonymizePlacementUnreadable: ({ start, id }: { start: number; id: number }) => `Placement #${id} in the chain from #${start} could not be read; left untouched.`,
  anonymizeSlotUnreadable: ({ id, attribute, target }: PlacementSlot) => `#${id} ${attribute} references #${target}, which could not be read; left untouched.`,
  anonymizeSlotKind: ({ id, attribute, target, type }: PlacementSlot & { type: string }) => `#${id} ${attribute} resolves to #${target} (${type}), not an IfcAxis2Placement2D/3D; left untouched.`,
  anonymizeSlotPoint: ({ id, attribute, target, point }: PlacementSlot & { point: number }) => `#${id} ${attribute} → #${target} → Location #${point} is not an IfcCartesianPoint; left untouched.`,
  anonymizeRecordUnreadable: ({ id, type }: { id: number; type: string }) => `Entity #${id} (${type}): its source record could not be read, so its name/GlobalId scrub was skipped and it is exported unmodified.`,
  anonymizeGlobalIdUnreadable: ({ id, type }: { id: number; type: string }) => `Entity #${id} (${type}): its GlobalId could not be read, so it was not regenerated.`,
  anonymizeReferenceUnreadable: ({ id }: { id: number }) => `IfcPropertyReferenceValue #${id}: its source record could not be read, so PropertyReference was not changed or reported as dropped.`,
  // Edits refused, unreadable records, list/quantity fallbacks, and planner refusals
  attributeEditRefused: ({ id, attribute, reason }: { id: number; attribute: string; reason: string }) => `entity #${id}: attribute ${attribute} not written - ${reason}`,
  recordEditsDropped: ({ id, type }: { id: number; type: string }) =>
    `Entity #${id} (${type}): its argument list could not be read as a list of attributes, so every edit queued for it (attribute, retype and positional alike) was dropped rather than applied to a slot that may not be the one meant. The usual cause is an apostrophe inside a string attribute that was not doubled.`,
  propertyListAsStrings: ({ property, schema }: { property: string; schema: string }) =>
    `Wrote ${property} as strings because the list has no single compatible member type or certain source unit in ${schema}.`,
  propertyListFallback: ({ id, set, name, reason, cause }: { id: number; set: string; name: string; reason: string; cause: string }) =>
    `Element #${id}, set '${set}': Property '${name}': ${reason}; wrote fallback output because ${cause}`,
  propertyListEditLeftOut: ({ id, set, name, reason }: { id: number; set: string; name: string; reason: string }) =>
    `Element #${id}, set '${set}': Property '${name}': ${reason}; edit left out`,
  quantityNegativeRefused: ({ id, set, name, value, kind }: { id: number; set: string; name: string; value: number; kind: string }) =>
    `Element #${id}, set '${set}': Quantity '${name}': ${value} is negative, and IfcQuantity${kind} must be at least 0`,
  materialReferentUnreadable: ({ id, reason }: { id: number; reason: string }) =>
    `${reason.startsWith(`#${id}:`) ? reason : `#${id}: ${reason}`}; it was read while resolving an IfcMaterialProperties Material (#10763).`,
  mapGeometryRefused: ({ reason }: { reason: string }) => reason,
  mergeRelationOverrideBlocked: ({ id, setId, count }: { id: number; setId: number; count: number }) =>
    `A later model's relationship (merged id #${id}) could not attach property set #${setId}: an earlier IfcRelOverridesProperties already owns it in IFC2X3, so ${count} object(s) lost that relationship.`,
};
