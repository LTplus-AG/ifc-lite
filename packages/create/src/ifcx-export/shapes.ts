/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseBakedName, type ExportElement, type ExportIssue, type ExportMesh } from '@ifc-lite/ifcx';
import { append } from './append.js';
import type { Placements } from './frames.js';
import { isTooLong } from './settable-attributes.js';
import { SolidWriter } from './solids.js';
import { bool, DERIVED, enumeration, int, list, real, str, type StepRecords, type StepToken } from './step-records.js';

const VIEWS = new Set([
  'GRAPH_VIEW', 'SKETCH_VIEW', 'MODEL_VIEW', 'PLAN_VIEW', 'REFLECTED_PLAN_VIEW', 'SECTION_VIEW', 'ELEVATION_VIEW',
]);
/** What a host with openings and its fillings store beside their shape. Without openings they are not written. */
const CUTTING = new Set(['BodyBase', 'Void']);
const CLEARANCE = 'Clearance';

interface Part {
  mesh: ExportMesh;
  /** Name of the split part, or id of the envelope. */
  part: string | undefined;
}

/** The meshes that make up one IFC representation. */
interface Shape {
  identifier: string;
  view: string;
  parts: Part[];
}

export type ReportLoss = (code: ExportIssue['code'], message: string) => void;

/** Group the meshes of an element into representations, one view for each identifier. The names come sorted from the scene. */
export function shapesOf(element: ExportElement, report: ReportLoss): Shape[] {
  const shapes = new Map<string, Shape>();
  const cutting: string[] = [];
  for (const mesh of element.meshes) {
    const { identifier, view = 'MODEL_VIEW', part } = parseBakedName(mesh.name)!;
    if (CUTTING.has(identifier)) {
      cutting.push(mesh.name);
      continue;
    }
    if ([identifier, view, mesh.part ?? part ?? ''].some(isTooLong)) {
      report('stringLength', `The name of a mesh has more than 255 characters, and the mesh is left out: ${mesh.part ?? mesh.name}`);
      continue;
    }
    const key = JSON.stringify([identifier, view]);
    let shape = shapes.get(key);
    if (!shape) shapes.set(key, shape = { identifier, view, parts: [] });
    shape.parts.push({ mesh, part: mesh.part ?? part });
  }
  if (cutting.length) report('geometryNotWritten', `No opening is written, so ${cutting.join(', ')} is left out and the stored body stays as it was cut`);
  const chosen = new Map<string, Shape>();
  for (const shape of shapes.values()) {
    if (!chosen.has(shape.identifier) || shape.view === 'MODEL_VIEW') chosen.set(shape.identifier, shape);
  }
  for (const shape of shapes.values()) {
    if (chosen.get(shape.identifier) !== shape) report('geometryNotWritten', `${shape.identifier} is written for one view, and not for ${shape.view}`);
    // A single mesh is the whole body, whatever the node that holds it is called.
    else if (shape.parts.length === 1 && shape.parts[0].mesh.part !== undefined) shape.parts[0].part = undefined;
  }
  return [...chosen.values()];
}

/** Equal for two occurrences that can share the maps of their type. */
export function shapesKey(shapes: readonly Shape[]): string {
  // Identical stored triangles can have distinct evaluated profiles, or only one successful evaluation.
  return JSON.stringify(shapes.map(({ identifier, view, parts }) => [identifier, view, parts.map(({ mesh, part }) => [mesh.name, mesh.key, part, mesh.solids])]));
}

/** The Reference View has no type for solids and triangles together, so one mesh without solids makes all of them triangles. */
const isSwept = ({ parts }: Shape): boolean => parts.every(({ mesh }) => mesh.solids);

interface RepresentationMap {
  shape: Shape;
  map: StepToken;
}

/** Contexts, geometry, representations, maps and shape aspects. */
export class ShapeWriter {
  readonly context: StepToken;
  private readonly subcontexts = new Map<string, StepToken>();
  private readonly solids: SolidWriter;
  private operator: StepToken | undefined;

  constructor(private readonly records: StepRecords, private readonly placements: Placements) {
    this.solids = new SolidWriter(records, placements);
    this.context = records.add('IfcGeometricRepresentationContext', {
      ContextType: str('Model'), CoordinateSpaceDimension: int(3), Precision: real(1e-5), WorldCoordinateSystem: placements.identity,
    });
    // Rule GEM052 of the validation service asks for it, also in a file without a body.
    this.subcontext({ identifier: 'Body', view: 'MODEL_VIEW' });
  }

