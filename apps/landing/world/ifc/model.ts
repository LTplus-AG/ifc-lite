/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The building as `@ifc-lite/create` writes it, plus the records it has no method for: assemblies, meshes, shared
 * shapes, glass, classification. Elements with one extruded body go through `IfcCreator.addElement`; the others are
 * queued and appended once the creator has closed its file, so no record is written twice.
 */
import { createHash } from 'node:crypto';
import { IfcCreator, type ProfileDef, type PropertyType, type QuantityKind } from '@ifc-lite/create';
import { uuidToIfcGuid } from '@ifc-lite/encoding';
import { StepAppender } from './step.ts';
import type { Vec3 } from './step.ts';
import type { Profile, Solid } from './shapes.ts';
import type { Style } from './styles.ts';
import { ElementWriter } from './writer.ts';

type Discipline = 'architecture' | 'structure' | 'services';
export type PropertyValue = string | number | boolean | { value: string | number | boolean; type: PropertyType };
export type PropertySets = Record<string, Record<string, PropertyValue>>;
export type Quantities = Record<string, Record<string, { value: number; kind: QuantityKind }>>;

export interface Opening {
  /** Box in the host's own coordinates. */
  min: Vec3;
  max: Vec3;
  /** The door that fills it. */
  filling?: Element;
}

export interface ElementSpec {
  /** EXPRESS name, e.g. `IfcSlab`. */
  type: string;
  /** Unique in the model; the GlobalId is derived from it, so it survives a revision. */
  name: string;
  storey: string;
  discipline: Discipline;
  predefined?: string;
  objectType?: string;
  description?: string;
  tag?: string;
  /** Placement in building coordinates; `x` is the direction of the local X axis in plan. */
  at?: Vec3;
  x?: Vec3;
  /** Local Z axis, up unless given. */
  axis?: Vec3;
  solids: readonly Solid[];
  /** Elements with the same key share one `IfcRepresentationMap`. */
  shape?: string;
  /** The assembly this element is a part of. */
  parent?: Element;
  /** Boxes cut out of the body, as IfcOpeningElement. */
  openings?: readonly Opening[];
  /** Name of the IfcDistributionSystem this element belongs to. */
  system?: string;
  /** Measures that are attributes of the entity itself, such as OverallWidth. */
  attributes?: Readonly<Record<string, number>>;
  /** A setting-out point, written as its own `Reference` representation. */
  setOut?: Vec3;
  psets?: PropertySets;
  quantities?: Quantities;
  material?: string;
  /** eBKP-H cost group, e.g. `C 4`. */
  code?: string;
}

export interface Element extends ElementSpec {
  id: number;
  globalId: string;
  /** The IfcCartesianPoint of `setOut`. */
  setOutId?: number;
}

export interface SpaceSpec {
  name: string;
  longName: string;
  storey: string;
  min: Vec3;
  max: Vec3;
  psets?: PropertySets;
}

export interface Space extends SpaceSpec { id: number; globalId: string }

