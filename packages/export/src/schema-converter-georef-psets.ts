/* SPDX-License-Identifier: MPL-2.0 */
/**
 * IfcProjectedCRS + IfcMapConversion -> `ePSet_ProjectedCRS` + `ePSet_MapConversion` (#12564).
 * IFC2X3 has neither entity, and neither is an IfcRoot subtype, so a downgrade used to
 * refuse the whole file. buildingSMART's IFC2X3 georeferencing convention carries the same
 * data in two property sets on IfcProject, which `georef-epset.ts` in the parser reads.
 * This prepass reads the records from the source, withholds them from the target
 * (`omits`) and writes the property sets (`added`). It arms only for a source holding one
 * IfcProjectedCRS, at most one IfcMapConversion(Scaled) that names it, and nothing else
 * naming either record, so no `#N` is left dangling and no second georeference is
 * left for the reader to choose between; any other file still refuses as before.
 * Types come from the source, so only an unedited full export arms it. Twin of Rust
 * `schema_georef_psets.rs`.
 */
import { deterministicGlobalId } from '@ifc-lite/parser';
import { attrNameTable, type IfcSchemaVersion } from './schema-converter.js';
import { bareMeasure, slotRef, slotUnset, stepString, type SourceRecords } from './schema-converter-structural-source.js';
import { withoutComments } from './step-comment-skip.js';

const CRS = 'IFCPROJECTEDCRS';
const CONVERSIONS = ['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED'] as const;
const ifc4Like = (s: string) => s === 'IFC4' || s === 'IFC4X3';

/** Whether a conversion between the schemas can write the georeference as property sets. */
export const georefPsetsApply = (from: string, to: string): boolean => to === 'IFC2X3' && ifc4Like(from);

/** The source types this carries; the loss preview uses them to leave a carried record out. */
export const GEOREF_PSET_SOURCE_TYPES: ReadonlySet<string> = new Set([CRS, ...CONVERSIONS]);

/** The lengths of an IfcMapConversion; every other number on it is an IfcReal. */
const LENGTHS = new Set(['Eastings', 'Northings', 'OrthogonalHeight']);

interface Property { name: string; value: string }
interface PropertySetDraft { name: string; properties: Property[]; source: number }

const enumName = (token: string | undefined): string | null => /^\.([A-Z0-9_]+)\.$/i.exec(withoutComments(token ?? ''))?.[1]?.toUpperCase() ?? null;
const literal = (inner: string): string => `'${inner}'`;

/**
 * The `MapUnit` label the parser reads (`map-unit-label.ts`) for a length unit record:
 * an SI unit as its prefix and name (`MILLIMETRE`), a conversion based unit as its Name.
 * Null for any other record, so the file stays refused instead of changing its map unit.
 */
function unitLabel(source: SourceRecords, ref: number): string | null {
  const slots = source.slots(ref);
  if (!slots || slots.length !== 4 || enumName(slots[1]) !== 'LENGTHUNIT') return null;
  const type = source.type(ref);
  if (type === 'IFCSIUNIT') {
    const prefix = slotUnset(slots[2]) ? '' : enumName(slots[2]);
    return prefix !== null && enumName(slots[3]) === 'METRE' ? literal(`${prefix}METRE`) : null;
  }
  const name = type === 'IFCCONVERSIONBASEDUNIT' ? stepString(slots[2]) : null;
  return name ? literal(name) : null;
}

export class GeorefPsets {
  /** The express-id allocator for the records `added` writes. */
  ids: () => number = () => { throw new Error('GeorefPsets.ids is not set'); };
  private omitted = new Set<number>();
  private sets: PropertySetDraft[] = [];
  private host = 0;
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
    const [crs] = crsIds;
    const names = (type: string) => attrNameTable(from as IfcSchemaVersion)?.get(type);
    const sets: PropertySetDraft[] = [];
    const read = (id: number, type: string, set: string): PropertySetDraft | null => {
      const attributes = names(type), slots = source.slots(id);
      return attributes && slots?.length === attributes.length ? { name: set, properties: [], source: id } : null;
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
    sets.push(crsSet);

    const [conversion] = conversions;
    const type = conversion === undefined ? undefined : source.type(conversion)!;
    if (conversion !== undefined && type !== undefined) {
      const set = read(conversion, type, type === 'IFCMAPCONVERSION' ? 'ePSet_MapConversion' : 'ePSet_MapConversionScaled');
      if (!set) return;
      const slots = source.slots(conversion)!;
      // SourceCRS (the model's own context) and TargetCRS (the IfcProjectedCRS) are the property set's host and its pair.
      if (slotRef(slots[1]) !== crs) return;
      for (const [i, name] of names(type)!.entries()) {
        if (i < 2 || slotUnset(slots[i])) continue;
        const measure = LENGTHS.has(name) ? 'IFCLENGTHMEASURE' : 'IFCREAL';
        const number = bareMeasure(slots[i], measure);
        if (number === null) return;
        set.properties.push({ name, value: `${measure}(${number})` });
      }
      sets.push(set);
    }

    // Nothing else may name them: the conversion names the CRS once, and nothing names the conversion.
    const targets = new Set([crs, ...conversions]);
    const named = source.referrers(targets);
    if ((named.get(crs) ?? 0) !== conversions.length || conversions.some((id) => (named.get(id) ?? 0) !== 0)) return;

    const ownerSlot = source.slots(hosts[0])?.[1];
    if (ownerSlot === undefined || !(slotUnset(ownerSlot) || slotRef(ownerSlot) !== null)) return;
    this.host = hosts[0];
    this.owner = slotUnset(ownerSlot) ? '$' : `#${slotRef(ownerSlot)}`;
    this.sets = sets.filter((set) => set.properties.length > 0);
    this.omitted = targets;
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
      // Seeds name the source record, so a re-export of the same file writes the same GlobalIds.
      const seed = `ifc2x3-georef:${set.name}:#${set.source}`;
      const pset = this.ids();
      lines.push(`#${pset}=IFCPROPERTYSET('${deterministicGlobalId(seed)}',${this.owner},${literal(set.name)},$,(${refs.join(',')}));`);
      lines.push(`#${this.ids()}=IFCRELDEFINESBYPROPERTIES('${deterministicGlobalId(`${seed}:rel`)}',${this.owner},$,$,(#${this.host}),#${pset});`);
    }
    return (this.written = lines);
  }

  warnings(): string[] {
    if (this.sets.length === 0) return [];
    const names = this.sets.map((set) => set.name).join(' and ');
    return [`${this.omitted.size} IfcProjectedCRS/IfcMapConversion record(s) are written as the ${names} propert${this.sets.length === 1 ? 'y set' : 'y sets'} of IfcProject #${this.host}: IFC2X3 has neither entity (#12564).`];
  }
}
