/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which warning a line of `stats.warnings` is, as data (#14777). The lines are
 * English, for scripts and logs. An interface in another language needs to know
 * which warning it shows and the values in it, which cannot be read back from
 * the text: a unit or model name from the user can hold anything.
 */

const FACTORS_NOT_WRITTEN = 'The factors were not written.';

/** The English line of each warning, by its code. */
const TEXT = {
  // Georeferencing edits the export refused or wrote only in part
  georefNoContext: () => 'Cannot create IfcMapConversion: no IfcGeometricRepresentationContext is available to reference as SourceCRS. The IfcProjectedCRS is unaffected.',
  // Worded for a file without an IfcProjectedCRS; `georefNoContext` is for one that has it, but no context.
  georefNoCrs: () => 'Cannot create IfcMapConversion: no IfcProjectedCRS was requested and none exists in the file to reference as TargetCRS. Nothing was written.',
  georefPartialPosition: () => 'Cannot create IfcMapConversion from a partial edit: Eastings, Northings and OrthogonalHeight are all required.',
  georefDifferentTarget: () => "Cannot write the IfcProjectedCRS edit: the file's IfcMapConversion targets another coordinate reference system (such as an IfcGeographicCRS), which this export cannot edit or replace. Nothing was written.",
  georefAmbiguousTarget: () => "Cannot write the IfcProjectedCRS edit: the file's IfcMapConversion references no coordinate reference system that exists, and the file has several IfcProjectedCRS, so it is not known which one is meant. Nothing was written.",
  georefPositionalTarget: () => "Cannot write the IfcProjectedCRS edit: an edit by position in this session leaves the TargetCRS of the file's IfcMapConversion without a coordinate reference system that exists, and would win over the link this export writes. Undo that edit, or point TargetCRS at an IfcProjectedCRS. Nothing was written.",
  georefNoPosition: () => 'no position was given for the new IfcProjectedCRS.',
  georefIfc2x3: () => 'Georeferencing creation and editing requires IFC4 or newer. IFC2X3 does not support IfcProjectedCRS or IfcMapConversion.',
  // IfcMapConversionScaled declares all three factors as mandatory.
  georefPartialFactors: () => `Cannot write IfcMapConversionScaled: FactorX, FactorY and FactorZ are all mandatory and must be finite numbers, and the triple given was not. ${FACTORS_NOT_WRITTEN}`,
  georefFactorsOnUnscaled: () => `Cannot write FactorX/FactorY/FactorZ onto an existing IfcMapConversion: they exist only on IfcMapConversionScaled, and this edit does not change the class. ${FACTORS_NOT_WRITTEN}`,
  georefScaledUndeclared: ({ schema }: { schema: string }) => `Cannot write IfcMapConversionScaled into a file declaring FILE_SCHEMA ${schema}: that schema does not declare it (only IFC4X3 / IFC4X3_ADD2 do). FactorX/FactorY/FactorZ were not written, and the IfcMapConversion was written without them.`,
  georefMapUnit: ({ unit }: { unit: string }) => `Cannot express map unit ${JSON.stringify(unit)} as an IfcNamedUnit: only metres (with any SI prefix), FOOT and US SURVEY FOOT are supported. IfcProjectedCRS.MapUnit was left unset rather than declared as metres.`,
  // Map units that `normalizeMapUnitsToMetres` left as they are
  mapUnitsTargetNotCrs: ({ id }: { id: number }) => mapUnitsKept(id, 'the target is not a retained IfcProjectedCRS'),
  mapUnitsUnreadableOperation: ({ id }: { id: number }) => mapUnitsKept(id, 'a retained coordinate operation cannot be parsed safely'),
  mapUnitsWkt: ({ id }: { id: number }) => mapUnitsKept(id, 'a retained WKT definition may declare its own coordinate units'),
  mapUnitsUnknownUnit: ({ id }: { id: number }) => mapUnitsKept(id, 'the applicable length unit is missing, ambiguous, or unsupported'),
  mapUnitsOtherOperation: ({ id }: { id: number }) => mapUnitsKept(id, 'a retained coordinate operation is not an IfcMapConversion'),
  mapUnitsInvalidOperation: ({ id }: { id: number }) => mapUnitsKept(id, 'a coordinate operation has invalid offsets or scale'),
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

interface UnitsOfModels { count: number; units: string }

/** Records of one model of a merge: `ids` as `#1, #2`, which are ids in that model and not in the merged file. */
interface IdsInModel { ids: string; model: string }

function idsInModel({ ids, model }: IdsInModel): string {
  return `${ids} (${ids.includes(',') ? 'ids' : 'an id'} in "${model}")`;
}

function mapUnitsKept(id: number, reason: string): string {
  return `Cannot normalize IfcProjectedCRS #${id} map units to metres: ${reason}. Its map units and coordinate operations were preserved.`;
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

/** One line of several sentences: `first`, then `also`. */
export function withMoreSentences(first: ExportWarningDetail, also: readonly ExportWarningDetail[]): ExportWarningDetail {
  return also.length === 0 ? first : { ...first, message: [first, ...also].map(({ message }) => message).join(' '), also };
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
