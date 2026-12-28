/* SPDX-License-Identifier: MPL-2.0 */
/** Matches rust/export/src/schema_structural_diagnostics.rs (#9668). */
import { structuralLoss, type ExportWarningDetail } from './export-warning-details.js';
import { getSchemaRegistryForVersion, getCanonicalEntityName } from '@ifc-lite/parser';
import { convertEntityType } from './schema-converter.js';
import { destabilizingUnknown, isConstantActionConversion, isStructuralAssignmentConversion } from './schema-converter-structural.js';
import { StructuralAxes } from './schema-converter-structural-axes.js';
import { CAUSED_BY, StructuralCarriers } from './schema-converter-structural-carriers.js';
import { PortLinks } from './schema-converter-port-links.js';
import { conversionMode, namesWithheld, SourceRecords, type SourceStore } from './schema-converter-structural-source.js';
import { holdsValue, withoutComments } from './step-comment-skip.js';
import { PortNesting } from './schema-converter-port-nesting.js';
import { StructuralThickness, THICKNESS_WRITTEN } from './schema-converter-structural-thickness.js';
import { StructuralLinks } from './schema-converter-structural-links.js';
import { SHARED_CONFIGURATION, StructuralVarying, varyingTarget } from './schema-converter-structural-varying.js';
import { computeWithheldRefIds } from './schema-untranslatable.js';
import { readStepSlots } from './step-argument-parser.js';
import { stepRecordType } from './step-record-frame.js';
import { referencesAnyExpressId } from './step-ref-scan.js';
import { finishEffectiveVarying } from './schema-structural-varying-effective.js';
import { unusableAppliedLoad } from './schema-structural-varying-constant.js';

const NONE: ReadonlySet<string> = new Set();
const CAUSED_BY_UNCONVERTED = "IFC2X3 CausedBy of a varying action that stays unconverted is kept only in that IFC2X3 record; no 'Causes' relationship is written";
const LINK = 'IfcRelAssignsToProduct linking one structural member to its element is written as IfcRelConnectsStructuralElement, the IFC2X3 physical-to-analytical link';

/**
 * IFC2X3 -> IFC4: the type the export writes varying action `entity` as when
 * it reports its CausedBy as not coming back: an unconverted action naming a
 * point reaction keeps it only in its IFC2X3 record, and a converted one loses
 * it unless one 'Causes' relationship restores it (`cause`, from `noteCause`).
 * Null when it reports nothing.
 */
function strandedAs(entity: string, args: readonly string[], unconverted: boolean, reaction: boolean, cause: { restored: boolean } | null): string | null {
  const target = varyingTarget(entity);
  // The export's own warning test (#10779): `$`, `*` or empty, comments aside, is no value.
  if (!target || !holdsValue(args[CAUSED_BY] ?? '')) return null;
  // An unconverted action naming no point reaction keeps CausedBy unreported.
  if (unconverted) return reaction ? entity : null;
  return cause?.restored ? null : target;
}

export class StructuralDiagnostics {
  readonly axes = new StructuralAxes();
  readonly links = new StructuralLinks();
  readonly varying = new StructuralVarying();
  deferredVarying?: { includeRelationships: boolean };
  readonly carriers = new StructuralCarriers();
  readonly ports = new PortLinks();
  readonly thickness = new StructuralThickness();
  readonly nesting = new PortNesting();
  private readonly losses = new Map<string, { detail: ExportWarningDetail; count: number }>();
  /** Source record id -> attributes the target holds elsewhere (`note*`), which `inspect` does not report lost. */
  private readonly carried = new Map<number, ReadonlySet<string>>();
  /** Source record id -> attributes the target leaves out or holds elsewhere that the reverse conversion writes back. */
  private readonly restored = new Map<number, Set<string>>();
  /** Source record id -> the type an IFC2X3 varying action is written as when the export reports its CausedBy (`strandedAs`). */
  private readonly stranded = new Map<number, string>();
  /** Source record id -> the attributes of an IFC2X3 varying action the constant fallback drops (`StructuralRewrite.dropped`). */
  private readonly blockedActions = new Set<number>();
  private readonly constantDropped = new Map<number, readonly string[]>();

  /** `roundTrip`: also find what the reverse conversion restores (`structuralRoundTrip`); an export does not. */
  constructor(private readonly roundTrip = false) { this.carriers.roundTrip = roundTrip; }

