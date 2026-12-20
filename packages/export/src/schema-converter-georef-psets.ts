/* SPDX-License-Identifier: MPL-2.0 */
/**
 * IfcProjectedCRS + IfcMapConversion -> `ePSet_ProjectedCRS` + `ePSet_MapConversion` (#12564).
 * IFC2X3 has neither entity, and neither is an IfcRoot subtype, so a downgrade used to
 * refuse the whole file. buildingSMART's IFC2X3 georeferencing convention carries the same
 * data in two property sets on IfcProject, which `georef-epset.ts` in the parser reads.
 * This prepass reads the records from the source, withholds them from the target
 * (`omits`) and writes the property sets (`added`). It arms only for a source holding one
 * IfcProjectedCRS, at most one IfcMapConversion(Scaled) that names it from the project's
 * sole 3D context (the property sets georeference the whole project), and nothing else
 * naming either record, so no `#N` is left dangling and no second georeference is
 * left for the reader to choose between, and no georeferencing property set of any name the
 * reader reads, on any object; any other file still refuses as before.
 * Types come from the source, so only an unedited full export arms it. Twin of Rust
 * `schema_georef_psets.rs`.
 */
import { decodeStepStringLiteral } from '@ifc-lite/encoding';
import { CONVERSION_BASED_UNIT_FACTORS, SI_PREFIX_MULTIPLIERS, deterministicGlobalId, georefPsetKey, inferMapUnitScaleFromLabel } from '@ifc-lite/parser';
import { attrNameTable, type IfcSchemaVersion } from './schema-converter.js';
import { bareMeasure, slotRef, slotUnset, stepString, type SourceRecords } from './schema-converter-structural-source.js';
import { listItems } from './schema-converter-structural-axes.js';
import { withoutComments } from './step-comment-skip.js';

const CRS = 'IFCPROJECTEDCRS';
const CONVERSIONS = ['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED'] as const;
const ifc4Like = (s: string) => s === 'IFC4' || s === 'IFC4X3';

/** Whether a conversion between the schemas can write the georeference as property sets. */
const georefPsetsApply = (from: string, to: string): boolean => to === 'IFC2X3' && ifc4Like(from);

/** The source types this carries; the loss preview uses them to leave a carried record out. */
const GEOREF_PSET_SOURCE_TYPES: ReadonlySet<string> = new Set([CRS, ...CONVERSIONS]);

/** The lengths of an IfcMapConversion; every other number on it is an IfcReal. */
const LENGTHS = new Set(['Eastings', 'Northings', 'OrthogonalHeight']);

interface Property { name: string; value: string }
interface PropertySetDraft { name: string; properties: Property[] }

const enumName = (token: string | undefined): string | null => /^\.([A-Z0-9_]+)\.$/i.exec(withoutComments(token ?? ''))?.[1]?.toUpperCase() ?? null;
const literal = (inner: string): string => `'${inner}'`;

/** The metres one unit of the `IfcMeasureWithUnit` a conversion based unit gives as its ConversionFactor makes, or null when it is not a length in a (prefixed) SI metre. */
function conversionScale(source: SourceRecords, token: string | undefined): number | null {
  const measureId = slotRef(token);
  if (measureId === null || source.type(measureId) !== 'IFCMEASUREWITHUNIT') return null;
  const measure = source.slots(measureId);
  const unitId = measure?.length === 2 ? slotRef(measure[1]) : null;
  const unit = unitId === null ? undefined : source.slots(unitId);
  if (!measure || !unit || unit.length !== 4 || source.type(unitId) !== 'IFCSIUNIT' || enumName(unit[1]) !== 'LENGTHUNIT' || enumName(unit[3]) !== 'METRE') return null;
  const prefix = slotUnset(unit[2]) ? 1 : SI_PREFIX_MULTIPLIERS[enumName(unit[2]) ?? ''];
  // Only the value is read here, so comments and line breaks in the slot are
  // read as trivia, as Rust `bare_measure` reads them (#14048).
  const factor = withoutComments(measure[0]).replace(/[\r\n]+/g, ' ');
  const value = bareMeasure(factor, 'IFCLENGTHMEASURE') ?? bareMeasure(factor, 'IFCPOSITIVELENGTHMEASURE');
  const scale = prefix === undefined || value === null ? null : Number(value) * prefix;
  return scale !== null && Number.isFinite(scale) && scale > 0 ? scale : null;
}