  /** Shape of one occurrence, with its own geometry. */
  own(shapes: readonly Shape[], mirrored: boolean, kinds: ExportElement['envelopeKinds']): StepToken | undefined {
    if (!shapes.length) return undefined;
    const written = shapes.map(shape => ({ shape, items: this.items(shape, mirrored) }));
    const product = this.records.add('IfcProductDefinitionShape', {
      Representations: list(written.map(({ shape, items }) => this.geometry(shape, items.flat()))),
    });
    for (const { shape, items } of written) this.aspects(shape, items, kinds, product);
    return product;
  }

  /** The maps of a type whose occurrences all have these shapes. */
  maps(shapes: readonly Shape[], kinds: ExportElement['envelopeKinds']): RepresentationMap[] {
    return shapes.map(shape => {
      const items = this.items(shape, false);
      const map = this.records.add('IfcRepresentationMap', {
        MappingOrigin: this.placements.identity, MappedRepresentation: this.geometry(shape, items.flat()),
      });
      this.aspects(shape, items, kinds, map);
      return { shape, map };
    });
  }

  /** Shape of an occurrence that uses the maps of its type as they are. */
  mapped(maps: readonly RepresentationMap[]): StepToken {
    const { records } = this;
    this.operator ??= records.add('IfcCartesianTransformationOperator3D', {
      LocalOrigin: records.add('IfcCartesianPoint', { Coordinates: list([0, 0, 0].map(real)) }),
    });
    return records.add('IfcProductDefinitionShape', {
      Representations: list(maps.map(({ shape, map }) => this.representation(shape, 'MappedRepresentation', [
        records.add('IfcMappedItem', { MappingSource: map, MappingTarget: this.operator }),
      ]))),
    });
  }

  private subcontext({ identifier, view }: Pick<Shape, 'identifier' | 'view'>): StepToken {
    const key = JSON.stringify([identifier, view]);
    let context = this.subcontexts.get(key);
    if (!context) {
      const known = VIEWS.has(view);
      context = this.records.add('IfcGeometricRepresentationSubContext', {
        ContextIdentifier: str(identifier), ContextType: str('Model'),
        CoordinateSpaceDimension: DERIVED, Precision: DERIVED, WorldCoordinateSystem: DERIVED, TrueNorth: DERIVED,
        ParentContext: this.context,
        TargetView: enumeration(known ? view : 'USERDEFINED'), UserDefinedTargetView: known ? undefined : str(view),
      });
      this.subcontexts.set(key, context);
    }
    return context;
  }

  private representation(shape: Shape, type: string, items: readonly StepToken[]): StepToken {
    return this.records.add('IfcShapeRepresentation', {
      ContextOfItems: this.subcontext(shape), RepresentationIdentifier: str(shape.identifier),
      RepresentationType: str(type), Items: list(items),
    });
  }

  private geometry(shape: Shape, items: readonly StepToken[]): StepToken {
    return this.representation(shape, isSwept(shape) ? 'SweptSolid' : 'Tessellation', items);
  }

  /** The items of each part. */
  private items(shape: Shape, mirrored: boolean): StepToken[][] {
    const swept = isSwept(shape);
    return shape.parts.map(({ mesh }) => (swept && mesh.solids
      ? mesh.solids.map(solid => this.solids.write(solid, mirrored)) : [this.faceSet(shape.identifier, mesh, mirrored)]));
  }

  private faceSet(identifier: string, { points, indices }: ExportMesh, mirrored: boolean): StepToken {
    const triangles: StepToken[] = [];
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [indices[i] + 1, indices[i + 1] + 1, indices[i + 2] + 1];
      triangles.push(list((mirrored ? [a, c, b] : [a, b, c]).map(int)));
    }
    return this.records.add('IfcTriangulatedFaceSet', {
      Coordinates: this.records.add('IfcCartesianPointList3D', {
        CoordList: list(points.map(([x, y, z]) => list([x, y, mirrored ? -z : z].map(real)))),
      }),
      // An envelope is closed by definition. Of a body the file says nothing.
      Closed: identifier === CLEARANCE ? bool(true) : undefined,
      CoordIndex: list(triangles),
    });
  }

  /** One aspect for each envelope and each split part, which is how a reader tells them apart. */
  private aspects(shape: Shape, items: readonly (readonly StepToken[])[], kinds: ExportElement['envelopeKinds'], of: StepToken): void {
    const envelopes = shape.identifier === CLEARANCE;
    const byPart = new Map<string, StepToken[]>();
    for (const [index, { part }] of shape.parts.entries()) {
      if (part !== undefined) for (const item of items[index]) append(byPart, part, item);
    }
    for (const [part, partItems] of byPart) {
      const kind = envelopes ? kinds.get(part) : undefined;
      this.records.add('IfcShapeAspect', {
        ShapeRepresentations: list([this.geometry(shape, partItems)]),
        Name: str(part), Description: kind === undefined ? undefined : str(kind),
        ProductDefinitional: bool(!envelopes), PartOfProductDefinitionShape: of,
      });
    }
  }
}
