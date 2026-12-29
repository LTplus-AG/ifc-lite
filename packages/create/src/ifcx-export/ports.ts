/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ExportPort } from '@ifc-lite/ifcx';
import type { Frame, Placements } from './frames.js';
import { roleGuid } from './identity.js';
import { MEASURES } from './measures.js';
import { listed, single, uriType, writeSets, type Fault, type Property } from './properties.js';
import type { TargetSchema } from './schema.js';
import { isTooLong } from './settable-attributes.js';
import { enumeration, list, str, type StepRecords, type StepToken } from './step-records.js';
import type { Units } from './units.js';

/** A port with its attributes and properties settled. */
export interface PlannedPort {
  id: string;
  flow: ExportPort['flow'];
  frame: ExportPort['frame'];
  attributes: Record<string, StepToken>;
  properties: Property[];
}

interface SettledPorts {
  ports: PlannedPort[];
  /** Each port that is not written. */
  lost: string[];
  fault: Fault | undefined;
}

export function settlePorts(ports: readonly ExportPort[], schema: TargetSchema): SettledPorts {
  const result: SettledPorts = { ports: [], lost: [], fault: undefined };
  const domains = schema.entity('IfcDistributionPort')?.predefinedTypes ?? [];
  const systems = schema.entity('IfcDistributionSystem')?.predefinedTypes ?? [];
  for (const port of ports) {
    const { id, frame, domain, flow, system } = port;
    if (isTooLong(id)) {
      result.fault ??= { code: 'stringLength', message: `The id of a port has more than 255 characters: ${id.slice(0, 40)}...` };
      continue;
    }
    const unknown = [...domains.includes(domain) ? [] : [domain], ...system === undefined || systems.includes(system) ? [] : [system]];
    if (unknown.length) {
      result.lost.push(`Port ${id} is not written, since ${schema.name} has no ${unknown.join(' and no ')} for it`);
      continue;
    }
    result.ports.push({
      id, flow, frame, properties: propertiesOf(port, schema),
      attributes: {
        Name: str(id), PredefinedType: enumeration(domain), FlowDirection: enumeration(flow),
        ...(system !== undefined && { SystemType: enumeration(system) }),
      },
    });
  }
  return result;
}

function propertiesOf(port: ExportPort, schema: TargetSchema): Property[] {
  const properties: Property[] = [];
  const add = (name: string, type: string, value: string | number | undefined): void => {
    if (value !== undefined) properties.push(single(name, type, value));
  };
  add('Code', 'IfcIdentifier', port.code);
  if (port.connectionTypes.length) properties.push(listed('ConnectionTypes', uriType(schema.name), port.connectionTypes));
  add('NominalSize', 'IfcLabel', port.nominalSize);
  add('Size', 'IfcPositiveLengthMeasure', port.size);
  add('Height', 'IfcPositiveLengthMeasure', port.height);
  add('Voltage', MEASURES.voltage, port.voltage);
  add('VoltageType', 'IfcLabel', port.voltageType);
  add('Phases', 'IfcInteger', port.phases);
  add('CrossSection', MEASURES.area, port.crossSection);
  return properties;
}

/** Write ports and nest them in a type or an occurrence. Those of a type have no placement to stand in. */
export function writePorts(
  records: StepRecords, units: Units, placements: Placements, ports: readonly PlannedPort[],
  { anchor, entity, placement, mirrored }: { anchor: string; entity: StepToken; placement?: StepToken; mirrored: Frame['mirrored'] },
): void {
  if (!ports.length) return;
  const nested = ports.map(({ id, flow, frame, attributes, properties }) => {
    const turn = ([x, y, z]: readonly number[]): number[] => [x, y, mirrored ? -z : z];
    // A SINK points inward. Reversing both directions preserves local Y (Axis × RefDirection).
    const along = (direction: readonly number[]): number[] => {
      const transformed = turn(direction);
      return flow === 'SINK' ? transformed.map(value => -value) : transformed;
    };
    const port = records.add('IfcDistributionPort', {
      ...attributes, GlobalId: roleGuid(anchor, `#port/${id}`),
      ObjectPlacement: placements.at(placement, turn(frame.origin), along(frame.axis), along(frame.refDirection)),
    });
    for (const { entity: set } of writeSets(records, units, anchor, properties.length ? [{ name: 'IfcxParam_Port', properties }] : [], `#port/${id}`)) {
      records.add('IfcRelDefinesByProperties', {
        GlobalId: roleGuid(anchor, `#port/${id}/definesByProperties`), RelatedObjects: list([port]), RelatingPropertyDefinition: set,
      });
    }
    return port;
  });
  records.add('IfcRelNests', { GlobalId: roleGuid(anchor, '#nestsPorts'), RelatingObject: entity, RelatedObjects: list(nested) });
}