  /**
   * The source prepasses for an IFC2X3 <-> IFC4 export; the caller arms them
   * only for an unedited full export.
   */
  fromStore(store: SourceStore, from: string, to: string, source = new SourceRecords(store), withheld?: ReadonlySet<number>): void {
    if (from !== 'IFC2X3') this.links.fromStore(store);
    this.varying.fromSource(source, from, to);
    this.axes.fromStore(source, from, to);
    this.carriers.fromStore(source, from, to);
    this.ports.fromStore(source, from, to, withheld);
    this.thickness.fromStore(source, from, to);
    this.nesting.fromStore(source, from, to);
  }

  /** The exporter's express-id allocator, for the records the prepasses add. */
  set ids(next: () => number) { this.varying.ids = next; this.carriers.ids = next; this.ports.ids = next; this.thickness.ids = next; this.axes.ids = next; }

  /** Records the prepasses added, to append after the source records. */
  added(): string[] { return [...this.varying.added(), ...this.carriers.added(), ...this.ports.added(), ...this.thickness.added(), ...this.axes.added()]; }

  /** An already converted IFC2X3 <-> IFC4 line with the values carriers fill in place (`StructuralCarriers.after`). */
  after(line: string, withheld: ReadonlySet<number> | undefined): string {
    if (!this.carriers.rewritesAfter) return line;
    const filled = this.carriers.after(Number(/^\s*#(\d+)/.exec(line)?.[1]), line, withheld);
    if (!filled) return line;
    if (filled.loss) this.record(structuralLoss('structCauseDown', filled.loss));
    return filled.line;
  }

  /** Clear one omission once the writer has emitted a replacement property. */
  restoreOmittedValue(entity: string, attribute: string, to: string): void {
    const message = entity + '.' + attribute + ' has no slot in ' + to + '; its value is omitted';
    const entry = this.losses.get(message);
    if (entry && --entry.count === 0) this.losses.delete(message);
  }

  inspect(id: number, line: string, from: string, to: string): void {
    const type = stepRecordType(line);
    if (type === null) return;
    if (isStructuralAssignmentConversion(type, from, to) && readStepSlots(line)) {
      this.record(structuralLoss(
        'structAssign',
        'IfcRelConnectsStructuralElement is mapped to IfcRelAssignsToProduct; the relationship kind is not kept in the target file',
      ));
      return;
    }
    if (!((from === 'IFC2X3' && (to === 'IFC4' || to === 'IFC4X3')) || ((from === 'IFC4' || from === 'IFC4X3') && to === 'IFC2X3'))) return;
    // IFC4X3 is inspected only for the constant actions its slot map covers (#11571).
    const ifc4 = from === 'IFC4' || to === 'IFC4';
    if (!(type.startsWith('IFCSTRUCTURAL') || type.startsWith('IFCRELCONNECTSSTRUCTURAL') || type === 'IFCRELASSOCIATESPROFILEPROPERTIES')) return;
    const rec = readStepSlots(line);
    if (!rec) return;
    if (!ifc4 && !isConstantActionConversion(type, from, to)) return;
    if (this.deferredVarying && varyingTarget(type)) return;
    // Recorded here, where the record takes the generic path, never for one withheld or rewritten.
    const notice = this.thickness.notice(id, rec.type, rec.slots);
    if (notice) this.record(structuralLoss('structThicknessLost', notice));
    const source = getSchemaRegistryForVersion(from), target = getSchemaRegistryForVersion(to);
    const name = getCanonicalEntityName(source, rec.type);
    if (!name) return;
    const targetName = getCanonicalEntityName(target, convertEntityType(rec.type, from, to));
    const src = source.entities[name].allAttributes ?? source.entities[name].attributes;
    const meta = targetName ? target.entities[targetName] : undefined;
    if (!meta) {
      const outcome = to === 'IFC4' ? 'record remains unconverted; output does not conform to IFC4' : 'the original entity semantics cannot be retained';
      this.record(structuralLoss(
        to === 'IFC4' ? 'structInvalid' : 'structMissing',
        `${rec.type} has no representation in ${to}; ${outcome}`, { type: rec.type, schema: to },
      ));
      return;
    }
    const tgt = (meta.allAttributes ?? meta.attributes).map(a => a.name);
    const carried = this.carried.get(id);
    this.carried.delete(id);
    src.forEach((attr, i) => {
      // CONST is intrinsic to IFC2X3 linear/planar actions, not lost data.
      if (attr.name === 'PredefinedType' && withoutComments(rec.slots[i] ?? '') === '.CONST.'
        && ['IFCSTRUCTURALCURVEACTION', 'IFCSTRUCTURALSURFACEACTION', 'IFCSTRUCTURALLINEARACTION', 'IFCSTRUCTURALPLANARACTION'].includes(rec.type)) return;
      if (attr.name === 'DestabilizingLoad' && withoutComments(rec.slots[i] ?? '') === '$' && to === 'IFC2X3')
        this.record(structuralLoss('structDestabilizing', destabilizingUnknown(rec.type), { type: rec.type }));
      if (carried?.has(attr.name)) return;
      // The dropped count's own test (#10779): a comment-only slot is no value.
      if (!tgt.includes(attr.name) && holdsValue(rec.slots[i] ?? '')) {
        const effect = attr.name === 'ConditionCoordinateSystem' ? '; restraint directions in that coordinate system are not preserved' : '';
        this.record(structuralLoss(
          effect ? 'structDirections' : 'structSlot',
          `${rec.type}.${attr.name} has no slot in ${to}; its value is omitted${effect}`, { type: rec.type, attribute: attr.name, schema: to },
        ));
      }
    });
    // A tangent does not determine the local section z-axis. Do not invent one.
    if (to === 'IFC4' && tgt.includes('Axis') && !src.some(a => a.name === 'Axis') && !this.axes.axis(line))
      this.record(structuralLoss(
        'structAxis',
        `${rec.type}.Axis is required by IFC4 but unknown; output does not conform until the model's section orientation is resolved`, { type: rec.type },
      ));
  }

  /**
   * A record written as another entity from source-derived facts (`StructuralLinks`,
   * `StructuralVarying`, `StructuralCarriers`, `StructuralThickness`, each armed only for its schema pair):
   * the target record body, or `null` for a carrier record the target leaves out.
   * A body still naming a `withheld` id is refused, and then nothing is reported.
   */
  rewrite(id: number, entity: string, args: readonly string[], withheld: ReadonlySet<number> | undefined): string | null | undefined {
    // A record naming a withheld id becomes a proxy, which the reverse conversion derives nothing for.
    if (this.roundTrip && !namesWithheld(args, withheld)) this.restore(id, this.carriers.restoredFrom(id));
    // An IFC2X3 varying action that stays unconverted is no IFC4 product a 'Causes' relationship could name.
    const unconverted = this.varying.staysUnconverted(entity, args);
    const reaction = this.carriers.causeOf(entity, args, withheld) !== null;
    if (unconverted && reaction) this.record(structuralLoss('structCauseKept', CAUSED_BY_UNCONVERTED));
    const cause = unconverted ? null : this.carriers.noteCause(id, entity, args, withheld);
    const stranded = this.roundTrip ? strandedAs(entity, args, unconverted, reaction, cause) : null;
    if (stranded) this.stranded.set(id, stranded);
    const thickness = cause ? [] : this.thickness.note(id, entity, args, withheld);
    const axis = cause || thickness.length ? null : this.axes.hold(id, args, withheld);
    const held = cause ? ['CausedBy'] : axis ? ['Axis'] : thickness;
    let carried = NONE;
    if (held.length) {
      carried = new Set(held);
      this.record(cause
        ? structuralLoss(cause.restored ? 'structCauseUp' : 'structCauseMany', cause.message)
        : axis ? structuralLoss('structAxisSaved', axis) : structuralLoss('structThicknessUp', THICKNESS_WRITTEN));
      this.carried.set(id, carried);
      // The downgrade reads a held thickness back (`StructuralThickness.rewrite`); a cause only when it says so.
      if (this.roundTrip && cause?.restored !== false && (!axis || this.axes.fillWritten(id))) this.restore(id, held);
    }
    const attrs = this.links.link(entity, args);
    const rewrite = attrs ? { body: `IFCRELCONNECTSSTRUCTURALELEMENT(${attrs})`, losses: [structuralLoss('structLink', LINK)] }
      : this.ports.rewrite(id, entity, args, withheld)
        ?? this.varying.rewrite(id, entity, args, carried) ?? this.carriers.rewrite(id, entity, args, withheld)
        ?? this.thickness.rewrite(id, entity, args) ?? this.axes.rewrite(id, args, withheld) ?? this.nesting.rewrite(id, entity);
    if (rewrite?.unusableAppliedLoad) {
      if (!this.roundTrip) throw unusableAppliedLoad(id, entity);
      this.blockedActions.add(id);
    }
    if (!rewrite || (withheld && rewrite.body !== null && referencesAnyExpressId(rewrite.body, withheld))) return undefined;
    rewrite.losses.forEach((loss) => this.record(loss));
    if (this.roundTrip && rewrite.dropped?.length) this.constantDropped.set(id, rewrite.dropped);
    rewrite.restored?.forEach(([source, attributes]) => this.restore(source, attributes));
    // A rewritten record skips `inspect`, which would free this.
    this.carried.delete(id);
    return rewrite.body;
  }

  private restore(id: number, attributes: readonly string[]): void {
    if (!this.roundTrip || !attributes.length) return;
    const set = this.restored.get(id) ?? new Set<string>();
    attributes.forEach((a) => set.add(a));
    this.restored.set(id, set);
  }

  /** What `rewrite` found: per source record id, the attributes a carrier writes back on the reverse conversion, and the target type of a varying action whose CausedBy the export reports. */
  roundTripResult(): StructuralRoundTrip { return { blockedActions: this.blockedActions, restored: this.restored, stranded: this.stranded, constantDropped: this.constantDropped }; }

  /** Convert retained varying actions and return the number of records appended. */
  finishEffectiveVarying(lines: string[]): number {
    const deferred = this.deferredVarying;
    return deferred ? finishEffectiveVarying(lines, deferred.includeRelationships, (detail) => this.record(detail)) : 0;
  }

  private record(detail: ExportWarningDetail): void {
    const entry = this.losses.get(detail.message);
    if (entry) entry.count++;
    else this.losses.set(detail.message, { detail, count: 1 });
  }

  warningDetails(): ExportWarningDetail[] {
    return [...this.losses].sort(([a], [b]) => a.localeCompare(b)).map(([line, { detail, count }]) => ({
      code: detail.code,
      message: `${count} structural conversion record(s): ${line} (#9668).`,
      params: { ...detail.params, total: count },
    }));
  }

  warnings(): string[] { return this.warningDetails().map(({ message }) => message); }
}

/**
 * For an IFC2X3 <-> IFC4 conversion, the attributes of `ids` that a carrier
 * brings back on the round trip, per source record id. It runs the export's own
 * carrier decisions (`StructuralDiagnostics.rewrite`) on a throwaway instance,
 * so a carrier and what the loss report leaves out cannot disagree. Every record
 * a carrier writes back is an IfcStructural* entity; only those are read.
 * Describes an unedited full export, the only one that arms the carriers. Empty
 * for any other schema pair, and for a file the export refuses.
 */
export interface StructuralRoundTrip {
  readonly blockedActions: ReadonlySet<number>;
  readonly restored: ReadonlyMap<number, ReadonlySet<string>>;
  readonly stranded: ReadonlyMap<number, string>;
  /** Source record id -> the attributes of an IFC2X3 varying action the export writes constant and so drops (#11354). */
  readonly constantDropped: ReadonlyMap<number, readonly string[]>;
}

/** The round trip of a file the carriers do not run for. */
export const NO_ROUND_TRIP: StructuralRoundTrip = { blockedActions: new Set(), restored: new Map(), stranded: new Map(), constantDropped: new Map() };

export function structuralRoundTrip(store: SourceStore, from: string, to: string, ids: readonly number[]): StructuralRoundTrip {
  if (!conversionMode(from, to) || !ids.length) return NO_ROUND_TRIP;
  try {
    const source = new SourceRecords(store);
    const records = ids.filter((id) => source.type(id)?.startsWith('IFCSTRUCTURAL'));
    if (!records.length) return NO_ROUND_TRIP;
    const run = new StructuralDiagnostics(true);
    // Only an IFC2X3 target withholds ids.
    const withheld = to === 'IFC2X3' ? computeWithheldRefIds(store, to) : undefined;
    run.fromStore(store, from, to, source, withheld);
    // Nothing is written, so every added record may take the same id.
    run.ids = () => 0;
    for (const id of records) {
      const slots = source.slots(id);
      if (slots) run.rewrite(id, source.type(id)!, slots, withheld);
    }
    return run.roundTripResult();
  } catch (error) {
    // The schema-only preview remains available even when the carrier prepass fails.
    if (!(error instanceof Error && error.message === SHARED_CONFIGURATION)) {
      console.warn('[analyzeConversionLoss] Could not evaluate structural carriers', error);
    }
    return NO_ROUND_TRIP;
  }
}
