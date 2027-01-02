/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which warning a line of `stats.warnings` is, as data (#14777). The lines are
 * English, for scripts and logs. An interface in another language needs to know
 * which warning it shows and the values in it, which cannot be read back from
 * the text: a unit or model name from the user can hold anything.
 */

import { LOSS_TEXT } from './export-loss-texts.js';

const FACTORS_NOT_WRITTEN = 'The factors were not written.';
const WITHHELD = 'was withheld from the export: it names at least one entity that has no line in this export, in a slot with no spelling for an omitted reference (a single-valued attribute, or a set whose every member is omitted).';

type QuantityLoss = { name: string; value: string; schema: string };
type HeldQuantity = QuantityLoss & { holder: string };
type OwnedQuantity = HeldQuantity & { owner: string };

const structuralLine = ({ lineEn }: { lineEn: string; total: number }) => lineEn;
type ScheduleLine = { type: string; lineEn: string; total: number; attributes: string };
type LostUnit = { total: number; examples: string; namedEn: string; remaining: number };

function unitLoss(what: string, { total, namedEn, remaining }: LostUnit): string {
  const more = remaining ? ` and ${remaining} more` : '';
  return `${what} could not be written for `
    + `${total === 1 ? namedEn : `${total} values: ${namedEn}${more}`}. `
    + `${total === 1 ? 'The value was' : 'The values were'} saved without a unit and will be read in the project's unit.`;
}

function quantityLoss({ name, value, schema }: QuantityLoss, place: string): string {
  return `Quantity '${name}' ${place}: ${value} was left out, because ${schema} has no IfcQuantityNumber.`;
}

/** The English line of each warning, by its code. */
const TEXT = {
  structLink: structuralLine,
  structAssign: structuralLine,
  structSlot: structuralLine,
  structDirections: structuralLine,
  structMissing: structuralLine,
  structInvalid: structuralLine,
  structAxis: structuralLine,
  structDestabilizing: structuralLine,
  structAxisSaved: structuralLine,
  structCauseMany: structuralLine,
  structCauseUp: structuralLine,
  structCauseDown: structuralLine,
  structCauseKept: structuralLine,
  structLoadGroup: structuralLine,
  structLoadCase: structuralLine,
  structPlacement: structuralLine,
  structThicknessLost: structuralLine,
  structThicknessUp: structuralLine,
  structThicknessDown: structuralLine,
  structPortLost: structuralLine,
  structPorts: structuralLine,
  structVaryUp: structuralLine,
  structVaryDown: structuralLine,
  structConfig: structuralLine,
  mergeTaskFields: ({ lineEn }: ScheduleLine) => lineEn,
  mergeScheduleFields: ({ lineEn }: ScheduleLine) => lineEn,
  unwrittenUnit: (u: LostUnit & { unit: string }) => unitLoss(`The unit ${u.unit}`, u),
  unreadableUnit: (u: LostUnit) => unitLoss('A unit without a readable name', u),
  typeSetNoSource: ({ id }: { id: number }) =>
    `Type object #${id}: no source bytes were available to rewrite, so its `
    + 'property-set change was not applied and no line was written for it.',
  typeSetNoSlot: ({ id, slot }: { id: number; slot: number }) =>
    `Type object #${id}: its source line does not parse as a STEP record with a `
    + `HasPropertySets slot (slot ${slot}), so its property-set change was `
    + 'not applied. The line was kept as it stands, carrying the session\'s other edits, rather '
    + 'than dropped — but any replacement property set this export generated for it is '
    + 'unreferenced. Repair the record in the source file and export again.',
  quantityAlone: (q: QuantityLoss & { id: number }) => quantityLoss(q, `(#${q.id})`),
  quantityHeld: (q: HeldQuantity) => quantityLoss(q, `in ${q.holder}`),
  quantityOwned: (q: OwnedQuantity) => quantityLoss(q, `in ${q.holder} of ${q.owner}`),
  quantityShared: (q: OwnedQuantity & { others: number }) => quantityLoss(q, `in ${q.holder} of ${q.owner} and ${q.others} more`),
  // Georeferencing edits the export refused or wrote only in part
  georefNoContext: () => 'Cannot create IfcMapConversion: no IfcGeometricRepresentationContext is available to reference as SourceCRS. The IfcProjectedCRS is unaffected.',
  georefDeletedProject: () => 'Cannot create IfcMapConversion: the values are in the length unit of an IfcProject this session deleted, and no IfcGeometricRepresentationContext that is left is known to be in that unit. Save the model, open the saved file and set the georeference there. The IfcProjectedCRS is unaffected.',
  // Elements and map conversions a deleted IfcProject leaves in another length unit (#16082)
  deletedProjectElements: ({ project, total, unit, readIn, factor }: LeftBehind & { total: number }) => `IfcProject ${project} was deleted, but its elements stay in the file. Their numbers are in ${unit} and are now read in ${readIn}, so they have ${factor} times their real size (elements affected: ${total}).`,
  deletedProjectMap: ({ project, unit, readIn, factor }: LeftBehind) => `IfcProject ${project} was deleted, but its map conversion stays in the file. It is meant for lengths in ${unit} and is now used for lengths in ${readIn}, so place and size on the map are wrong (factor ${factor}).`,
  deletedProjectUnknownUnit: ({ project, total }: { project: string; total: number }) => `IfcProject ${project} was deleted, but its elements stay in the file. The length unit of their numbers or the one they are now read in cannot be read, so sizes may be wrong (elements affected: ${total}).`,
  deletedProjectMapUnknownUnit: ({ project }: { project: string }) => `IfcProject ${project} was deleted, but its map conversion stays in the file. The length unit it is meant for or the one it is now used for cannot be read, so place and size on the map may be wrong.`,
  georefOtherUnitContext: () => 'Cannot create IfcMapConversion: every IfcGeometricRepresentationContext belongs to an IfcProject whose length unit cannot be read or differs from that of the georeference. Give the IfcProject of the georeference a context of its own. The IfcProjectedCRS is unaffected.',
  // Worded for a file without an IfcProjectedCRS; `georefNoContext` is for one that has it, but no context.
  georefNoCrs: () => 'Cannot create IfcMapConversion: no IfcProjectedCRS was requested and none exists in the file to reference as TargetCRS. Nothing was written.',
  georefPartialPosition: () => 'Cannot create IfcMapConversion from a partial edit: Eastings, Northings and OrthogonalHeight are all required.',
  georefDifferentTarget: () => "Cannot write the IfcProjectedCRS edit: the file's IfcMapConversion targets another coordinate reference system (such as an IfcGeographicCRS), which this export cannot edit or replace. Nothing was written.",
  georefAmbiguousTarget: () => "Cannot write the IfcProjectedCRS edit: the file's IfcMapConversion references no coordinate reference system that exists, and the file has several IfcProjectedCRS, so it is not known which one is meant. Nothing was written.",
  georefPositionalTarget: () => "Cannot write the IfcProjectedCRS edit: an edit by position in this session leaves the TargetCRS of the file's IfcMapConversion without a coordinate reference system that exists, and would win over the link this export writes. Undo that edit, or point TargetCRS at an IfcProjectedCRS. Nothing was written.",
  georefUnreadableUnit: () => "Cannot edit the file's georeference: it belongs to an IfcProject whose length unit cannot be read, so the edit would be in an unknown unit. Correct the IfcUnitAssignment of that project, or replace the georeference. Nothing was written.",
  georefNoPosition: () => 'no position was given for the new IfcProjectedCRS.',
  georefIfc2x3: () => 'Georeferencing creation and editing requires IFC4 or newer. IFC2X3 does not support IfcProjectedCRS or IfcMapConversion.',
  // IfcMapConversionScaled declares all three factors as mandatory.
  georefPartialFactors: () => `Cannot write IfcMapConversionScaled: FactorX, FactorY and FactorZ are all mandatory and must be finite numbers, and the triple given was not. ${FACTORS_NOT_WRITTEN}`,
  georefFactorsOnUnscaled: () => `Cannot write FactorX/FactorY/FactorZ onto an existing IfcMapConversion: they exist only on IfcMapConversionScaled, and this edit does not change the class. ${FACTORS_NOT_WRITTEN}`,
  georefScaledUndeclared: ({ schema }: { schema: string }) => `Cannot write IfcMapConversionScaled into a file declaring FILE_SCHEMA ${schema}: that schema does not declare it (only IFC4X3 / IFC4X3_ADD2 do). FactorX/FactorY/FactorZ were not written, and the IfcMapConversion was written without them.`,
  georefMapUnit: ({ unit }: { unit: string }) => `Cannot express map unit ${JSON.stringify(unit)} as an IfcNamedUnit: only metres (with any SI prefix), INCH, FOOT, YARD, MILE, US SURVEY FOOT and the survey units EPSG names (such as CLARKE'S LINK) are supported. IfcProjectedCRS.MapUnit was left unset rather than declared as metres.`,
  // Existing ePSet_MapConversion / ePSet_ProjectedCRS sets that could not follow written records
  georefSetsSessionEdited: ({ sets }: { sets: string }) => setsNotUpdated(sets, 'they were edited in this session and are written as edited.'),
  georefSetsDifferentKind: ({ sets }: { sets: string }) => setsNotUpdated(sets, 'they describe a rigid operation or a geographic coordinate reference system, which cannot hold a map conversion.'),
  georefSetsNoUnit: ({ sets }: { sets: string }) => setsNotUpdated(sets, 'the length unit of the map coordinates cannot be named or read.'),
  georefSetsNotRewritable: ({ sets }: { sets: string }) => setsNotUpdated(sets, 'one of their properties cannot be read, or states its value as something other than an IfcPropertySingleValue.'),
  georefSetsOtherCopies: ({ sets }: { sets: string }) => setsNotUpdated(sets, 'another set of the same name states another georeference.'),
  georefSetsExplicitUnit: ({ sets }: { sets: string }) => setsNotUpdated(sets, 'one of their georeferencing properties carries its own Unit.'),
  georefSetsDeltaOnly: ({ sets }: { sets: string }) => setsNotUpdated(sets, 'a delta export writes only new records and does not rewrite existing property sets.'),
  ...LOSS_TEXT,
  // Map units that `normalizeMapUnitsToMetres` left as they are
  mapUnitsTargetNotCrs: ({ id }: { id: number }) => mapUnitsKept(id, 'the target is not a retained IfcProjectedCRS'),
  mapUnitsUnreadableOperation: ({ id }: { id: number }) => mapUnitsKept(id, 'a retained coordinate operation cannot be parsed safely'),
  mapUnitsWkt: ({ id }: { id: number }) => mapUnitsKept(id, 'a retained WKT definition may declare its own coordinate units'),
  mapUnitsUnknownUnit: ({ id }: { id: number }) => mapUnitsKept(id, 'the applicable length unit is missing, ambiguous, or unsupported'),
  mapUnitsOtherOperation: ({ id }: { id: number }) => mapUnitsKept(id, 'a retained coordinate operation is not an IfcMapConversion'),
  mapUnitsInvalidOperation: ({ id }: { id: number }) => mapUnitsKept(id, 'a coordinate operation has invalid offsets or scale'),
  // Conversion to another schema: values and records it left out or wrote as something else
  requiredIfc2x3: ({ count }: Counted) => `${count} slot(s) keep $ where IFC2X3 requires a value and the schema offers no default that claims nothing (measures, labels, references, and enums with no NOTDEFINED member); the file is not valid IFC2X3 (#4714).`,
  requiredOwnerHistory: ({ count }: Counted) => `${count} record(s) keep $ in OwnerHistory, which IFC2X3 requires, because the export writes no IfcOwnerHistory to point them at; the file is not valid IFC2X3 (#4686).`,
  requiredUnfilled: ({ count, schema }: Counted & { schema: string }) => `${count} slot(s) keep $ where ${schema} requires a value and the source offers none (the converter does not invent measures, labels, identifiers, references, flags or enums); the file is not valid ${schema} (${schema === 'IFC4' ? '#5202' : '#11135'}).`,
  faceSetsConverted: ({ count, brep, surface }: Counted & { brep: number; surface: number }) => `${count} tessellated face set(s) were written without IfcTriangulatedFaceSet or IfcPolygonalFaceSet, which IFC2X3 lacks: ${brep} as IfcFacetedBrep, ${surface} as IfcFaceBasedSurfaceModel (#12565).`,
  faceSetsClosedUnset: ({ count }: Counted) => `${count} face set(s) leave Closed unset and were written as IfcFaceBasedSurfaceModel, not as a solid (#12565).`,
  faceSetsOpened: ({ count }: Counted) => `${count} closed face set(s) lost a face or hole that may have had area, or kept faces that do not meet every edge once each way, and were written as IfcFaceBasedSurfaceModel, not as a solid (#12565).`,
  faceSetsSplit: ({ count }: Counted) => `${count} closed face set(s) hold faces that share no point and were written as IfcFaceBasedSurfaceModel, one IfcConnectedFaceSet per body, not as a solid: an IfcClosedShell is one connected shell (#12565).`,
  faceSetExtras: ({ listEn }: Listed & { extras: string }) => `${listEn} dropped: IFC2X3 has no equivalent for a tessellated face set's normals, point labels, colours or textures (#12565).`,
  faceSetFaces: ({ count }: Counted) => `${count} face(s) whose loop has fewer than three distinct points, or repeats one, were left out of their face set: IfcPolyLoop needs three, each once (#12565).`,
  faceSetHoles: ({ count }: Counted) => `${count} inner loop(s) with fewer than three distinct points, or repeating one, were left out of their faces, which are written without that hole: IfcPolyLoop needs three, each once (#12565).`,
  enumLabelOccupied: (at: Sites) => enumValues(at, 'written as .USERDEFINED. but the label slot already held a value, so the member name was not kept'),
  enumNotDefined: (at: Sites) => enumValues(at, 'written as .NOTDEFINED.'),
  enumOmitted: (at: Sites) => enumValues(at, 'written as $ (the attribute is optional in the target)'),
  enumKept: (at: Sites) => enumValues(at, 'KEPT as written, so the file is not valid against its header; the target schema offers no value for it'),
  userDefinedNoLabel: ({ count, types }: Counted & { types: string }) => `${count} record(s) say .USERDEFINED. without the label their rule needs; none is invented: ${types} (#10780).`,
  documentListings: ({ count }: Counted) => `${count} IfcDocumentReference listing(s) past a reference's first IfcDocumentInformation were dropped: IFC4 ReferencedDocument names one document (#10846).`,
  documentNames: ({ count }: Counted) => `${count} IfcDocumentReference Name(s) were dropped (the source breaks IFC2X3 WR1 too): IFC4 WR1 gives a reference a Name only when it has no ReferencedDocument, whose Name stands (#10846).`,
  documentLinks: ({ count }: Counted) => `${count} IfcDocumentReference(s) identified only by Name keep it and lose their IfcDocumentInformation link (the source breaks IFC2X3 WR1): IFC4 WR1 forbids Name beside ReferencedDocument, and IfcExternalReference.WR1 needs Location, Identification or Name (#10846).`,
  crsAsPropertySets: ({ count, sets, project }: Counted & { sets: string; project: number }) => `${count} IfcProjectedCRS/IfcMapConversion record(s) are written as the ${sets.replace(', ', ' and ')} propert${sets.includes(', ') ? 'y sets' : 'y set'} of IfcProject #${project}: IFC2X3 has neither entity (#12564).`,
  valuesDropped: (at: Sites) => valuesNotAccepted(at, 'were dropped'),
  valuesRequired: (at: Sites) => valuesNotAccepted(at, 'left a slot the target requires as $, so the file is not valid against its header'),
  datesWithoutTime: ({ count, sites }: Sites) => `${count} date value(s) kept the calendar date and dropped the time and any timezone: ${sites} (#10879).`,
  timesFilled: ({ count, sites }: Sites) => `${count} time value(s) wrote an unset minute or second as 00, a precision the IFC2X3 source does not state: ${sites} (#11199).`,
  legacyDatesKept: ({ count }: Counted) => `${count} legacy IFC2X3 date record(s) are still referenced by unconverted slots, so the file is not valid against its header (#10879).`,
  legacyDatesOmitted: ({ count, records }: Counted & { records: string }) => `${count} legacy IFC2X3 date record(s) were omitted because no written record references them and the target schema does not declare their type: ${records} (#11199).`,
  workDurationSeconds: () => 'Work-control duration conversion assumed seconds because the applicable project TIMEUNIT was unresolved or conflicting (#11192).',
  workDurationOverflow: () => 'A work-control duration or total float overflowed during project TIMEUNIT conversion and was omitted (#11192).',
  materialProperties: ({ count, listEn }: Listed & { ids: string }) => `${count} IfcMaterialProperties record(s) were not written: IFC2X3 IfcExtendedMaterialProperties.Material must name one IfcMaterial, and theirs does not: ${listEn} (#10763).`,
  materialPropertiesIfc5: ({ count, ids }: Counted & { ids: string }) => `${count} IfcMaterialProperties record(s) were not written because IFC5 has no EXPRESS attribute registry: ${ids} (#11132).`,
  spaceBoundaries: ({ count, ids }: Counted & { ids: string }) => `${count} IfcRelSpaceBoundary record(s) were not written: IFC4 and IFC4X3 require RelatedBuildingElement and the source names none: ${ids}.`,
  curvesAsPolylines: ({ count }: Counted) => `${count} IfcIndexedPolyCurve(s) were written as IfcPolyline through the same points, which IFC2X3 lacks the indexed form of (#12611).`,
  curveExtras: ({ flags, tags }: { flags: number; tags: number }) => `${flags} SelfIntersect flag(s) and ${tags} point-list TagList(s) were dropped: IfcPolyline and IfcCartesianPoint have no slot for them (#12611).`,
  typedProperties: ({ count }: Counted) => `${count} typed property record(s) could not be preserved because the target reference is missing or the export has run out of STEP ids (#10797).`,
  recordUndeclared: (at: OmittedRecord) => recordOmitted(at, `the ${at.schema} schema does not declare its type`),
  recordLostReference: (at: OmittedRecord) => recordOmitted(at, `a required ${at.schema} attribute lost a reference`),
  // Records the export leaves out or repeats, in any schema
  repeatedId: ({ id }: { id: number }) => `Entity #${id} appears more than once in the source; only its last record was written, and every earlier record with that id was dropped.`,
  featureWithoutHost: ({ feature }: { feature: string }) => `${feature} was left out of the export because its host element is not in the export.`,
  relationshipWithheld: ({ id, type }: { id: number; type: string }) => `Relationship #${id} (${type}) ${WITHHELD} Anything else that relationship associated is no longer associated in the output.`,
  styleWithheld: ({ id, type }: { id: number; type: string }) => `Entity #${id} (${type}) ${WITHHELD}`,
  // What a merge of models did with records that several of them have
  mergeStoreysMoved: ({ count, listEn }: Listed & { storeys: string }) => `${count} storey(s) were merged into a storey of the first model at another height, and their elements are now listed there: ${listEn}.`,
  mergeShapesDiffer: ({ count, listEn }: Listed & { guids: string }) => `${count} ${count === 1 ? 'product' : 'products'} shared by GlobalId differ in shape or placement between models; the first model's was kept and the other is not used (GlobalIds: ${listEn}).`,
  mergeKeptApart: ({ count, guids }: Counted & { guids: string }) => `${count} record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${guids}`,
  mergeContainersDiffer: ({ count, listEn }: Listed & { containers: string }) => `${count} spatial container(s) unified by GlobalId with differing attributes; the earlier model's attributes were kept (#12661): ${listEn}`,
  mergeRelationLeftOut: ({ id, count }: Counted & { id: number }) => `A later model's relationship (merged id #${id}) was not written: an earlier model already wrote one for the same merged entity, and it could not take the ${count} other object(s) the later one named, so those objects lost that relationship.`,
  mergeRelationNotExtended: ({ id, count }: Counted & { id: number }) => `Could not add ${count} object(s) to relationship #${id}, which a later model's duplicate relationship was merged into; those objects lost that relationship.`,
  // A merged model that was converted to the length unit of the first one
  mergeUncoveredSchema: ({ model, schema }: { model: string; schema: string }) => `Model "${model}" (${schema}) was normalized using the IFC4 length-attribute schema; length values on ${schema}-specific entities (e.g. alignment / linear-referencing segment lengths and radii) may not have been rescaled. Verify infrastructure geometry.`,
  mergeGeorefKept: ({ model }: { model: string }) => `Model "${model}" carries georeferencing, whose offsets normalize leaves in the CRS unit (a CRS without one is written in metres). If the model was georeferenced in its own unit, review the merged georeference.`,
  // Sentences that can follow `mergeGeorefKept`, see `also`
  mergeConversionScale: (at: IdsInModel) => at.ids.includes(',')
    ? `The viewer cannot show its map conversions ${idsInModel(at)} at their own scale in the merged unit, so their Scale is written as the IFC specification reads it.`
    : `The viewer cannot show its map conversion ${idsInModel(at)} at its own scale in the merged unit, so its Scale is written as the IFC specification reads it.`,
  mergeImplicitMapUnit: (at: IdsInModel) => `The map unit of ePSet_MapConversion ${idsInModel(at)} stays implicit, with no ePSet_ProjectedCRS or no MapUnit normalize could write; the viewer reads it as metres.`,
  mergeScaleLeft: (at: IdsInModel) => `Normalize could not rewrite the Scale property of ePSet_MapConversion ${idsInModel(at)}, so the viewer shows it at another scale in the merged unit.`,
  // Merged models whose units differ, see `merged-unit-verdict.ts`. `units` is a list such as `length, plane angle`.
  mergeFederated: ({ count, units }: UnitsOfModels) => `${count} model(s) had ${units} units differing from the first model and were federated as separate IfcProject roots, each with its own units.`,
  // Sentences that follow `mergeFederated`: this one, then one of the two ways out
  mergeSeveralProjects: ({ projects }: { projects: number }) => `The output therefore contains ${projects} IfcProject instances, which intentionally relaxes the IfcSingleProjectInstance rule (SIZEOF(IfcProject) <= 1). Some viewers only show the first project, or read every project in its units.`,
  mergeFederatedNormalize: () => "Pass unitReconciliation:'normalize' to rescale them into one single-unit project when dimensional unit scales can be resolved, or 'assume-shared' when units are already normalised.",
  mergeFederatedAngle: () => "unitReconciliation:'normalize' does not convert angles, so it keeps a model with another plane angle unit apart too. Export that model again in the first model's angle unit to merge it into one project.",
  // Here `units` are IFC unit types such as `MASSUNIT`.
  mergeUnitsNotConverted: ({ count, units }: UnitsOfModels) => `${count} model(s) were merged into the first model's project although these units differ: ${units}. The merge does not convert them, so the values are now read in the first model's units.`,
};

/** `project` as `#1 "Name"`, the two units as symbols, and what the sizes are multiplied by. */
interface LeftBehind { project: string; unit: string; readIn: string; factor: string }

interface UnitsOfModels { count: number; units: string }

/** Records of one model of a merge: `ids` as `#1, #2`, which are ids in that model and not in the merged file. */
interface IdsInModel { ids: string; model: string }

function idsInModel({ ids, model }: IdsInModel): string {
  return `${ids} (${ids.includes(',') ? 'ids' : 'an id'} in "${model}")`;
}

function mapUnitsKept(id: number, reason: string): string {
  return `Cannot normalize IfcProjectedCRS #${id} map units to metres: ${reason}. Its map units and coordinate operations were preserved.`;
}

function setsNotUpdated(sets: string, reason: string): string {
  return `The georeferencing property sets of this file (${sets}) were not updated and still state their earlier values beside the written IfcMapConversion: ${reason}`;
}

interface Counted { count: number }
/** `listEn` is the list of the English line. Another value holds the same list without English words, for other languages. */
interface Listed extends Counted { listEn: string }
/** Attributes such as `IFCWALL.PredefinedType`. An arrow stands before the attribute of the source it comes from. */
interface Sites extends Counted { sites: string }
interface OmittedRecord { id: number; type: string; schema: string; issue: number }

function enumValues({ count, sites }: Sites, outcome: string): string {
  return `${count} enum value(s) the target schema does not define were ${outcome}: ${sites.replaceAll('(← ', '(source ')} (#5365).`;
}

function valuesNotAccepted({ count, sites }: Sites, outcome: string): string {
  return `${count} value(s) of a type the target slot does not accept ${outcome}: ${sites} (#10847).`;
}

function recordOmitted({ id, type, issue }: OmittedRecord, reason: string): string {
  return `#${id} (${type}) was omitted because ${reason} (#${issue}).`;
}

/** The first entries of a list and how many more there are, without words: `a, b, … (+3)`. */
export function shortList(named: readonly string[], more: number, separator = ', '): string {
  return [...named, ...(more > 0 ? [`… (+${more})`] : [])].join(separator);
}

export type ExportWarningCode = keyof typeof TEXT;
type ParamsOf<C extends ExportWarningCode> = Parameters<(typeof TEXT)[C]>;

export interface ExportWarningDetail {
  /** The line exactly as in `stats.warnings`. */
  message: string;
  code: ExportWarningCode;
  /** The values in the line, such as `schema`, `unit` or the record `id`. */
  params?: Readonly<Record<string, string | number>>;
  /** The line says that the georeferencing edits were not written, and then this reason. */
  editsLeftOut?: true;
  /** In a merge: the name the line gives the model it is about. */
  model?: string;
  /** Further sentences of the same line, in their order. `code` and `params` are those of the first. */
  also?: readonly ExportWarningDetail[];
  /**
   * Present and `true` only when the warning is proven harmless clean-up
   * (nothing the user would miss, such as withholding a relationship or
   * presentation layer whose member list became empty because every member was
   * omitted on purpose). Absent on every real loss or unclear case; does not
   * change the exported file.
   */
  routine?: true;
}

/** The two lists of a pass such a warning goes to. */
export interface WarningDetailSink {
  readonly warnings: string[];
  readonly warningDetails: ExportWarningDetail[];
}

export function warningDetail<C extends ExportWarningCode>(code: C, ...args: ParamsOf<C>): ExportWarningDetail {
  const params = (args as readonly unknown[])[0] as ExportWarningDetail['params'];
  const text = TEXT[code] as (values: ExportWarningDetail['params']) => string;
  return { message: text(params), code, ...(params && { params }) };
}

/** The line of a warning, for a list of lines; which warning it is goes to `details`. */
export function codedLine<C extends ExportWarningCode>(details: ExportWarningDetail[], code: C, ...args: ParamsOf<C>): string {
  const detail = warningDetail(code, ...args);
  details.push(detail);
  return detail.message;
}

/** One line of several sentences: `first`, then `also`. */
export function withMoreSentences(first: ExportWarningDetail, also: readonly ExportWarningDetail[]): ExportWarningDetail {
  return also.length === 0 ? first : { ...first, message: [first, ...also].map(({ message }) => message).join(' '), also };
}

/** Adds the warning to both lists. */
export function addWarning<C extends ExportWarningCode>(sink: WarningDetailSink, code: C, ...args: ParamsOf<C>): void {
  const detail = warningDetail(code, ...args);
  sink.warnings.push(detail.message);
  sink.warningDetails.push(detail);
}

/** Adds the warning to the pass and to the console. */
export function reportWarning<C extends ExportWarningCode>(sink: WarningDetailSink, code: C, ...args: ParamsOf<C>): void {
  const detail = warningDetail(code, ...args);
  sink.warnings.push(detail.message);
  sink.warningDetails.push(detail);
  console.warn(`[StepExporter] ${detail.message}`);
}

/** Which refusal an error of {@link georefRefusal} is. Kept beside the error: callers get a plain `Error`, as before #14777. */
const refusalDetails = new WeakMap<Error, ExportWarningDetail>();

/** A refusal of all georeferencing edits, for the reason `code`. `message` starts with "Georeferencing ", see `isGeorefRefusal`. */
export function georefRefusal(code: ExportWarningCode & `georef${string}`): Error {
  const detail = warningDetail(code as 'georefNoCrs');
  const error = new Error(code === 'georefIfc2x3' ? detail.message : `Georeferencing was not exported: ${detail.message}`);
  refusalDetails.set(error, detail);
  return error;
}

/** The line for georeferencing edits left out because of `error`, which {@link georefRefusal} made; `line` ends with its message. */
export function leftOutDetail(line: string, error: unknown): ExportWarningDetail[] {
  const detail = error instanceof Error ? refusalDetails.get(error) : undefined;
  return detail ? [{ ...detail, message: line, editsLeftOut: true }] : [];
}

/** `details` for the lines of one model of a merge, each written as `<label>: <line>`. */
export function modelWarningDetails(label: string, details: readonly ExportWarningDetail[] = []): ExportWarningDetail[] {
  return details.map((detail) => ({ ...detail, message: `${label}: ${detail.message}`, model: label }));
}

/** Carry the original writer text through both individual and counted conversion losses. */
export function structuralLoss(
  code: Extract<ExportWarningCode, `struct${string}`>, message: string, values: Record<string, string> = {},
): ExportWarningDetail {
  return warningDetail(code, { ...values, lineEn: message, total: 1 });
}