/**
 * The `MapUnit` label the parser reads (`map-unit-label.ts`) for a length unit record:
 * an SI unit as its prefix and name (`MILLIMETRE`), a conversion based unit as its Name.
 * A conversion based unit's Name is carried only when the readers' label table gives
 * it the very scale its ConversionFactor does: a name the table lacks (`SITE_FOOT`)
 * would be read as the project length unit, and the model placed at the wrong scale.
 * Null for any other record, so the file stays refused instead of changing its map unit.
 */
function unitLabel(source: SourceRecords, ref: number): string | null {
  const slots = source.slots(ref);
  if (!slots || slots.length !== 4 || enumName(slots[1]) !== 'LENGTHUNIT') return null;
  const type = source.type(ref);
  if (type === 'IFCSIUNIT') {
    const prefix = slotUnset(slots[2]) ? '' : enumName(slots[2]);
    if (prefix === null || (prefix !== '' && !Object.hasOwn(SI_PREFIX_MULTIPLIERS, prefix))) return null;
    return enumName(slots[3]) === 'METRE' ? literal(`${prefix}METRE`) : null;
  }
  const name = type === 'IFCCONVERSIONBASEDUNIT' ? stepString(slots[2]) : null;
  const label = name ? inferMapUnitScaleFromLabel(decodeStepStringLiteral(name)) : undefined;
  const factor = label === undefined ? null : conversionScale(source, slots[3]);
  return name && label !== undefined && factor !== null && Math.abs(label - factor) <= 1e-9 * Math.abs(label) ? literal(name) : null;
}

/** Whether `ref` is a readable length unit (`IfcSIUnit` in metres, or `IfcConversionBasedUnit` with a known imperial name or positive metre factor). */
function readableLengthUnit(source: SourceRecords, ref: number): boolean {
  const slots = source.slots(ref);
  if (!slots || slots.length !== 4 || enumName(slots[1]) !== 'LENGTHUNIT') return false;
  const type = source.type(ref);
  if (type === 'IFCSIUNIT') {
    const prefix = slotUnset(slots[2]) ? '' : enumName(slots[2]);
    return prefix !== null && (prefix === '' || Object.hasOwn(SI_PREFIX_MULTIPLIERS, prefix)) && enumName(slots[3]) === 'METRE';
  }
  if (type !== 'IFCCONVERSIONBASEDUNIT') return false;
  const name = stepString(slots[2]);
  if (name !== null && Object.hasOwn(CONVERSION_BASED_UNIT_FACTORS, decodeStepStringLiteral(name).toUpperCase())) return true;
  return conversionScale(source, slots[3]) !== null;
}

/** Whether `IfcProject` `host` declares one readable project length unit in `UnitsInContext` (attr 8). */
function hasReadableProjectLengthUnit(source: SourceRecords, host: number): boolean {
  const assignId = slotRef(source.slots(host)?.[8]);
  if (assignId === null || source.type(assignId) !== 'IFCUNITASSIGNMENT') return false;
  const assignSlots = source.slots(assignId);
  const items = assignSlots?.length === 1 ? listItems(assignSlots[0]) : null;
  if (!items || items.length === 0) return false;
  const lengthUnits = new Set<number>();
  for (const item of items) {
    const id = slotRef(item);
    if (id === null) continue;
    const slots = source.slots(id);
    if (!slots || enumName(slots[1]) !== 'LENGTHUNIT') continue;
    if (!readableLengthUnit(source, id)) return false;
    lengthUnits.add(id);
  }
  return lengthUnits.size === 1;
}

/** Whether a CoordinateSpaceDimension token is the STEP integer 3, in any spelling (`3`, `+3`, `03`). */
const isThree = (token: string | undefined): boolean => {
  const value = withoutComments(token ?? '').trim();
  return /^[+-]?\d+$/.test(value) && Number(value) === 3;
};

