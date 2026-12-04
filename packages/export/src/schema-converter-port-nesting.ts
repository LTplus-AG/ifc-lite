/* SPDX-License-Identifier: MPL-2.0 */
/**
 * IfcRelConnectsPortToElement on an IFC2X3 -> IFC4 / IFC4X3 upgrade (#12560).
 *
 * IFC2X3 attaches a port to any `IfcElement` with `IfcRelConnectsPortToElement`.
 * IFC4 types `RelatedElement` as `IfcDistributionElement` and holds the same
 * link as an `IfcRelNests` (the element is the RelatingObject, the ports the
 * RelatedObjects). A connection whose element is not an
 * `IfcDistributionElement` (an `IfcBuildingElementProxy`, say) is therefore
 * invalid in IFC4, so the upgrade writes it as nesting: per such element, the
 * lowest-id connection becomes one `IfcRelNests` listing every port connected
 * to the element (in ascending connection-id order), and its other connections
 * are left out.
 * The nesting keeps that connection's OwnerHistory, Name and Description and
 * takes a GlobalId derived from the connection's; a later connection whose
 * OwnerHistory, Name or Description differ is reported as a loss. A connection to an
 * `IfcDistributionElement` stays as it is.
 *
 * A port connected more than once keeps its first connection (lowest id),
 * whatever that connection's element is: its later connections are left out.
 * Reads the source store, so only an unedited full export arms it. Twin of
 * `schema_port_nesting.rs`.
 */
import { deterministicGlobalId } from '@ifc-lite/parser';
import type { SourceRecords, StructuralRewrite } from './schema-converter-structural-source.js';
import { isSubtype, slotRef } from './schema-converter-structural-source.js';

const CONNECTS = 'IFCRELCONNECTSPORTTOELEMENT';
/** Reported once per absorbed connection whose OwnerHistory, Name or Description the nesting does not carry. Twin of `METADATA_LOST` in `schema_port_nesting.rs`. */
export const PORT_NESTING_METADATA_LOST = 'IfcRelConnectsPortToElement OwnerHistory, Name or Description differing from the element\'s first connection is not carried by its IfcRelNests';

/** The upgrade targets this covers: IFC4 and IFC4X3 share the typing. */
export const portNestingApply = (from: string, to: string): boolean => from === 'IFC2X3' && (to === 'IFC4' || to === 'IFC4X3');

export class PortNesting {
  /** Lead connection id -> the nesting body it is written as. */
  private readonly nests = new Map<number, { body: string; lost: number }>();
  /** Connection ids the nesting of their element absorbs. */
  private readonly consumed = new Set<number>();

  fromStore(source: SourceRecords, from: string, to: string): void {
    if (!portNestingApply(from, to)) return;
    const taken = new Set<number>();
    const groups = new Map<number, { lead: readonly string[]; leadId: number; ports: number[]; ids: number[]; lost: number }>();
    for (const id of [...source.ids(CONNECTS)].sort((a, b) => a - b)) {
      const args = source.slots(id);
      if (args?.length !== 6) continue;
      const port = slotRef(args[4]);
      const element = slotRef(args[5]);
      if (port === null || element === null) continue;
      const type = source.type(element);
      // An element of unknown type or a non-port is left alone and claims nothing.
      if (!type || !isSubtype('IFC2X3', type, 'IfcElement') || !isSubtype('IFC2X3', source.type(port), 'IfcPort')) continue;
      // A port has one host: a later connection of a claimed port is dropped, whatever its element is.
      if (taken.has(port)) { this.consumed.add(id); continue; }
      taken.add(port);
      // A distribution element's connection stays as it is, but it still claims its port.
      if (isSubtype('IFC2X3', type, 'IfcDistributionElement')) continue;
      const group = groups.get(element);
      if (group) {
        group.ports.push(port);
        group.ids.push(id);
        if ([1, 2, 3].some((slot) => args[slot].trim() !== group.lead[slot].trim())) group.lost++;
      } else groups.set(element, { lead: args, leadId: id, ports: [port], ids: [id], lost: 0 });
    }
    for (const [element, { lead, leadId, ports, ids, lost }] of groups) {
      const guid = deterministicGlobalId(`ifc2x3-port-nest:${lead[0].trim()}`);
        const body = `IFCRELNESTS('${guid}',${lead[1]},${lead[2]},${lead[3]},#${element},(${ports.map((p) => `#${p}`).join(',')}))`;
      this.nests.set(leadId, { body, lost });
      ids.slice(1).forEach((id) => this.consumed.add(id));
    }
  }

  /** The nesting body a lead connection is written as, `null` for a connection it absorbs, undefined otherwise. */
  rewrite(id: number, entity: string): StructuralRewrite | undefined {
    if (entity !== CONNECTS) return undefined;
    const nest = this.nests.get(id);
    if (nest) return { body: nest.body, losses: Array<string>(nest.lost).fill(PORT_NESTING_METADATA_LOST) };
    return this.consumed.has(id) ? { body: null, losses: [] } : undefined;
  }
}
