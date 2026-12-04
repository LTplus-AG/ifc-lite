/* SPDX-License-Identifier: MPL-2.0 */
/**
 * IfcDistributionPort -> its element on an IFC4 -> IFC2X3 downgrade.
 *
 * IFC4 attaches a port to its element with `IfcRelNests` (the element is the
 * RelatingObject, the ports the RelatedObjects) and keeps
 * `IfcRelConnectsPortToElement` only as a deprecated alternative. IFC2X3 has
 * no nesting for ports: `IfcPort.ContainedIn` is `INVERSE ... IfcRelConnectsPortToElement
 * FOR RelatingPort` with cardinality `[1:1]`, so a port reached only by an
 * `IfcRelNests` is invalid there. The downgrade keeps the `IfcRelNests`
 * record (IFC2X3 has the entity) and adds one `IfcRelConnectsPortToElement`
 * per nested port, with a GlobalId derived from the nesting and the port.
 *
 * A port is linked once: a port the source already connects with an
 * `IfcRelConnectsPortToElement`, or nests under more than one element, keeps
 * what it has (the first nesting, by record id, wins). The element must be an
 * `IfcElement` in IFC4 and keep an `IfcElement` type in IFC2X3, the type
 * `RelatedElement` takes there; a port nested under a type object, a host the
 * downgrade writes as an `IFCPROXY` (`IfcSurfaceFeature`) or any other host is
 * left alone. Reads the source records, so only an unedited full export arms
 * it. Twin of `schema_port_links.rs`.
 */
import { deterministicGlobalId } from '@ifc-lite/parser';
import { listItems } from './schema-converter-structural-axes.js';
import { conversionMode, isSubtype, namesWithheld, slotRef, type SourceRecords } from './schema-converter-structural-source.js';
import { becomes } from './schema-converter-structural-links.js';

const NESTS = 'IFCRELNESTS';
const CONNECTS = 'IFCRELCONNECTSPORTTOELEMENT';

export class PortLinks {
  /** The exporter's express-id allocator, shared with every other record it appends. */
  ids: (() => number) | null = null;
  /** Nesting record id -> the ports it nests that get a connection, in order, and the element. */
  private readonly plan = new Map<number, { element: number; ports: number[] }>();
  private readonly pending: string[] = [];

  fromStore(source: SourceRecords, from: string, to: string): void {
    if (conversionMode(from, to) !== 'downgrade') return;
    const taken = new Set<number>();
    for (const id of source.ids(CONNECTS)) {
      const port = slotRef(source.slots(id)?.[4]);
      if (port !== null) taken.add(port);
    }
    for (const id of [...source.ids(NESTS)].sort((a, b) => a - b)) {
      const args = source.slots(id);
      if (args?.length !== 6) continue;
      const element = slotRef(args[4]);
      const host = source.type(element);
      if (element === null || !isSubtype('IFC4', host, 'IfcElement') || !becomes(host, 'IfcElement')) continue;
      const related = listItems(args[5])?.map(slotRef);
      if (!related) continue;
      const ports: number[] = [];
      for (const port of related) {
        if (port === null || taken.has(port) || !isSubtype('IFC4', source.type(port), 'IfcPort')) continue;
        taken.add(port);
        ports.push(port);
      }
      if (ports.length) this.plan.set(id, { element, ports });
    }
  }

  /** Queue the connections for the nesting record `id` unless it names a withheld id. */
  note(id: number, entity: string, args: readonly string[], withheld: ReadonlySet<number> | undefined): void {
    const planned = entity === NESTS ? this.plan.get(id) : undefined;
    if (!planned || !this.ids || namesWithheld(args, withheld)) return;
    for (const port of planned.ports) {
      const guid = deterministicGlobalId(`ifc4-port-nest:${args[0].trim()}:#${port}`);
      this.pending.push(`#${this.ids()}=${CONNECTS}('${guid}',${args[1]},$,$,#${port},#${planned.element});`);
    }
  }

  /** Records queued so far, to append after the source records. */
  added(): string[] { return this.pending.splice(0); }
}
