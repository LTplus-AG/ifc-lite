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
 * One naming an element that is nested is compared with that nesting's lead
 * like any absorbed connection, so a Name it alone carries is reported too,
 * whether it names the claiming element or another.
 * Reads the source store, so only an unedited full export arms it. Twin of
 * `schema_port_nesting.rs`.
 */
import { structuralLoss, type ExportWarningDetail } from './export-warning-details.js';
import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { deterministicGlobalId } from '@ifc-lite/parser';
import type { SourceRecords, StructuralRewrite } from './schema-converter-structural-source.js';
import { isSubtype, slotRef } from './schema-converter-structural-source.js';
import { skipStepTrivia } from './step-slot-grammar.js';

const CONNECTS = 'IFCRELCONNECTSPORTTOELEMENT';
/** Reported once per absorbed connection whose OwnerHistory, Name or Description the nesting does not carry. Twin of `METADATA_LOST` in `schema_port_nesting.rs`. */
export const PORT_NESTING_METADATA_LOST = 'IfcRelConnectsPortToElement OwnerHistory, Name or Description differing from the element\'s first connection is not carried by its IfcRelNests';

/** A slot's value with STEP whitespace and comments removed outside string literals, so `$` with a comment after it and a bare `$` compare equal. */
function slotValue(token: string): string {
  let out = '';
  for (let i = 0; i < token.length;) {
    const at = skipStepTrivia(token, i);
    if (at < 0) return token.trim(); // an unterminated comment: nothing to normalise
    if (at >= token.length) break;
    if (token[at] === "'") {
      const end = stepStringLiteralEnd(token, at);
      if (end < 0) return token.trim();
      out += token.slice(at, end);
      i = end;
    } else {
      out += token[at];
      i = at + 1;
    }
  }
  return out;
}

/** Whether `args` carries different OwnerHistory, Name or Description than `lead`. */
const metadataDiffers = (args: readonly string[], lead: readonly string[]): boolean => [1, 2, 3].some((slot) => slotValue(args[slot]) !== slotValue(lead[slot]));

/** The upgrade targets this covers: IFC4 and IFC4X3 share the typing. */
const portNestingApply = (from: string, to: string): boolean => from === 'IFC2X3' && (to === 'IFC4' || to === 'IFC4X3');

export class PortNesting {
  /** Lead connection id -> the nesting body it is written as. */
  private readonly nests = new Map<number, { body: string; lost: number }>();
  /** Connection ids the nesting of their element absorbs. */
  private readonly consumed = new Set<number>();

  fromStore(source: SourceRecords, from: string, to: string): void {
    if (!portNestingApply(from, to)) return;
    const taken = new Map<number, number>(); // port -> the element of the connection that claimed it
    const groups = new Map<number, { lead: readonly string[]; leadId: number; ports: number[]; ids: number[]; lost: number }>();
    // Connections dropped because their port was already claimed, with the element they named.
    const dropped: Array<{ element: number; args: readonly string[] }> = [];
    for (const id of [...source.ids(CONNECTS)].sort((a, b) => a - b)) {
      const args = source.relationshipSlots(id);
      if (args?.length !== 6) continue;
      const port = slotRef(args[4]);
      const element = slotRef(args[5]);
      if (port === null || element === null) continue;
      const type = source.type(element);
      // An element of unknown type or a non-port is left alone and claims nothing.
      if (!type || !isSubtype('IFC2X3', type, 'IfcElement') || !isSubtype('IFC2X3', source.type(port), 'IfcPort')) continue;
      // A port has one host: a later connection of a claimed port is dropped, whatever its element is.
      if (taken.has(port)) {
        this.consumed.add(id);
        // Whatever host claimed the port, this connection is a connection of ITS element: compared once the groups are known.
        dropped.push({ element, args });
        continue;
      }
      taken.set(port, element);
      // A distribution element's connection stays as it is, but it still claims its port.
      if (isSubtype('IFC2X3', type, 'IfcDistributionElement')) continue;
      const group = groups.get(element);
      if (group) {
        group.ports.push(port);
        group.ids.push(id);
        if (metadataDiffers(args, group.lead)) group.lost++;
      } else groups.set(element, { lead: args, leadId: id, ports: [port], ids: [id], lost: 0 });
    }
    // A dropped connection of a nested element loses whatever it carries that the element's nesting does not,
    // on the element's own host or another's.
    for (const { element, args } of dropped) {
      const group = groups.get(element);
      if (group && metadataDiffers(args, group.lead)) group.lost++;
    }
    for (const [element, { lead, leadId, ports, ids, lost }] of groups) {
      const guid = deterministicGlobalId(`ifc2x3-port-nest:${slotValue(lead[0])}`);
      const body = `IFCRELNESTS('${guid}',${lead[1]},${lead[2]},${lead[3]},#${element},(${ports.map((p) => `#${p}`).join(',')}))`;
      this.nests.set(leadId, { body, lost });
      ids.slice(1).forEach((id) => this.consumed.add(id));
    }
  }

  /** The nesting body a lead connection is written as, `null` for a connection it absorbs, undefined otherwise. */
  rewrite(id: number, entity: string): StructuralRewrite | undefined {
    if (entity !== CONNECTS) return undefined;
    const nest = this.nests.get(id);
    if (nest) return { body: nest.body, losses: Array<ExportWarningDetail>(nest.lost).fill(structuralLoss('structPorts', PORT_NESTING_METADATA_LOST)) };
    return this.consumed.has(id) ? { body: null, losses: [] } : undefined;
  }
}