/**
 * Whether `context` is the one 3D IfcGeometricRepresentationContext IfcProject `host` lists.
 * The IFC2X3 property set georeferences the whole project, which is that context's
 * georeference only when no other 3D context stands beside it.
 */
function soleModelContext(source: SourceRecords, host: number, context: number | null): boolean {
  // RepresentationContexts is a SET: a context listed twice is still one.
  const models = new Set((listItems(source.slots(host)?.[7]) ?? []).map((item) => slotRef(item)).filter((id): id is number =>
    id !== null && source.type(id) === 'IFCGEOMETRICREPRESENTATIONCONTEXT' && isThree(source.slots(id)?.[2])));
  return models.size === 1 && context !== null && models.has(context);
}

export class GeorefPsets {
  /** The express-id allocator for the records `added` writes. */
  ids: () => number = () => { throw new Error('GeorefPsets.ids is not set'); };
  private omitted = new Set<number>();
  private sets: PropertySetDraft[] = [];
  private host = 0;
  /** The IfcProject's GlobalId: what the written GlobalIds are derived from. */
  private hostGuid = '';
  private owner = '$';
  private written: string[] | undefined;

  /** The source records this writes as property sets. */
  get carried(): ReadonlySet<number> { return this.omitted; }

  /** The prepass for an IFC4 or IFC4X3 -> IFC2X3 export; the caller arms it only for an unedited full export. */
  fromSource(source: SourceRecords, from: string, to: string): void {
    if (!georefPsetsApply(from, to)) return;
    const crsIds = source.ids(CRS);
    const conversions = CONVERSIONS.flatMap((type) => source.ids(type));
    const hosts = source.ids('IFCPROJECT');
    if (crsIds.length !== 1 || conversions.length > 1 || hosts.length === 0) return;
    if (!hasReadableProjectLengthUnit(source, hosts[0])) return;
    const hostGuid = stepString(source.slots(hosts[0])?.[0]);
    if (hostGuid === null) return;
    const [crs] = crsIds;
    const names = (type: string) => attrNameTable(from as IfcSchemaVersion)?.get(type);
    const sets: PropertySetDraft[] = [];
    const read = (id: number, type: string, set: string): PropertySetDraft | null => {
      const attributes = names(type), slots = source.slots(id);
      return attributes && slots?.length === attributes.length ? { name: set, properties: [] } : null;
    };

    const crsSet = read(crs, CRS, 'ePSet_ProjectedCRS');
    if (!crsSet) return;
    const crsSlots = source.slots(crs)!;
    for (const [i, name] of names(CRS)!.entries()) {
      const token = crsSlots[i];
      if (slotUnset(token)) continue;
      if (name === 'MapUnit') {
        const label = unitLabel(source, slotRef(token) ?? -1);
        if (label === null) return;
        crsSet.properties.push({ name, value: `IFCLABEL(${label})` });
        continue;
      }
      const text = stepString(token);
      if (text === null) return;
      crsSet.properties.push({ name, value: `${name === 'Description' ? 'IFCTEXT' : 'IFCLABEL'}(${literal(text)})` });
    }
    if (crsSet.properties.length === 0) return;
    sets.push(crsSet);

    const [conversion] = conversions;
    const type = conversion === undefined ? undefined : source.type(conversion)!;
    if (conversion !== undefined && type !== undefined) {
      const set = read(conversion, type, type === 'IFCMAPCONVERSION' ? 'ePSet_MapConversion' : 'ePSet_MapConversionScaled');
      if (!set) return;
      const slots = source.slots(conversion)!;
      // SourceCRS (the model's own context) and TargetCRS (the IfcProjectedCRS) are the property set's host and its pair.
      if (slotRef(slots[1]) !== crs || !soleModelContext(source, hosts[0], slotRef(slots[0]))) return;
      for (const [i, name] of names(type)!.entries()) {
        if (i < 2 || slotUnset(slots[i])) continue;
        const measure = LENGTHS.has(name) ? 'IFCLENGTHMEASURE' : 'IFCREAL';
        const number = bareMeasure(slots[i], measure);
        if (number === null) return;
        set.properties.push({ name, value: `${measure}(${number})` });
      }
      if (set.properties.length === 0) return;
      sets.push(set);
    }

    // Nothing else may name them: the conversion names the CRS once, and nothing names the conversion.
    const targets = new Set([crs, ...conversions]);
    const named = source.referrers(targets);
    if ((named.get(crs) ?? 0) !== conversions.length || conversions.some((id) => (named.get(id) ?? 0) !== 0)) return;
    if (this.hasGeorefSet(source)) return;

    const ownerSlot = source.slots(hosts[0])?.[1];
    if (ownerSlot === undefined || !(slotUnset(ownerSlot) || slotRef(ownerSlot) !== null)) return;
    this.host = hosts[0];
    this.hostGuid = hostGuid;
    this.owner = slotUnset(ownerSlot) ? '$' : `#${slotRef(ownerSlot)}`;
    this.sets = sets;
    this.omitted = targets;
  }