/** The same key gives the same GlobalId in every run and every revision. */
export function guidFor(key: string): string {
  const hex = createHash('sha256').update(`ifc-lite landing terrace/${key}`).digest('hex');
  const variant = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return uuidToIfcGuid(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`);
}

function creatorProfile(profile: Profile): ProfileDef | null {
  switch (profile.kind) {
    case 'rect': return { ProfileType: 'AREA', XDim: profile.x, YDim: profile.y };
    case 'circle': return { ProfileType: 'AREA', Radius: profile.r };
    case 'tube': return { ProfileType: 'AREA', Radius: profile.r, WallThickness: profile.wall };
    case 'i': return {
      ProfileType: 'AREA', OverallWidth: profile.b, OverallDepth: profile.h,
      WebThickness: profile.tw, FlangeThickness: profile.tf, FilletRadius: profile.r,
    };
    case 'poly': return profile.holes ? null : { ProfileType: 'AREA', OuterCurve: profile.outer.map(([x, y]) => [x, y]) };
  }
}

export interface ModelOptions {
  name: string;
  description: string;
  fileName: string;
  timestamp: number;
  storeys: readonly { name: string; elevation: number }[];
}

export class Model {
  readonly creator: IfcCreator;
  readonly elements: Element[] = [];
  readonly spaces: Space[] = [];
  readonly storeys = new Map<string, { id: number; elevation: number }>();
  readonly later: ((writer: ElementWriter) => void)[] = [];
  private readonly names = new Set<string>();
  private readonly queued: Element[] = [];
  private guidKey = 'project';
  private guidStep = 0;

  constructor(options: ModelOptions) {
    this.creator = new IfcCreator({
      Name: options.name, Description: options.description, Schema: 'IFC4X3', LengthUnit: 'METRE',
      Author: 'IFClite', Organization: 'IFClite', FileName: options.fileName,
      FileDescription: ['ViewDefinition [ReferenceView_V1.2]', 'Terraced building, written by @ifc-lite/create'],
      Timestamp: options.timestamp, GuidSource: () => this.nextGuid(),
    });
    for (const { name, elevation } of options.storeys) {
      this.key(`storey ${name}`);
      this.storeys.set(name, { id: this.creator.addIfcBuildingStorey({ Name: name, Elevation: elevation }), elevation });
    }
  }

  private nextGuid(): string {
    const step = this.guidStep++;
    return guidFor(step === 0 ? this.guidKey : `${this.guidKey}#${step}`);
  }

  /** GlobalIds taken from here on belong to this key, whatever was written before. */
  key(key: string): void {
    this.guidKey = key;
    this.guidStep = 0;
  }

  storey(name: string): { id: number; elevation: number } {
    const storey = this.storeys.get(name);
    if (!storey) throw new Error(`No storey ${name}`);
    return storey;
  }

  add(spec: ElementSpec): Element {
    if (this.names.has(spec.name)) throw new Error(`Two elements are called ${spec.name}`);
    this.names.add(spec.name);
    const element: Element = { ...spec, id: 0, globalId: guidFor(spec.name) };
    this.elements.push(element);
    if (!this.addExtruded(element)) this.queued.push(element);
    return element;
  }

  /** The creator's own path: one opaque extruded body, contained in its storey, standing on its own. */
  private addExtruded(element: Element): boolean {
    const [solid] = element.solids;
    if (element.solids.length !== 1 || solid.kind !== 'extrude' || element.parent || element.shape) return false;
    if (element.openings || element.axis || element.attributes || element.setOut) return false;
    if (solid.style.transparency || element.x) return false;
    const profile = creatorProfile(solid.profile);
    if (!profile) return false;
    const { id: storeyId, elevation } = this.storey(element.storey);
    const at = element.at ?? [0, 0, 0];
    this.key(element.name);
    element.id = this.creator.addElement(storeyId, {
      IfcType: element.type, Name: element.name, Description: element.description, ObjectType: element.objectType,
      Tag: element.tag, PredefinedType: element.predefined, Profile: profile, Depth: solid.depth,
      Placement: {
        Location: [at[0] + solid.at[0], at[1] + solid.at[1], at[2] + solid.at[2] - elevation],
        ...(solid.axis && { Axis: [...solid.axis] as [number, number, number] }),
        ...(solid.x && { RefDirection: [...solid.x] as [number, number, number] }),
      },
    });
    this.creator.setColor(element.id, solid.style.name, [...solid.style.rgb]);
    if (element.material) this.creator.addIfcMaterial(element.id, { Name: element.material });
    this.propertySets(element.id, element.psets);
    for (const [Name, quantities] of Object.entries(element.quantities ?? {})) {
      this.creator.addIfcElementQuantity(element.id, {
        Name, Quantities: Object.entries(quantities).map(([quantity, q]) => ({ Name: quantity, Value: q.value, Kind: q.kind })),
      });
    }
    return true;
  }

  private propertySets(id: number, sets: PropertySets = {}): void {
    for (const [Name, properties] of Object.entries(sets)) {
      this.creator.addIfcPropertySet(id, {
        Name,
        Properties: Object.entries(properties).map(([property, v]) => (typeof v === 'object'
          ? { Name: property, NominalValue: v.value, Type: v.type } : { Name: property, NominalValue: v })),
      });
    }
  }

  addSpace(spec: SpaceSpec): Space {
    const { id: storeyId, elevation } = this.storey(spec.storey);
    this.key(spec.name);
    const id = this.creator.addIfcSpace(storeyId, {
      Name: spec.name, LongName: spec.longName, Position: [spec.min[0], spec.min[1], spec.min[2] - elevation],
      Width: spec.max[0] - spec.min[0], Depth: spec.max[1] - spec.min[1], Height: spec.max[2] - spec.min[2],
    });
    this.propertySets(id, spec.psets);
    const space: Space = { ...spec, id, globalId: guidFor(spec.name) };
    this.spaces.push(space);
    return space;
  }

  finish(): string {
    this.key('relationships');
    const step = new StepAppender(this.creator.toIfc().content);
    const writer = new ElementWriter(step, this);
    writer.write(this.queued);
    for (const task of this.later) task(writer);
    return step.finish();
  }
}

