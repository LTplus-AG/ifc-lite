/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Enum-member reconciliation on schema conversion (#5365).
 *
 * `convertStepLine` renames entities and reconciles attribute counts, but no
 * pass read an enum VALUE: `.TURNSTILE.` (IFC4X3 `IfcDoorTypeEnum`) rode into
 * an IFC4 file and `.LOUVRE.` (IFC4 `IfcAirTerminalTypeEnum`) into IFC2X3,
 * invalid against each file's own header, with no report. This pass reads
 * every enum-typed slot of an already-converted record against the TARGET
 * schema's registry and resolves a member the target does not define by the
 * policy in `schema-enum-policy.ts`. It counts every resolution that loses
 * information, and every refusal.
 *
 * Runs on the converted record, so the target's attribute list applies; a
 * record whose arity is not the target's is left alone, the same guard the
 * required-slot passes use (position `i` need not be attribute `i`).
 */

import { attrNameTable, type IfcSchemaVersion } from './schema-converter.js';
import { withoutComments } from './step-comment-skip.js';
import { frameArgs, stepRecordFrame, stepRecordHead, withFrameArgs } from './step-record-frame.js';
import { TypedPropertyUpgrade } from './schema-converter-typed-properties.js';
import { StructuralDiagnostics } from './schema-converter-structural-diagnostics.js';
import { DocumentLinks } from './schema-converter-document-links.js';
import { GeorefPsets } from './schema-converter-georef-psets.js';
import { ValueForms } from './schema-converter-value-forms.js';
import { MaterialReferents } from './schema-converter-material-referent.js';
import { SpaceBoundaryElements } from './schema-converter-space-boundary.js';
import { TessellationConversion } from './schema-converter-tessellation.js';
import { getSchemaRegistryForVersion, type SchemaVersionWithRegistry } from '@ifc-lite/parser';
import { escapeStepString } from './step-serialization.js';
import { IndexedCurveConversion } from './schema-converter-indexed-curves.js';
import { readStepSlots, splitTopLevelStepArguments } from './step-argument-parser.js';
import { breaksUserDefinedRule, userDefinedRule } from './schema-converter-userdefined.js';
import { isUnset } from './schema-converter-userdefined-label.js';
import { resolveMissingEnumMember, type EnumPolicyAttribute } from './schema-enum-policy.js';

interface TargetEntity {
  readonly attributes: readonly EnumPolicyAttribute[];
  /** Indices of enum-typed attributes, with the target enum's members. */
  readonly enumSlots: readonly { index: number; members: readonly string[] }[];
}

const TARGETS = new Map<SchemaVersionWithRegistry, ReadonlyMap<string, TargetEntity>>();

function targetEntities(schema: SchemaVersionWithRegistry): ReadonlyMap<string, TargetEntity> {
  let table = TARGETS.get(schema);
  if (table) return table;
  const registry = getSchemaRegistryForVersion(schema);
  const built = new Map<string, TargetEntity>();
  for (const [name, meta] of Object.entries(registry.entities)) {
    const attributes = meta.allAttributes ?? meta.attributes;
    const enumSlots = attributes.flatMap((a, index) => {
      const members = Object.hasOwn(registry.enums, a.type) ? registry.enums[a.type] : undefined;
      return members ? [{ index, members }] : [];
    });
    if (enumSlots.length > 0) built.set(name.toUpperCase(), { attributes, enumSlots });
  }
  table = built;
  TARGETS.set(schema, table);
  return table;
}

const ENUM_TOKEN = /^\s*\.([A-Z0-9_]+)\.\s*$/i;

/** Outcomes that lose the source's meaning, or keep an invalid value. */
type Loss = 'userdefined-label-occupied' | 'notdefined' | 'omit' | 'refuse';

const LOSS_TEXT: Record<Loss, string> = {
  'userdefined-label-occupied': 'written as .USERDEFINED. but the label slot already held a value, so the member name was not kept',
  notdefined: 'written as .NOTDEFINED.',
  omit: 'written as $ (the attribute is optional in the target)',
  refuse: 'KEPT as written, so the file is not valid against its header; the target schema offers no value for it',
};

/** IFC2X3 records of schedules and orders that an upgrade cannot carry over whole, and what is lost. Twin of Rust `LEGACY_LOSSES`. */
const LEGACY_LOSSES: readonly (readonly [string, string])[] = [
  ['IFCSCHEDULETIMECONTROL', 'IfcScheduleTimeControl record(s) were not converted: the dates, durations and progress of their tasks are missing from the exported file.'],
  ['IFCMOVE', 'IfcMove record(s) were written as IfcTask: the places they move from and to and their punch lists are missing from the exported file.'],
  ['IFCORDERACTION', 'IfcOrderAction record(s) were written as IfcTask: their action IDs are missing from the exported file.'],
  ['IFCTIMESERIESSCHEDULE', 'IfcTimeSeriesSchedule record(s) were not converted: their dates, their type and the link to their time series are missing from the exported file.'],
  ['IFCPROJECTORDERRECORD', 'IfcProjectOrderRecord record(s) were not converted: their type and the list of their orders are missing from the exported file.'],
];

/** Enum reconciliation for one export: rewrites, and counts what it lost. */
export class EnumReconciliation {
  readonly typedProperties: TypedPropertyUpgrade;

  /** Reuses this per-export collector so both STEP writers forward structural losses. */
  readonly structural: StructuralDiagnostics;
  /** The IfcDocumentInformation <-> IfcDocumentReference link (#10846). */
  readonly documents = new DocumentLinks();
  /** The IfcProjectedCRS and IfcMapConversion an IFC2X3 downgrade writes as property sets (#12564). */
  readonly georef = new GeorefPsets();
  /** Values a target slot's type cannot hold (#10847). */
  readonly forms: ValueForms;
  /** The IfcMaterial a downgraded IfcMaterialProperties names (#10763). */
  readonly materials: MaterialReferents;
  /** Indexed poly curves written as polylines for IFC2X3 (#12611). */
  readonly curves = new IndexedCurveConversion();
  /** The IfcRelSpaceBoundary records an IFC2X3 upgrade leaves out for want of their element. */
  readonly boundaries = new SpaceBoundaryElements();
  /** Tessellated face sets written as faceted breps or surface models for IFC2X3 (#12565). */
  readonly tessellation = new TessellationConversion();

  /** Upgraded IFC2X3 records of the types in `LEGACY_LOSSES`, by type. */
  private readonly legacyLosses = new Map<string, number>();

  constructor(deferConversions = false, structural = new StructuralDiagnostics()) {
    this.structural = structural;
    this.forms = new ValueForms(deferConversions);
    this.typedProperties = new TypedPropertyUpgrade(deferConversions);
    this.materials = new MaterialReferents();
  }
  private readonly losses = new Map<Loss, Map<string, number>>();
  /** Records written `.USERDEFINED.` with the label their rule needs unset, per type (#10780). */
  private readonly unlabelled = new Map<string, number>();

  /** Reconcile `line`, already converted to `toSchema`, then report a broken USERDEFINED rule (#10780). */
  apply(line: string, toSchema: SchemaVersionWithRegistry, maxReferenceId?: number, source?: string, from?: IfcSchemaVersion): string {
    const out = this.reconcile(line, toSchema, maxReferenceId, source, from);
    // Only a record that says USERDEFINED can break the rule; the rest stop here.
    const record = /\.USERDEFINED\./i.test(out) ? readStepSlots(out, maxReferenceId) : null;
    const rule = record ? userDefinedRule(toSchema, record.type) : undefined;
    if (record && rule && breaksUserDefinedRule(record.slots, rule)) this.unlabelled.set(record.type, (this.unlabelled.get(record.type) ?? 0) + 1);
    return out;
  }

  private reconcile(line: string, toSchema: SchemaVersionWithRegistry, maxReferenceId?: number, source?: string, from?: IfcSchemaVersion): string {
    // Framed by the shared reader: a comment before the `=` (which the
    // converter keeps) may hold a `(` or `=` (#14048).
    const frame = stepRecordFrame(line, { allowMissingSemicolon: true });
    if (frame === null) return line;
    const type = line.slice(frame.head.typeStart, frame.head.typeEnd).toUpperCase();
    const entity = targetEntities(toSchema).get(type);
    if (!entity) return line;
    const values = splitTopLevelStepArguments(frameArgs(line, frame), maxReferenceId);
    if (values === null || values.length !== entity.attributes.length) return line;
    let changed = false;
    for (const { index, members } of entity.enumSlots) {
      const proxyComposition = toSchema === 'IFC2X3' && type === 'IFCBUILDINGELEMENTPROXY' && index === 8;
      const token = values[index];
      // Comments around a member are trivia in every enum slot (#14048).
      const member = ENUM_TOKEN.exec(token.includes('/*') ? withoutComments(token) : token)?.[1]?.toUpperCase();
      if (member === undefined || members.includes(member)) continue;
      const resolution = resolveMissingEnumMember(entity.attributes, index, members);
      let where = `${type}.${entity.attributes[index].name} .${member}.`;
      if (proxyComposition && source && from) {
        const head = stepRecordHead(source);
        const original = head && source.slice(head.typeStart, head.typeEnd).toUpperCase();
        const attrs = original && original !== type ? attrNameTable(from)?.get(original) : undefined;
        if (attrs?.length === 9 && attrs[index] === 'PredefinedType') where += ` (source ${original}.PredefinedType)`;
      }
      switch (resolution.kind) {
        case 'userdefined':
          values[index] = '.USERDEFINED.';
          if (isUnset(values[resolution.labelIndex])) values[resolution.labelIndex] = `'${escapeStepString(member)}'`;
          else this.record('userdefined-label-occupied', where);
          changed = true;
          break;
        case 'notdefined':
          values[index] = '.NOTDEFINED.';
          this.record('notdefined', where);
          changed = true;
          break;
        case 'omit':
          values[index] = '$';
          this.record('omit', where);
          changed = true;
          break;
        case 'refuse':
          this.record('refuse', where);
          break;
      }
    }
    return changed ? withFrameArgs(line, frame, values.join(',')) : line;
  }

  /** One warning per loss kind, naming what it happened to (#5365). */
  warnings(): string[] {
    const out: string[] = [...this.tessellation.warnings()];
    for (const [loss, where] of this.losses) {
      // Every site is named: distinct sites are bounded by the ledger, so none is elided.
      const total = [...where.values()].reduce((a, b) => a + b, 0);
      out.push(`${total} enum value(s) the target schema does not define were ${LOSS_TEXT[loss]}: ${[...where.keys()].join(', ')} (#5365).`);
    }
    if (this.unlabelled.size > 0) {
      const total = [...this.unlabelled.values()].reduce((a, b) => a + b, 0);
      out.push(`${total} record(s) say .USERDEFINED. without the label their rule needs; none is invented: ${[...this.unlabelled.keys()].join(', ')} (#10780).`);
    }
    return [...out, ...this.documents.warnings(), ...this.georef.warnings(), ...this.forms.warnings(), ...this.materials.warnings(), ...this.boundaries.warnings(), ...this.structural.warnings(), ...this.curves.warnings(), ...this.typedProperties.warnings()]; // curves where the Rust twin puts them
  }

  /** Count an upgraded IFC2X3 record whose data the target schema has no place for. */
  countLegacyLoss(type: string): void {
    if (LEGACY_LOSSES.some(([name]) => name === type)) this.legacyLosses.set(type, (this.legacyLosses.get(type) ?? 0) + 1);
  }

  /** One line for each of these types. Apart from `warnings`, so that it can stand before messages about single records. */
  legacyLossWarnings(): string[] {
    return LEGACY_LOSSES.flatMap(([type, loss]) => {
      const count = this.legacyLosses.get(type);
      return count ? [`${count} ${loss}`] : [];
    });
  }

  private record(loss: Loss, where: string): void {
    const bucket = this.losses.get(loss) ?? new Map<string, number>();
    bucket.set(where, (bucket.get(where) ?? 0) + 1);
    this.losses.set(loss, bucket);
  }
}
