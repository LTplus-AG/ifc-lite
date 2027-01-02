/* SPDX-License-Identifier: MPL-2.0 */
/**
 * IfcDistributionPort -> its element on an IFC4 -> IFC2X3 downgrade.
 *
 * IFC4 attaches a port to its element with `IfcRelNests` (the element is the
 * RelatingObject, the ports the RelatedObjects) and keeps
 * `IfcRelConnectsPortToElement` only as a deprecated alternative. IFC2X3 has
 * no nesting for ports: `IfcPort.ContainedIn` is `INVERSE ... IfcRelConnectsPortToElement
 * FOR RelatingPort` with cardinality `[1:1]`, and IFC2X3 `IfcRelNests.WR1`
 * requires every related object to share `TYPEOF` with the relating object.
 * The downgrade therefore adds one `IfcRelConnectsPortToElement` per port
 * nested under an eligible element (with a GlobalId derived from the
 * trivia-stripped nesting GlobalId and the port), removes all port members from
 * that `IfcRelNests` (preserving any remaining IFC2X3-valid members and STEP
 * trivia), and omits the `IfcRelNests` completely when no members remain.
 *
 * A port is linked once: a port the source already connects with a surviving
 * `IfcRelConnectsPortToElement`, or nests under more than one eligible
 * element, keeps its first connection (the first eligible nesting, by record
 * id, wins), and is still pruned from element-hosted `IfcRelNests` so no
 * `IfcRelNests.WR1` violation remains. Source connections and nestings that
 * name a withheld id (and so become `IFCPROXY` / are refused for rewrite) do
 * not reserve ports. The element must be an `IfcElement` in IFC4 and keep an
 * `IfcElement` type in IFC2X3, the type `RelatedElement` takes there; a port
 * nested under a type object (no eligible `IfcElement` host), a host the
 * downgrade writes as an `IFCPROXY` (`IfcSurfaceFeature`), or any other
 * non-element host gets no connection and its `IfcRelNests` stays unchanged.
 * Reads the source records, so only an unedited full export arms it. Twin of
 * `schema_port_links.rs`.
 */
import { structuralLoss } from './export-warning-details.js';
import { deterministicGlobalId } from '@ifc-lite/parser';
import { splitTopLevelStepArguments } from './step-argument-parser.js';
import { holdsValue, withoutComments } from './step-comment-skip.js';
import { frameArgs, stepRecordFrame } from './step-record-frame.js';
import { skipStepTrivia } from './step-slot-grammar.js';
import { conversionMode, isSubtype, namesWithheld, slotRef, type SourceRecords, type StructuralRewrite } from './schema-converter-structural-source.js';
import { becomes } from './schema-converter-structural-links.js';

const NESTS = 'IFCRELNESTS';
const CONNECTS = 'IFCRELCONNECTSPORTTOELEMENT';
const ENVELOPE = '#0=IFCDIRECTION';
const METADATA_LOST = 'IfcRelNests OwnerHistory, Name or Description is omitted because no replacement IfcRelConnectsPortToElement is written';

function splitRelatedList(token: string): { leading: string; items: readonly string[]; trailing: string } | null {
  const start = skipStepTrivia(token, 0);
  if (start < 0 || token[start] !== '(') return null;
  const wrapped = `${ENVELOPE}${token};`;
  const frame = stepRecordFrame(wrapped);
  if (!frame) return null;
  const items = splitTopLevelStepArguments(frameArgs(wrapped, frame));
  if (!items) return null;
  return {
    leading: token.slice(0, frame.head.open - ENVELOPE.length),
    items,
    trailing: token.slice(frame.close - ENVELOPE.length + 1),
  };
}

export class PortLinks {
  /** The exporter's express-id allocator, shared with every other record it appends. */
  ids: (() => number) | null = null;
  /** Nesting record id -> host element, port members, and the ports this nesting can connect. */
  private readonly plan = new Map<number, { element: number; ports: Set<number>; links: number[] }>();
  private readonly pending: string[] = [];

  fromStore(source: SourceRecords, from: string, to: string, withheld?: ReadonlySet<number>): void {
    if (conversionMode(from, to) !== 'downgrade') return;
    const taken = new Set<number>();
    for (const id of source.ids(CONNECTS)) {
      const args = source.relationshipSlots(id);
      if (args?.length !== 6 || namesWithheld(args, withheld)) continue;
      const port = slotRef(args[4]);
      if (port !== null) taken.add(port);
    }
    for (const id of [...source.ids(NESTS)].sort((a, b) => a - b)) {
      const args = source.relationshipSlots(id);
      if (args?.length !== 6 || namesWithheld(args, withheld)) continue;
      const element = slotRef(args[4]);
      const host = source.type(element);
      if (element === null || !isSubtype('IFC4', host, 'IfcElement') || !becomes(host, 'IfcElement')) continue;
      const related = splitRelatedList(args[5]);
      if (!related) continue;
      const ports = new Set<number>();
      const links: number[] = [];
      for (const item of related.items) {
        const member = slotRef(item);
        if (member === null || !isSubtype('IFC4', source.type(member), 'IfcPort')) continue;
        ports.add(member);
        if (!taken.has(member)) {
          taken.add(member);
          links.push(member);
        }
      }
      if (ports.size) this.plan.set(id, { element, ports, links });
    }
  }

  /** Queue connections for nesting `id` and return its pruned body (`null` to omit), unless it names a withheld id. */
  rewrite(id: number, entity: string, args: readonly string[], withheld: ReadonlySet<number> | undefined): StructuralRewrite | undefined {
    const planned = entity === NESTS ? this.plan.get(id) : undefined;
    if (!planned || !this.ids || args.length !== 6 || slotRef(args[4]) !== planned.element || namesWithheld(args, withheld)) return undefined;
    const related = splitRelatedList(args[5]);
    if (!related) return undefined;
    // Source iteration can remove unreadable members after the prepass.
    const survivingPorts = new Set<number>();
    const kept = related.items.filter((item) => {
      const member = slotRef(item);
      if (member === null || !planned.ports.has(member)) return true;
      survivingPorts.add(member);
      return false;
    });
    if (!survivingPorts.size) return undefined;
    const seed = withoutComments(args[0]);
    let linked = false;
    for (const port of planned.links) {
      if (!survivingPorts.has(port)) continue;
      const guid = deterministicGlobalId(`ifc4-port-nest:${seed}:#${port}`);
      this.pending.push(`#${this.ids()}=${CONNECTS}('${guid}',${args[1]},${args[2]},${args[3]},#${port},#${planned.element});`);
      linked = true;
    }
    const body = kept.length ? `${NESTS}(${args.slice(0, 5).join(',')},${related.leading}(${kept.join(',')})${related.trailing})` : null;
    const losses = body === null && !linked && args.slice(1, 4).some(holdsValue) ? [structuralLoss('structPortLost', METADATA_LOST)] : [];
    return { body, losses };
  }

  /** Records queued so far, to append after the source records. */
  added(): string[] { return this.pending.splice(0); }
}