  /**
   * Whether the source already has a georeferencing property set, of any name the readers read, on any
   * object or on none: the readers keep the first set of each name anywhere in the file, by its decoded
   * name, and pair the sets they find, so one more would leave them the older or a pair the source never
   * stated.
   */
  private hasGeorefSet(source: SourceRecords): boolean {
    return source.ids('IFCPROPERTYSET').some((set) => {
      const name = stepString(source.slots(set)?.[2]);
      return name !== null && georefPsetKey(decodeStepStringLiteral(name)) !== undefined;
    });
  }

  /** Whether the source `line` is a record this writes as property sets, so the converter leaves it out. */
  omits(line: string): boolean {
    return this.omitted.size > 0 && this.omitted.has(Number(/^\s*#(\d+)/.exec(line)?.[1]));
  }

  /** The property sets, their properties and the IfcRelDefinesByProperties naming the IfcProject. */
  added(): string[] {
    if (this.written) return this.written;
    const lines: string[] = [];
    for (const set of this.sets) {
      const refs = set.properties.map((property) => {
        const id = this.ids();
        lines.push(`#${id}=IFCPROPERTYSINGLEVALUE(${literal(property.name)},$,${property.value},$);`);
        return `#${id}`;
      });
      // Seeds name the IfcProject (the records carried have no GlobalId of their own, and an express id says nothing across files), so a re-export of the same project writes the same GlobalIds and another project writes others.
      const seed = `ifc2x3-georef:${set.name}:${this.hostGuid}`;
      const pset = this.ids();
      lines.push(`#${pset}=IFCPROPERTYSET('${deterministicGlobalId(seed)}',${this.owner},${literal(set.name)},$,(${refs.join(',')}));`);
      lines.push(`#${this.ids()}=IFCRELDEFINESBYPROPERTIES('${deterministicGlobalId(`${seed}:rel`)}',${this.owner},$,$,(#${this.host}),#${pset});`);
    }
    return (this.written = lines);
  }

  warnings(): string[] {
    if (this.sets.length === 0) return [];
    const names = this.sets.map((set) => set.name).join(' and ');
    const base = `${this.omitted.size} IfcProjectedCRS/IfcMapConversion record(s) are written as the ${names} propert${this.sets.length === 1 ? 'y set' : 'y sets'} of IfcProject #${this.host}: IFC2X3 has neither entity (#12564).`;
    return [base];
  }
}

/** #12564: drops from the loss preview's `typed` entries the CRS and map conversion records the export writes as property sets, and an entry left empty; the schema-only preview stands if the prepass fails. */
export function omitCarriedGeoref(typed: [string, readonly number[], unknown][], records: SourceRecords, from: string, to: string): void {
  const georef = new GeorefPsets();
  try {
    georef.fromSource(records, from, to);
  } catch (error) {
    console.warn('[analyzeConversionLoss] Could not evaluate the georeference property sets', error);
    return;
  }
  if (georef.carried.size === 0) return;
  const kept = typed
    .map(([sourceType, ids, info]): [string, readonly number[], unknown] => [sourceType, GEOREF_PSET_SOURCE_TYPES.has(sourceType) ? ids.filter((id) => !georef.carried.has(id)) : ids, info])
    .filter(([, ids]) => ids.length > 0);
  typed.splice(0, typed.length, ...kept);
}
