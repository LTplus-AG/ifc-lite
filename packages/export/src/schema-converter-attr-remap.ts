/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { withoutComments } from './step-comment-skip.js';
import { splitTopLevelStepArguments } from './step-argument-parser.js';

/**
 * Attribute-list reconciliation for a genuine cross-schema entity RENAME
 * whose lists fail `schema-converter.ts`'s strict-prefix test (neither list
 * is a positional prefix of the other). Split out to stay under
 * `schema-converter.ts`'s line budget (`scripts/module-size-allowlist.txt`).
 */

/**
 * Split a raw STEP attribute list into its top-level (comma-separated)
 * value strings, respecting nested parentheses and single-quoted strings.
 * Empty list → [].
 *
 * A thin wrapper over `step-argument-parser.ts`'s validated
 * `splitTopLevelStepArguments`. This module used to carry its own permissive
 * scan; keeping the wrapper gives remapping an explicit refusal boundary
 * without retaining a fourth parser (LTplus-AG/ifc-lite#4125/#4200).
 *
 * The validated splitter preserves an empty trailing slot so malformed
 * fixed-arity records cannot shift positional meaning. It does NOT trim
 * whitespace around a token, whatever this comment used to say: measured,
 * `splitTopLevelStepArguments("'a' ,  $  , #3 ")` returns
 * `["'a' ", "  $  ", " #3 "]`, and no test pinned the trimming half.
 */
export function splitTopLevelAttributes(attrsRaw: string, maxReferenceId?: number): string[] | null {
  return splitTopLevelStepArguments(attrsRaw, maxReferenceId);
}

/**
 * Renamed entity types whose attribute lists are safe to reconcile BY NAME
 * (`remapRenamedAttributesByName`) instead of leaving the line's attributes
 * untouched under the new type name.
 *
 * Facility (`IFCBUILDING`) and facility-part (`IFCBUILDINGSTOREY`) targets are
 * reconciled by name separately via {@link isFacilityTarget} (all share
 * `GlobalId` through `CompositionType`, write `$` for target-only elevation
 * and address slots, and report populated dropped `PredefinedType`/`UsageType`
 * attributes). This set remains a reviewed allowlist for other non-prefix
 * renames: unrelated renames outside both sets (e.g. `IFCCHIMNEY` →
 * `IFCBUILDINGELEMENTPROXY`) still pass through positionally for enum
 * reconciliation.
 *
 * `IFCDOORTYPE`/`IFCWINDOWTYPE` → `IFCDOORSTYLE`/`IFCWINDOWSTYLE` are verified
 * case by case (see `IFC4_TO_IFC2X3` in `schema-converter.ts`) to share a
 * genuine IfcTypeProduct-derived attribute vocabulary with their IFC2X3
 * target, where before this fix every door/window TYPE object fell through to
 * `resolveUnrepresentedEntity` and was replaced by an IFCPROXY with a
 * freshly minted GlobalId — losing the door/window's own identity, Name
 * and property-set associations even though IFC2X3 has a real (if
 * differently shaped) representation for it.
 *
 * `IFCSTRUCTURALCURVEACTION`/`IFCSTRUCTURALSURFACEACTION` are added for the
 * same reason (#4206): each shares `GlobalId` through `DestabilizingLoad`
 * with its IFC2X3 `IfcStructuralLinearAction`/`PlanarAction` target, but
 * IFC2X3 inserts an optional `CausedBy` before `ProjectedOrTrue` where IFC4
 * instead appends `PredefinedType`, so neither list is a positional prefix
 * of the other verified case by case (see the entries in `IFC4_TO_IFC2X3`
 * in `schema-converter.ts`).
 */
export const BY_NAME_ATTR_REMAP_TYPES = new Set([
  'IFCDOORTYPE',
  'IFCWINDOWTYPE',
  'IFCSTRUCTURALCURVEACTION',
  'IFCSTRUCTURALSURFACEACTION',
]);

/**
 * Spatial target types reconciled by name when an IFC4X3 facility or facility
 * part renames into them (`IFCBRIDGE`/`IFCROAD`/`IFCRAILWAY`/`IFCMARINEFACILITY`
 * → `IFCBUILDING`; `IFCFACILITYPART*`/`IFC*PART` → `IFCBUILDINGSTOREY`).
 * Twin of Rust `schema_plan::is_facility_target`.
 */
export function isFacilityTarget(entityType: string): boolean {
  return entityType === 'IFCBUILDING' || entityType === 'IFCBUILDINGSTOREY';
}

/**
 * True for an IfcGridPlacement record still in its source layout on a
 * conversion across IFC4X3 (#9026 item 14). The type keeps its name, but IFC4X3
 * puts the inherited `PlacementRelTo` first, so neither list is a positional
 * prefix of the other and an untouched record has its values in the wrong
 * slots. A record already at the target's arity was lifted by `GridFrames`.
 */
export function isGridPlacementInSourceLayout(entityType: string, argCount: number, targetCount: number): boolean {
  return entityType === 'IFCGRIDPLACEMENT' && argCount !== targetCount;
}

/**
 * Reconcile a renamed entity's attribute list by matching attribute NAMES
 * between the source and target schema tables, rather than by position.
 *
 * Only called for `BY_NAME_ATTR_REMAP_TYPES` members whose lists fail the
 * strict-prefix test in `schema-converter.ts` — e.g. IfcDoorType(IFC4) →
 * IfcDoorStyle(IFC2X3): both start with the same eight IfcTypeProduct
 * attributes, but IFC4 inserted `ElementType`/`PredefinedType` before its
 * own `OperationType`/`ParameterTakesPrecedence`, so neither list is a
 * prefix of the other.
 *
 * A target attribute with no same-named source attribute becomes `$`
 * (unknown) rather than a guess; a source attribute with no same-named target
 * slot is dropped. Both are honest data loss for attributes the target
 * schema's OWN shape does not carry under that name — never a misplaced value.
 *
 * That `$` is not the last word on a slot IFC2X3 requires a value in.
 * `IfcDoorStyle`/`IfcWindowStyle` declare `OperationType`, `ConstructionType`,
 * `ParameterTakesPrecedence` and `Sizeable` mandatory, and
 * `IfcDoorType`/`IfcWindowType` have no `ConstructionType` or `Sizeable` at
 * all; `Ifc2x3SlotFill` settles all four from the generated required-slot
 * table straight after this runs — on every conversion to IFC2X3, fill
 * argument or not — because this output carries exactly the target's
 * attribute count. Same policy and shape as the Rust `remap_attrs_by_name`.
 */
export function remapRenamedAttributesByName(
  attrsRaw: string,
  srcNames: readonly string[],
  tgtNames: readonly string[],
  maxReferenceId?: number,
): string | null {
  const values = splitTopLevelAttributes(attrsRaw, maxReferenceId);
  if (values === null) return null;
  const byName = new Map<string, string>();
  for (let i = 0; i < srcNames.length && i < values.length; i++) {
    byName.set(srcNames[i], values[i]);
  }
  return tgtNames.map((name) => {
    const value = byName.get(name) ?? '$';
    return withoutComments(value) === '$' ? '$' : value;
  }).join(',');
}
