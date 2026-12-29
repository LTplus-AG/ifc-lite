/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-record STEP line conversion and attribute-table helpers for {@link convertStepLine}.
 */

import { withoutComments } from './step-comment-skip.js';
import { needsUpgradeSlotMap, remapUpgradeSlots } from './schema-converter-ifc4x3-upgrade.js';
import { structuralAttributes } from './schema-converter-structural.js';
import { generateIfcGuid, type RandomSource } from '@ifc-lite/encoding';
import { deterministicGlobalId, getSchemaRegistryForVersion } from '@ifc-lite/parser';
import { missingTypeRoute, resolveUnrepresentedEntity } from './schema-untranslatable.js';
import {
  BY_NAME_ATTR_REMAP_TYPES,
  isFacilityTarget,
  isGridPlacementInSourceLayout,
  remapRenamedAttributesByName,
} from './schema-converter-attr-remap.js';
import { splitTopLevelStepArguments } from './step-argument-parser.js';
import { frameArgs, stepRecordFrame } from './step-record-frame.js';
import { isStepValue, skipStepTrivia } from './step-slot-grammar.js';
import type { EnumReconciliation } from './schema-converter-enums.js';
import { referencesAnyExpressId } from './step-ref-scan.js';
import { productProxy } from './schema-converter-product-proxy.js';
import { mepIfc2x3Types } from './schema-converter-mep.js';
import { isStrictAttrPrefix, replacedSlot } from './schema-converter-renames.js';
import { paddedSlots } from './schema-converter-padded-enums.js';
import { attrMapFor, remapByAttrMap } from './schema-converter-attr-maps.js';
import type { IfcSchemaVersion } from './schema-converter.js';

// Lazily-built UPPERCASE entity name → ordered positional attribute NAMES, per
// schema, from the EXPRESS-derived registries: present iff the schema declares
// it. `@ifc-lite/data`'s C# tables put 24 IFC4X3-only entities (and `TagList`)
// under IFC4, which kept both the `IFCPROXY` route and the trim from firing
// (#5204). IFC5 has no EXPRESS registry: `null` skips count adjustment.
const ATTR_NAME_TABLES = new Map<IfcSchemaVersion, Map<string, readonly string[]>>();

/** Return the lazily-cached UPPERCASE entity name → ordered attribute names map for `schema`. */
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

// These non-rooted records have the same slots in IFC4, IFC4X3 and IFC2X3.
// No enum, value-form or label conversion applies. Only skip required-slot
// reconciliation when the mandatory values are present (#15259).
const LIST_GEOMETRY = new Set([
  'IFCCARTESIANPOINT', 'IFCDIRECTION', 'IFCPOLYLINE', 'IFCPOLYLOOP', 'IFCFACE',
  'IFCCLOSEDSHELL', 'IFCOPENSHELL', 'IFCCONNECTEDFACESET', 'IFCSHELLBASEDSURFACEMODEL',
]);

/** A single aggregate needs no top-level split. Use the same STEP grammar
 * and reference bound as the splitter. Leave unusual tokens to that reader. */
function plainGeometryList(type: string, raw: string, maxReferenceId?: number): boolean {
  return LIST_GEOMETRY.has(type) && raw.startsWith('(') && !/[^#0-9eE+.,() \t\r\n-]/.test(raw)
    && isStepValue(raw, maxReferenceId);
}

const ref = (token: string): boolean => /^#\d+$/.test(token);
const optionalRef = (token: string): boolean => token === '$' || ref(token);

/** Already split and validated. A missing required reference or orientation
 * must still reach Ifc2x3SlotFill for its warning or default. */
function plainGeometrySlots(type: string, args: readonly string[]): boolean {
  switch (type) {
    case 'IFCFACEBOUND':
    case 'IFCFACEOUTERBOUND':
      return args.length === 2 && ref(args[0]) && (args[1] === '.T.' || args[1] === '.F.');
    case 'IFCLOCALPLACEMENT':
      return args.length === 2 && optionalRef(args[0]) && ref(args[1]);
    case 'IFCAXIS2PLACEMENT2D':
    case 'IFCAXIS2PLACEMENT3D':
      return args.length === (type === 'IFCAXIS2PLACEMENT2D' ? 2 : 3) && ref(args[0]) && args.every(optionalRef);
    default:
      return false;
  }
}

/** Convert a single STEP entity record line before applying required-slot fills. */
export function convertRecord(
  line: string,
  fromSchema: IfcSchemaVersion,
  toSchema: IfcSchemaVersion,
  convertType: (entityType: string, from: IfcSchemaVersion, to: IfcSchemaVersion) => string,
  random?: RandomSource,
  withheldRefIds?: ReadonlySet<number>,
  structuralAxis?: string,
  diagnostics?: EnumReconciliation,
  maxReferenceId?: number,
): string | null | { readonly geometry: string } {
  const frame = stepRecordFrame(line, { allowMissingSemicolon: true });
  if (frame === null) return line;

  const id = /^#\d+/.exec(line.slice(skipStepTrivia(line, 0)))![0];
  const prefix = `${id}=`, expressId = Number(id.slice(1));
  const entityType = line.slice(frame.head.typeStart, frame.head.typeEnd).toUpperCase();
  const attrsRaw = frameArgs(line, frame);

  // Validate before choosing any conversion branch. A malformed slot list
  // must not still receive a type rename, proxy replacement, trim, or padding:
  // that would partially convert a record whose positions are untrustworthy.
  const downgrade = toSchema === 'IFC2X3' && (fromSchema === 'IFC4' || fromSchema === 'IFC4X3');
  const singleList = downgrade && plainGeometryList(entityType, attrsRaw, maxReferenceId);
  const args = singleList ? [attrsRaw] : requireTopLevelAttributes(attrsRaw, maxReferenceId);
  if (fromSchema === 'IFC2X3' && (toSchema === 'IFC4' || toSchema === 'IFC4X3')) diagnostics?.countLegacyLoss(entityType, args);

  const newType = convertType(entityType, fromSchema, toSchema);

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
  // Keep the existing record only after id-based rewrites and omission checks.
  // Even an unchanged layout must canonicalize the header and terminator.
  if (downgrade && newType === entityType && (singleList || plainGeometrySlots(entityType, args))) {
    const start = `${prefix}${entityType}(`;
    const canonical = line.startsWith(start) && frame.close === line.length - 2 && line.endsWith(';');
    return { geometry: canonical ? line : `${start}${attrsRaw});` };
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
      && (isFacilityTarget(newType) || BY_NAME_ATTR_REMAP_TYPES.has(entityType) || (toSchema === 'IFC2X3' && mepIfc2x3Types().has(entityType))))) {
      // MEP controls need ControlElementId, never the source PredefinedType (#8019).
      if (isFacilityTarget(newType)) diagnostics?.forms.omitFacilityAttributes(entityType, args, srcAttrs, tgtAttrs);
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
