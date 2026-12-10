/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * IFC Schema Version Converter
 *
 * Handles entity type renaming and attribute rewriting when converting
 * between IFC schema versions (IFC2X3, IFC4, IFC4X3, IFC5).
 *
 * Rewrites entity type names and slot layouts in STEP text.
 */

import { withoutComments } from './step-comment-skip.js';
import { needsUpgradeSlotMap, remapUpgradeSlots, upgradeNamedType } from './schema-converter-ifc4x3-upgrade.js';
import { structuralAttributes } from './schema-converter-structural.js';
import { generateIfcGuid, type RandomSource } from '@ifc-lite/encoding';
import { deterministicGlobalId, getSchemaRegistryForVersion } from '@ifc-lite/parser';
import { missingTypeRoute, resolveUnrepresentedEntity } from './schema-untranslatable.js';
import { BY_NAME_ATTR_REMAP_TYPES, isGridPlacementInSourceLayout, remapRenamedAttributesByName } from './schema-converter-attr-remap.js';
import { splitTopLevelStepArguments } from './step-argument-parser.js';
import { frameArgs, stepRecordFrame } from './step-record-frame.js';
import { skipStepTrivia } from './step-slot-grammar.js';
import { Ifc2x3SlotFill } from './schema-converter-ifc2x3-slots.js';
import type { Ifc4SlotCheck } from './schema-converter-ifc4-slots.js';
import type { EnumReconciliation } from './schema-converter-enums.js';
import { MaterialReferents } from './schema-converter-material-referent.js';
import { SpaceBoundaryElements } from './schema-converter-space-boundary.js';
import { referencesAnyExpressId } from './step-ref-scan.js';
import { productProxy } from './schema-converter-product-proxy.js';
import { MEP_IFC2X3_TYPES } from './schema-converter-mep.js';
import { isStrictAttrPrefix, replacedSlot } from './schema-converter-renames.js';
import { paddedSlots } from './schema-converter-padded-enums.js';
import { carryUserDefinedLabel } from './schema-converter-userdefined-label.js';
import { indexedCurveRecord } from './schema-converter-indexed-curves.js';
import { attrMapFor, DELETED_SUBTYPES, remapByAttrMap, upgradeCountsSlots, upgradeRename } from './schema-converter-attr-maps.js';
import { retypeInPlace } from './schema-converter-retyped.js';
export { computeWithheldRefIds } from './schema-untranslatable.js';
export type IfcSchemaVersion = 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5';
// ─── IFC2X3 → IFC4 type renames ────────────────────────────────────────────
const IFC2X3_TO_IFC4: Map<string, string> = new Map([
  ['IFCELECTRICDISTRIBUTIONPOINT', 'IFCELECTRICDISTRIBUTIONBOARD'],
  ['IFCGASTERMINALTYPE', 'IFCBURNERTYPE'],
  ['IFCEQUIPMENTELEMENT', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCRELCONNECTSSTRUCTURALELEMENT', 'IFCRELASSIGNSTOPRODUCT'],
]);
const IFC2X3_UP = new Map([...IFC2X3_TO_IFC4, ...DELETED_SUBTYPES]); // + the subtypes IFC4 deleted, not for IFC5 (#10902)
// ─── IFC4 → IFC2X3 type renames (reverse) ──────────────────────────────────
const IFC4_TO_IFC2X3: Map<string, string> = new Map([
  ['IFCBURNERTYPE', 'IFCGASTERMINALTYPE'],
  // Types added in IFC4 that have no IFC2X3 equivalent → proxy
  ['IFCCHIMNEY', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCSHADINGDEVICE', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCCIVILELEMENT', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCGEOGRAPHICELEMENT', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCBEARING', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCDEEPFOUNDATION', 'IFCFOOTING'],
  ['IFCCOURSE', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCPAVEMENT', 'IFCSLAB'],
  ['IFCKERB', 'IFCBUILDINGELEMENTPROXY'],
  // IFC4 renamed the IFC2X3 door/window type objects. Left unmapped,
  // `resolveUnrepresentedEntity` treated them as having NO IFC2X3
  // representation and replaced every one with an IFCPROXY carrying a
  // freshly minted GlobalId — losing the source GlobalId, Name and psets —
  // even though IfcDoorStyle/IfcWindowStyle are real targets. The attribute
  // lists only partially overlap, so `BY_NAME_ATTR_REMAP_TYPES`
  // (schema-converter-attr-remap.ts) also reconciles them by name.
  ['IFCDOORTYPE', 'IFCDOORSTYLE'],
  ['IFCWINDOWTYPE', 'IFCWINDOWSTYLE'],
  // Structural analysis domain (#4206): IfcStructuralLoadCase, IfcStructuralCurveAction
  // and IfcStructuralSurfaceAction are all IfcRoot subtypes with a real IFC2X3
  // target under a DIFFERENT name. Left unmapped, `resolveUnrepresentedEntity`
  // silently replaced every one with an IFCPROXY — losing the GlobalId, the
  // applied load reference and the load/action classification even though
  // IFC2X3 has a real (if differently shaped) target for each.
  // IfcStructuralLoadCase(IFC4) has no IFC2X3 counterpart of its own name;
  // IFC2X3 folds load cases into `IfcStructuralLoadGroup` with
  // `PredefinedType=.LOAD_CASE.` and no `SelfWeightCoefficients` slot — a
  // strict attribute-name prefix, so the trim path below reconciles it
  // without help from `BY_NAME_ATTR_REMAP_TYPES`. Coefficients: schema-converter-structural-carriers.ts.
  ['IFCSTRUCTURALLOADCASE', 'IFCSTRUCTURALLOADGROUP'],
  // IfcStructuralCurveAction/SurfaceAction(IFC4) rename to
  // IfcStructuralLinearAction/PlanarAction(IFC2X3): both carry the same
  // attributes through `GlobalOrLocal`/`DestabilizingLoad`, but IFC2X3 then
  // inserts an optional `CausedBy` before `ProjectedOrTrue` where IFC4
  // appends `PredefinedType` instead, so neither list is a positional prefix
  // of the other — `BY_NAME_ATTR_REMAP_TYPES` reconciles both by name.
  ['IFCSTRUCTURALCURVEACTION', 'IFCSTRUCTURALLINEARACTION'],
  ['IFCSTRUCTURALSURFACEACTION', 'IFCSTRUCTURALPLANARACTION'],
  // #10763: IFC4 deleted these subtypes for their now-concrete supertypes (see the reviewed attribute maps).
  ['IFCMATERIALPROPERTIES', 'IFCEXTENDEDMATERIALPROPERTIES'],
  ['IFCPROFILEPROPERTIES', 'IFCGENERALPROFILEPROPERTIES'],
  // IFC4X3 spatial structure → IFC2X3 equivalents
  ['IFCFACILITY', 'IFCBUILDING'],
  ['IFCFACILITYPART', 'IFCBUILDINGSTOREY'],
  ['IFCFACILITYPARTCOMMON', 'IFCBUILDINGSTOREY'],
  ['IFCBRIDGE', 'IFCBUILDING'],
  ['IFCBRIDGEPART', 'IFCBUILDINGSTOREY'],
  ['IFCROAD', 'IFCBUILDING'],
  ['IFCROADPART', 'IFCBUILDINGSTOREY'],
  ['IFCRAILWAY', 'IFCBUILDING'],
  ['IFCRAILWAYPART', 'IFCBUILDINGSTOREY'],
  ['IFCMARINEFACILITY', 'IFCBUILDING'],
  ['IFCMARINEPART', 'IFCBUILDINGSTOREY'],
  // IFC4 BuiltElement → IFC2X3 BuildingElement
  ['IFCBUILTELEMENT', 'IFCBUILDINGELEMENTPROXY'],
]);

// ─── IFC4 → IFC4X3 type renames ────────────────────────────────────────────
const IFC4_TO_IFC4X3: Map<string, string> = new Map([
  // IfcBuildingElement → IfcBuiltElement (IFC4X3 rename)
  // Note: both exist in IFC4X3 for backwards compat, but IfcBuiltElement is canonical
]);
let ifc2x3ToIfc4x3: Map<string, string> | undefined, ifc2x3ToIfc5: Map<string, string> | undefined;

// ─── IFC4X3 → IFC4 type renames ────────────────────────────────────────────
const IFC4X3_TO_IFC4: Map<string, string> = new Map([
  // IFC4X3-specific types that have no IFC4 equivalent → fallback
  ['IFCFACILITY', 'IFCBUILDING'],
  ['IFCFACILITYPART', 'IFCBUILDINGSTOREY'],
  ['IFCFACILITYPARTCOMMON', 'IFCBUILDINGSTOREY'],
  ['IFCBRIDGE', 'IFCBUILDING'],
  ['IFCBRIDGEPART', 'IFCBUILDINGSTOREY'],
  ['IFCROAD', 'IFCBUILDING'],
  ['IFCROADPART', 'IFCBUILDINGSTOREY'],
  ['IFCRAILWAY', 'IFCBUILDING'],
  ['IFCRAILWAYPART', 'IFCBUILDINGSTOREY'],
  ['IFCMARINEFACILITY', 'IFCBUILDING'],
  ['IFCMARINEPART', 'IFCBUILDINGSTOREY'],
  ['IFCBUILTELEMENT', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCEARTHWORKSCUT', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCEARTHWORKSELEMENT', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCEARTHWORKSFILL', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCCAISSONFOUNDATION', 'IFCFOOTING'],
  ['IFCNAVIGATIONELEMENT', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCMOORINGDEVICE', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCPAVEMENT', 'IFCSLAB'],
  ['IFCRAIL', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCREINFORCEDSOIL', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCSIGN', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCSIGNAL', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCTRACKELEMENT', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCKERB', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCCOURSE', 'IFCBUILDINGELEMENTPROXY'],
  ['IFCCONVEYORSEGMENT', 'IFCFLOWSEGMENT'],
  ['IFCLIQUIDTERMINAL', 'IFCFLOWTERMINAL'],
  ['IFCMOBILETELECOMMUNICATIONSAPPLIANCE', 'IFCCOMMUNICATIONSAPPLIANCE'],
  ['IFCDISTRIBUTIONBOARD', 'IFCELECTRICDISTRIBUTIONBOARD'],
  ['IFCELECTRICFLOWTREATMENTDEVICE', 'IFCFLOWTREATMENTDEVICE'],
]);
/**
 * Convert an entity type name from one IFC schema version to another.
 *
 * @param entityType - UPPERCASE entity type name (e.g., 'IFCWALL')
 * @param fromSchema - Source schema version
 * @param toSchema - Target schema version
 * @returns The mapped entity type name, or the original if no mapping needed
 */
export function convertEntityType(
  entityType: string,
  fromSchema: IfcSchemaVersion,
  toSchema: IfcSchemaVersion,
): string {
  if (fromSchema === toSchema) return entityType;

  const upper = entityType.toUpperCase();
  const upgraded = upgradeNamedType(upper, fromSchema, toSchema);
  if (upgraded) return upgraded;
  const target = (toSchema === 'IFC2X3' ? MEP_IFC2X3_TYPES.get(upper) : undefined) ?? upgradeRename(upper, fromSchema, toSchema);
  if (target) return target;

  const map = getConversionMap(fromSchema, toSchema);
  return map?.get(upper) ?? upper;
}

/**
 * Get the appropriate conversion map for a schema transition.
 * For multi-step conversions (e.g., IFC2X3 → IFC4X3), chains maps.
 */
function getConversionMap(
  from: IfcSchemaVersion,
  to: IfcSchemaVersion,
): Map<string, string> | null {
  if (from === 'IFC2X3' && to === 'IFC4') return IFC2X3_UP;
  if (from === 'IFC4' && to === 'IFC2X3') return IFC4_TO_IFC2X3;
  if (from === 'IFC4' && to === 'IFC4X3') return IFC4_TO_IFC4X3;
  if (from === 'IFC4X3' && to === 'IFC4') return IFC4X3_TO_IFC4;

  // IFC5 is largely aligned with IFC4X3 for entity naming
  if (from === 'IFC5' && to === 'IFC4X3') return null; // same names
  if (from === 'IFC4X3' && to === 'IFC5') return null; // same names
  if (from === 'IFC5' && to === 'IFC4') return IFC4X3_TO_IFC4;
  if (from === 'IFC4' && to === 'IFC5') return IFC4_TO_IFC4X3;

  // Multi-step: IFC2X3 → IFC4X3 = IFC2X3 → IFC4 → IFC4X3
  if (from === 'IFC2X3' && to === 'IFC4X3') return ifc2x3ToIfc4x3 ??= chainMaps(IFC2X3_UP, IFC4_TO_IFC4X3);
  if (from === 'IFC2X3' && to === 'IFC5') return ifc2x3ToIfc5 ??= chainMaps(IFC2X3_TO_IFC4, IFC4_TO_IFC4X3);

  // Multi-step: IFC4X3 → IFC2X3 = IFC4X3 → IFC4 → IFC2X3
  if ((from === 'IFC4X3' || from === 'IFC5') && to === 'IFC2X3') {
    return chainMaps(IFC4X3_TO_IFC4, IFC4_TO_IFC2X3);
  }

  return null;
}

/** Chain two conversion maps: apply map1 first, then map2 on the result. */
function chainMaps(
  map1: Map<string, string>,
  map2: Map<string, string>,
): Map<string, string> {
  const result = new Map<string, string>();

  // All entries from map1, potentially chained through map2
  for (const [key, intermediate] of map1) {
    result.set(key, map2.get(intermediate) ?? intermediate);
  }

  // Entries from map2 that aren't already covered by map1
  for (const [key, value] of map2) {
    if (!result.has(key)) {
      result.set(key, value);
    }
  }

  return result;
}

// Lazily-built UPPERCASE entity name → ordered positional attribute NAMES, per
// schema, from the EXPRESS-derived registries: present iff the schema declares
// it. `@ifc-lite/data`'s C# tables put 24 IFC4X3-only entities (and `TagList`)
// under IFC4, which kept both the `IFCPROXY` route and the trim from firing
// (#5204). IFC5 has no EXPRESS registry: `null` skips count adjustment.
const ATTR_NAME_TABLES = new Map<IfcSchemaVersion, Map<string, readonly string[]>>();
export function attrNameTable(schema: IfcSchemaVersion): Map<string, readonly string[]> | null {
  let table = ATTR_NAME_TABLES.get(schema);
  if (table) return table;
  if (schema !== 'IFC2X3' && schema !== 'IFC4' && schema !== 'IFC4X3') return null;
  table = new Map<string, readonly string[]>();
  for (const [name, meta] of Object.entries(getSchemaRegistryForVersion(schema).entities)) {
    table.set(name.toUpperCase(), (meta.allAttributes ?? meta.attributes).map((a) => a.name));
  }
  ATTR_NAME_TABLES.set(schema, table);
  return table;
}

/** Count top-level (comma-separated) STEP attributes, respecting nested
 *  parentheses and single-quoted strings. Empty list → 0. */
function requireTopLevelAttributes(attrsRaw: string, maxReferenceId?: number): string[] {
  const attrs = splitTopLevelStepArguments(attrsRaw, maxReferenceId);
  if (attrs === null) throw new Error('Schema conversion refused an invalid STEP argument list.');
  return attrs;
}

/**
 * Convert a raw STEP entity line from one schema version to another.
 *
 * Handles: 1. entity type names; 2. attribute counts (trim for older schemas,
 * pad trailing `$` for attributes a newer schema APPENDED, e.g. IFC4's
 * PredefinedType on IfcWall); 3. entities with no target representation;
 * 4. enum members the target lacks (`enums`, #5365).
 *
 * @param line - Raw STEP entity line (e.g., "#1=IFCWALL('guid',...);")
 * @param fromSchema - Source schema version
 * @param toSchema - Target schema version
 * @param random - Optional seeded `RandomSource` for the GlobalId of any IFCPROXY
 *   placeholder minted here; pass one when output must be byte-reproducible.
 * @param slots - Reuses OwnerHistory (#4686) and counts unsettled slots.
 *   Without a collector, required-slot filling uses the generated defaults.
 * @param ifc4Slots - Counts required slots left `$` against the target (IFC4X3/IFC5 → IFC4, #5202; mapped or structural IFC2X3 → IFC4, #10763, or → IFC4X3, #11135).
 * @param enums - Resolves enum members the target lacks and reports losses (#5365).
 * @param withheldRefIds - Express ids this export is OMITTING outright
 *   ({@link computeWithheldRefIds}, #4206) — a record whose attributes name
 *   one is redirected to the same "no representation" resolution as its own
 *   unmapped type would get, so it cannot ship a now-dangling `#N`.
 * @param maxReferenceId - Bound for remapped STEP ids; source conversion uses the parser's u32 bound.
 * @returns A converted STEP line (possibly an IFCPROXY), or null for an omitted record, including unbound
 * space boundaries on upgrade and IfcMaterialProperties without a single material (#10763).
 */
export function convertStepLine(
  line: string,
  fromSchema: IfcSchemaVersion,
  toSchema: IfcSchemaVersion,
  random?: RandomSource,
  slots?: Ifc2x3SlotFill,
  withheldRefIds?: ReadonlySet<number>,
  ifc4Slots?: Ifc4SlotCheck,
  enums?: EnumReconciliation,
  maxReferenceId?: number,
): string | null {
  if (fromSchema === toSchema) return line;
  if (enums?.georef.omits(line) || (enums?.boundaries ?? new SpaceBoundaryElements()).apply(line, fromSchema, toSchema) === null) return null; // a georeference record written as property sets instead (#12564); an IfcRelSpaceBoundary IFC4 cannot take without its element
  const tess = enums?.tessellation.record(line); if (tess?.done) return tess.line === null ? null : (slots ?? new Ifc2x3SlotFill()).apply(tess.line, maxReferenceId); line = tess?.line ?? line; // #12565: a face set, a resource it consumed, or the representation naming it
  const kept = (enums?.materials ?? new MaterialReferents()).apply(line, fromSchema, toSchema); // #10763: null when Material names no one IfcMaterial
  const polyline = enums?.curves.armed ? indexedCurveRecord(enums.curves, line) : undefined; // #12611: an indexed poly curve written as a polyline, or its point list omitted
  if (polyline !== undefined) return polyline === null ? null : (slots ?? new Ifc2x3SlotFill()).apply(polyline, maxReferenceId);
  let converted = kept === null ? null : retypeInPlace(convertRecord(kept, fromSchema, toSchema, random, withheldRefIds, fromSchema === 'IFC2X3' && toSchema === 'IFC4' ? enums?.structural.axes.axis(kept) : undefined, enums, maxReferenceId), fromSchema, toSchema);
  converted = carryUserDefinedLabel(line, converted, fromSchema, toSchema, maxReferenceId); // #10824
  if (converted === null) return null;
  if (enums && toSchema !== 'IFC5') converted = enums.structural.after(enums.documents.apply(enums.apply(enums.forms.apply(converted, fromSchema, toSchema, maxReferenceId), toSchema, maxReferenceId, line, fromSchema), maxReferenceId), withheldRefIds);
  if (toSchema === 'IFC2X3') return (slots ?? new Ifc2x3SlotFill()).apply(converted, maxReferenceId);
  if (enums?.typedProperties.capture(line, converted, fromSchema, toSchema, maxReferenceId)) return converted;
  // Every record to IFC4; an IFC2X3 upgrade's mapped records to IFC4 or IFC4X3, each against its own target (#11135).
  const target = toSchema === 'IFC4' || toSchema === 'IFC4X3' ? toSchema : undefined;
  if (ifc4Slots && target && (fromSchema === 'IFC2X3' ? upgradeCountsSlots(converted, target) : target === 'IFC4')) ifc4Slots.apply(converted, target);
  return converted;
}

/** Convert before applying required-slot fills. */
function convertRecord(
  line: string,
  fromSchema: IfcSchemaVersion,
  toSchema: IfcSchemaVersion,
  random?: RandomSource,
  withheldRefIds?: ReadonlySet<number>,
  structuralAxis?: string,
  diagnostics?: EnumReconciliation,
  maxReferenceId?: number,
): string | null {
  const frame = stepRecordFrame(line, { allowMissingSemicolon: true });
  if (frame === null) return line;

  const id = /^#\d+/.exec(line.slice(skipStepTrivia(line, 0)))![0];
  const prefix = `${id}=`, expressId = Number(id.slice(1));
  const entityType = line.slice(frame.head.typeStart, frame.head.typeEnd).toUpperCase();
  const attrsRaw = frameArgs(line, frame);

  // Validate before choosing any conversion branch. A malformed slot list
  // must not still receive a type rename, proxy replacement, trim, or padding:
  // that would partially convert a record whose positions are untrustworthy.
  const args = requireTopLevelAttributes(attrsRaw, maxReferenceId);

  const newType = convertEntityType(entityType, fromSchema, toSchema);

  // A structural rewrite replaces the withheld reference it was written for (an IFC4
  // load configuration); one still naming a withheld id falls to the check below.
  const rewritten = diagnostics?.structural.rewrite(expressId, entityType, args, withheldRefIds);
  if (rewritten !== undefined) return rewritten === null ? null : `${prefix}${rewritten};`;
  // A record whose attribute list references an id this export is OMITTING
  // (`withheldRefIds`, #4206) cannot carry that reference forward, no matter
  // how cleanly this record's OWN type would otherwise convert — a renamed
  // record left pointing at a `#N` with no line is worse than an honest
  // proxy. Checked before `shouldSkipEntity` and the attribute-table lookup
  // below so it wins over both.
  if (withheldRefIds && withheldRefIds.size > 0 && referencesAnyExpressId(attrsRaw, withheldRefIds)) {
    return resolveUnrepresentedEntity(prefix, entityType, attrsRaw, args, toSchema, expressId, true);
  }
  diagnostics?.structural.inspect(expressId, line, fromSchema, toSchema);
  if (structuralAxis) return `${prefix}${newType}(${args.join(',')},${structuralAxis});`;
  const structural = structuralAttributes(entityType, args, fromSchema, toSchema);
  if (structural !== null) return `${prefix}${newType}(${structural});`;
  // No representation in the target schema: an IFCPROXY keeping their
  // IfcProduct attributes (`productProxy`) preserves ids and references.
  if (shouldSkipEntity(newType, toSchema)) {
    // Derive the placeholder's GlobalId from the source line rather than
    // minting a random one (#2733). Every downgraded entity used to get a
    // FRESH id on every export, so exporting an unchanged IFC4X3 model twice
    // never produced the same bytes: 116 differing lines, 58 of them IFCPROXY,
    // at identical byte size, which is the signature of
    // same-shape-different-identifier.
    //
    // Reusing the SOURCE entity's own GlobalId looks like the obvious fix and
    // is wrong. `merged-exporter.test.ts` pins the case: two federated models
    // legitimately carry the same alignment GlobalId, and a fresh id per
    // occurrence is what stops them being unified into one. Copying the source
    // id would silently collapse two alignments into one.
    //
    // Seeding from the whole line satisfies both. Re-exporting an unchanged
    // model reproduces the line and so the id; two federated occurrences differ
    // because the merged exporter offsets each model's express ids, so their
    // `prefix` differs. Same primitive and same reasoning as `mintUniqueGuid`
    // in merged-exporter.ts, which seeds from the original id plus the model's
    // stable id.
    //
    // A caller-supplied seeded source still wins.
    const guid = random
      ? generateIfcGuid(random)
      : deterministicGlobalId(`ifcproxy:${prefix}${entityType}(${attrsRaw})`);
    return productProxy(prefix, guid, entityType, args);
  }

  // Reconcile the attribute list against the target schema. WHICH WAY it moves
  // is decided by the strict attribute-NAME prefix relation alone, never by the
  // direction of travel — rank and shrinkage are independent. A newer schema can
  // REMOVE attributes: 10 entities have an IFC4 list that is a strict prefix of
  // their IFC2X3 one, and 4 more for IFC4 → IFC4X3. IFC4 dropped
  // `ControlElementId` from IfcDistributionControlElement and both
  // `CentreOfGravity*` from IfcLShapeProfileDef; IFC4X3 dropped IfcReferent's
  // `PredefinedType`. Gating the trim on the rank comparison left every one of
  // those upgrades untouched (6-argument `IFCRELDECOMPOSES` in IFC4 files).
  //
  // The prefix rule is what makes either adjustment safe: many entities INSERT
  // attributes mid-list rather than appending them (IFC2X3 IfcApproval is
  // [Description, ApprovalDateTime, …, Identifier] against IFC4's
  // [Identifier, Name, Description, …]; IfcMaterialProperties [Material] →
  // [Name, Description, Properties, Material]), and trimming the tail or
  // appending `$` there would leave values in the wrong, type-invalid slots.
  // Those take a reviewed attribute map (#10763) or are left alone.
  let finalAttrs = attrsRaw;
  const targetTable = attrNameTable(toSchema);
  const srcAttrs = attrNameTable(fromSchema)?.get(entityType);
  const tgtAttrs = targetTable?.get(newType);
  // `shouldSkipEntity` above only catches its hand-listed alignment types;
  // The same missing-type policy governs exports and loss previews (#10902).
  if (missingTypeRoute(entityType, fromSchema, toSchema, srcAttrs !== undefined, !targetTable || tgtAttrs !== undefined) === 'unrepresented') {
    return resolveUnrepresentedEntity(prefix, entityType, attrsRaw, args, toSchema, expressId, withheldRefIds !== undefined);
  }
  if (srcAttrs && tgtAttrs) {
    const mapped = args.length > 0 ? attrMapFor(entityType, newType, fromSchema, toSchema) : undefined; // #10763
    const replaced = mapped ? undefined : replacedSlot(entityType, srcAttrs, tgtAttrs); // #10758: no value carries there
    if (replaced !== undefined && replaced < args.length && withoutComments(args[replaced]) !== '$') { args[replaced] = '$'; finalAttrs = args.join(','); }
    if (entityType !== newType && needsUpgradeSlotMap(entityType, fromSchema, toSchema)) finalAttrs = remapUpgradeSlots(entityType, srcAttrs, tgtAttrs, args);
    else if (mapped) finalAttrs = remapByAttrMap(mapped.map, mapped.up, args, srcAttrs, tgtAttrs);
    else if (isStrictAttrPrefix(tgtAttrs, srcAttrs, entityType)) {
      finalAttrs = trimAttributes(attrsRaw, args, tgtAttrs.length);
    } else if (isStrictAttrPrefix(srcAttrs, tgtAttrs, entityType)) {
      const currentCount = args.length;
      if (currentCount > 0 && currentCount < tgtAttrs.length) {
        finalAttrs = `${finalAttrs}${paddedSlots(toSchema, newType, currentCount, tgtAttrs.length)}`;
      }
    } else if (isGridPlacementInSourceLayout(entityType, args.length, tgtAttrs.length) || (entityType !== newType
      && (newType === 'IFCBUILDINGSTOREY' || BY_NAME_ATTR_REMAP_TYPES.has(entityType) || (toSchema === 'IFC2X3' && MEP_IFC2X3_TYPES.has(entityType))))) {
      // MEP controls need ControlElementId, never the source PredefinedType (#8019).
      if (newType === 'IFCBUILDINGSTOREY') diagnostics?.forms.omitStoreyAttributes(entityType, args, srcAttrs, tgtAttrs);
      const remapped = remapRenamedAttributesByName(finalAttrs, srcAttrs, tgtAttrs, maxReferenceId);
      if (remapped === null) throw new Error('Schema conversion refused an invalid STEP argument list.');
      finalAttrs = remapped;
    }
  }

  return `${prefix}${newType}(${finalAttrs});`;
}

/** IFC4X3 alignment and positioning types replaced by a synthesised IFCPROXY below IFC4X3. */
const SKIP_TYPES: ReadonlySet<string> = new Set([
  'IFCALIGNMENTCANT', 'IFCALIGNMENTHORIZONTAL', 'IFCALIGNMENTVERTICAL', 'IFCALIGNMENTSEGMENT',
  'IFCALIGNMENT', 'IFCREFERENT', 'IFCLINEARELEMENT', 'IFCPOSITIONINGELEMENT', 'IFCLINEARPOSITIONINGELEMENT',
]);

/**
 * Check if an entity type should be skipped for the target schema: these
 * IFC4X3 types have no STEP representation in IFC2X3 or IFC4, so they are
 * replaced by a synthesised IFCPROXY. IFC4X3 and IFC5 keep them.
 *
 * The five positioning types used to be RENAMED to IFCPROXY in
 * `IFC4X3_TO_IFC4`, which kept their own attribute list under the new name:
 * `IFCALIGNMENT(…,.ROAD.)` became an 8-attribute IFCPROXY with an alignment
 * enum in `ProxyType`, where IfcProxy takes 9 (#7683, EXPORT-MERGE-8; Rust
 * twin `should_skip_entity`).
 */
export function shouldSkipEntity(entityType: string, toSchema: IfcSchemaVersion): boolean {
  return toSchema !== 'IFC4X3' && toSchema !== 'IFC5' && SKIP_TYPES.has(entityType);
}

/** Keep the first `maxCount` of `args`, the record's already-validated split
 *  (one split per record, #7683). */
function trimAttributes(attrsRaw: string, args: readonly string[], maxCount: number): string {
  if (!attrsRaw.trim()) return attrsRaw;
  // An entity with no attributes in the target schema keeps none.
  return args.slice(0, Math.max(0, maxCount)).join(',');
}

/** Check if a conversion between two schema versions requires entity type changes. */
export function needsConversion(
  fromSchema: IfcSchemaVersion,
  toSchema: IfcSchemaVersion,
): boolean {
  return fromSchema !== toSchema;
}
