/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Writes the queued elements and every relationship that spans the whole model. */
import { getSchemaRegistryForVersion } from '@ifc-lite/parser';
import { guidFor } from './model.ts';
import type { Element, Model, PropertyValue } from './model.ts';
import type { Facets, Profile, Solid } from './shapes.ts';
import { list, num, ref, str } from './step.ts';
import type { StepAppender, Vec2, Vec3 } from './step.ts';
import type { Style } from './styles.ts';

const registry = getSchemaRegistryForVersion('IFC4X3');

function propertyValue(value: PropertyValue): string {
  const v = typeof value === 'object' ? value.value : value;
  const type = typeof value === 'object' ? value.type.toUpperCase() : undefined;
  if (typeof v === 'boolean') return `${type ?? 'IFCBOOLEAN'}(${v ? '.T.' : '.F.'})`;
  if (typeof v === 'string') return `${type ?? 'IFCLABEL'}(${str(v)})`;
  if (type === 'IFCINTEGER' || type === 'IFCCOUNTMEASURE' || (!type && Number.isInteger(v))) return `${type ?? 'IFCINTEGER'}(${v})`;
  return `${type ?? 'IFCREAL'}(${num(v)})`;
}

export class ElementWriter {
  private readonly shapes = new Map<string, number>();
  private readonly placements = new Map<Element, number>();
  readonly owner: number;
  readonly body: number;
  readonly reference: number;

  constructor(readonly step: StepAppender, private readonly model: Model) {
    const owner = step.find(/^#(\d+)=IFCOWNERHISTORY/m);
    const body = step.find(/^#(\d+)=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\(\$,'Body'/m);
    const context = step.find(/^#(\d+)=IFCGEOMETRICREPRESENTATIONCONTEXT/m);
    if (!owner || !body || !context) throw new Error('The creator file has no owner history or body context');
    this.owner = owner;
    this.body = body;
    this.reference = step.emit('IfcGeometricRepresentationSubContext', `'Reference','Model',*,*,*,*,${ref(context)},$,.MODEL_VIEW.,$`);
  }

  write(elements: readonly Element[]): void {
    for (const element of elements) this.element(element);
    this.properties(elements);
    for (const element of elements) this.cut(element);
    this.contain(elements);
    this.materials(elements);
    this.classify(this.model.elements);
    this.systems(this.model.elements);
  }

  relate(type: string, key: string, attributes: string): number {
    return this.step.emit(type, `${str(guidFor(key))},${ref(this.owner)},$,$,${attributes}`);
  }

  point(p: Vec3 | Vec2): number { return this.step.share('IfcCartesianPoint', `(${p.map(num).join(',')})`); }
  direction(d: Vec3 | Vec2): number { return this.step.share('IfcDirection', `(${d.map(num).join(',')})`); }

  axes(at: Vec3, axis?: Vec3, x?: Vec3): number {
    const oriented = axis || x;
    return this.step.share('IfcAxis2Placement3D', `${ref(this.point(at))},${oriented ? ref(this.direction(axis ?? [0, 0, 1])) : '$'},${
      oriented ? ref(this.direction(x ?? [1, 0, 0])) : '$'}`);
  }

  private element(element: Element): void {
    const { elevation } = this.model.storey(element.storey);
    const at = element.at ?? [0, 0, 0];
    const storeyPlacement = this.storeyPlacement(element.storey);
    const placement = this.step.emit('IfcLocalPlacement',
      `${ref(storeyPlacement)},${ref(this.axes([at[0], at[1], at[2] - elevation], element.axis, element.x))}`);
    this.placements.set(element, placement);
    const shape = element.solids.length > 0 ? ref(this.shape(element)) : '$';
    const optional = (text: string | undefined): string => (text ? str(text) : '$');
    element.id = this.step.emit(element.type, `${str(element.globalId)},${ref(this.owner)},${str(element.name)},${
      optional(element.description)},${optional(element.objectType)},${ref(placement)},${shape}${this.tail(element)}`);
  }

  private storeyPlacement(name: string): number {
    const { id } = this.model.storey(name);
    const found = this.step.find(new RegExp(`^#${id}=IFCBUILDINGSTOREY\\(.*,#(\\d+),\\$,\\$,\\.ELEMENT\\.`, 'm'));
    if (!found) throw new Error(`No placement for storey ${name}`);
    return found;
  }

  /** Attributes after Representation, in the order the IFC4X3 schema gives them. */
  private tail(element: Element): string {
    const entity = registry.entities[element.type];
    if (!entity) throw new Error(`${element.type} is not an IFC4X3 entity`);
    return (entity.allAttributes ?? []).slice(7).map((attribute) => {
      if (attribute.name === 'Tag') return element.tag ? `,${str(element.tag)}` : ',$';
      const measure = element.attributes?.[attribute.name];
      if (measure !== undefined) return `,${attribute.type === 'IfcInteger' ? String(measure) : num(measure)}`;
      if (attribute.name !== 'PredefinedType') return ',$';
      const value = element.predefined ?? 'NOTDEFINED';
      if (!registry.enums[attribute.type]?.includes(value)) throw new Error(`${element.type} has no predefined type ${value}`);
      return `,.${value}.`;
    }).join('');
  }

  private shape(element: Element): number {
    const representations = [this.bodyOf(element)];
    if (element.setOut) {
      element.setOutId = this.step.emit('IfcCartesianPoint', `(${element.setOut.map(num).join(',')})`);
      representations.push(this.step.emit('IfcShapeRepresentation', `${ref(this.reference)},'Reference','Point',${list([element.setOutId])}`));
    }
    return this.step.emit('IfcProductDefinitionShape', `$,$,${list(representations)}`);
  }

  private bodyOf(element: Element): number {
    if (!element.shape) return this.representation(element.solids);
    let map = this.shapes.get(element.shape);
    if (map === undefined) {
      const source = this.representation(element.solids);
      map = this.step.emit('IfcRepresentationMap', `${ref(this.axes([0, 0, 0]))},${ref(source)}`);
      this.shapes.set(element.shape, map);
    }
    const target = this.step.share('IfcCartesianTransformationOperator3D', `$,$,${ref(this.point([0, 0, 0]))},$,$`);
    const item = this.step.share('IfcMappedItem', `${ref(map)},${ref(target)}`);
    return this.step.emit('IfcShapeRepresentation', `${ref(this.body)},'Body','MappedRepresentation',${list([item])}`);
  }

  private representation(solids: readonly Solid[]): number {
    const items = solids.map((solid) => this.solid(solid));
    const faceted = solids.filter((solid) => solid.kind === 'facets').length;
    const kind = faceted === 0 ? 'SweptSolid' : faceted === solids.length ? 'Tessellation' : 'SurfaceOrSolidModel';
    return this.step.emit('IfcShapeRepresentation', `${ref(this.body)},'Body','${kind}',${list(items)}`);
  }

  private solid(solid: Solid): number {
    const id = solid.kind === 'facets' ? this.facets(solid)
      : this.step.emit('IfcExtrudedAreaSolid', `${ref(this.profile(solid.profile))},${ref(this.axes(solid.at, solid.axis, solid.x))},${
        ref(this.direction([0, 0, 1]))},${num(solid.depth)}`);
    this.step.emit('IfcStyledItem', `${ref(id)},(${ref(this.style(solid.style))}),$`);
    return id;
  }

  private facets(solid: Facets): number {
    const points = this.step.emit('IfcCartesianPointList3D', `(${solid.points.map((p) => `(${p.map(num).join(',')})`).join(',')}),$`);
    if (solid.faces.every((face) => face.length === 3)) {
      return this.step.emit('IfcTriangulatedFaceSet',
        `${ref(points)},$,.T.,(${solid.faces.map((face) => `(${face.map((i) => i + 1).join(',')})`).join(',')}),$`);
    }
    const faces = solid.faces.map((face) => this.step.share('IfcIndexedPolygonalFace', `(${face.map((i) => i + 1).join(',')})`));
    return this.step.emit('IfcPolygonalFaceSet', `${ref(points)},.T.,${list(faces)},$`);
  }

  private curve(points: readonly Vec2[]): number {
    const ids = points.map((p) => this.point(p));
    return this.step.emit('IfcPolyline', list([...ids, ids[0]]));
  }

  private profile(profile: Profile): number {
    const origin = (): string => ref(this.step.share('IfcAxis2Placement2D', `${ref(this.point([0, 0]))},$`));
    switch (profile.kind) {
      case 'rect': return this.step.share('IfcRectangleProfileDef', `.AREA.,$,${origin()},${num(profile.x)},${num(profile.y)}`);
      case 'circle': return this.step.share('IfcCircleProfileDef', `.AREA.,$,${origin()},${num(profile.r)}`);
      case 'tube': return this.step.share('IfcCircleHollowProfileDef', `.AREA.,$,${origin()},${num(profile.r)},${num(profile.wall)}`);
      case 'i': return this.step.share('IfcIShapeProfileDef',
        `.AREA.,$,${origin()},${[profile.b, profile.h, profile.tw, profile.tf, profile.r].map(num).join(',')},$,$`);
      case 'poly': return profile.holes?.length
        ? this.step.emit('IfcArbitraryProfileDefWithVoids', `.AREA.,$,${ref(this.curve(profile.outer))},${list(profile.holes.map((h) => this.curve(h)))}`)
        : this.step.emit('IfcArbitraryClosedProfileDef', `.AREA.,$,${ref(this.curve(profile.outer))}`);
    }
  }

  private style(style: Style): number {
    const colour = this.step.share('IfcColourRgb', `$,${style.rgb.map(num).join(',')}`);
    const metal = (style.metallic ?? 0) > 0.5;
    const rendering = this.step.share('IfcSurfaceStyleRendering', `${ref(colour)},${num(style.transparency ?? 0)},$,$,$,$,${
      metal ? `${ref(colour)}` : 'IFCNORMALISEDRATIOMEASURE(0.04)'},IFCSPECULARROUGHNESS(${num(style.roughness)}),.${metal ? 'METAL' : 'PHYSICAL'}.`);
    return this.step.share('IfcSurfaceStyle', `${str(style.name)},.BOTH.,(${ref(rendering)})`);
  }

  private properties(elements: readonly Element[]): void {
    const sets = new Map<string, { definition: number; first: string; members: number[] }>();
    const attach = (key: string, element: Element, define: () => number): void => {
      let set = sets.get(key);
      if (!set) sets.set(key, set = { definition: define(), first: element.name, members: [] });
      set.members.push(element.id);
    };
    for (const element of elements) {
      for (const [name, properties] of Object.entries(element.psets ?? {})) {
        attach(`${name}${JSON.stringify(properties)}`, element, () => {
          const ids = Object.entries(properties).map(([property, value]) =>
            this.step.share('IfcPropertySingleValue', `${str(property)},$,${propertyValue(value)},$`));
          return this.relateLess('IfcPropertySet', `${element.name}/${name}`, `${str(name)},$,${list(ids)}`);
        });
      }
      for (const [name, quantities] of Object.entries(element.quantities ?? {})) {
        attach(`${name}${JSON.stringify(quantities)}`, element, () => {
          const ids = Object.entries(quantities).map(([quantity, q]) => this.step.share(q.kind,
            `${str(quantity)},$,$,${q.kind === 'IfcQuantityCount' ? q.value : num(q.value)},$`));
          return this.relateLess('IfcElementQuantity', `${element.name}/${name}`, `${str(name)},$,$,${list(ids)}`);
        });
      }
    }
    for (const [key, { definition, first, members }] of sets) {
      this.relate('IfcRelDefinesByProperties', `defines ${first} ${key}`, `${list(members)},${ref(definition)}`);
    }
  }

  private relateLess(type: string, key: string, attributes: string): number {
    return this.step.emit(type, `${str(guidFor(key))},${ref(this.owner)},${attributes}`);
  }

  /** Openings with their voids and fillings. */
  private cut(host: Element): void {
    (host.openings ?? []).forEach(({ min, max, filling }, i) => {
      const placement = this.placements.get(host);
      if (!placement) throw new Error(`${host.name} has no placement`);
      const name = `${host.name} opening ${i + 1}`;
      const at: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2]];
      const solid = this.step.emit('IfcExtrudedAreaSolid', `${
        ref(this.profile({ kind: 'rect', x: max[0] - min[0], y: max[1] - min[1] }))},${ref(this.axes([0, 0, 0]))},${
        ref(this.direction([0, 0, 1]))},${num(max[2] - min[2])}`);
      const body = this.step.emit('IfcShapeRepresentation', `${ref(this.body)},'Body','SweptSolid',${list([solid])}`);
      const shape = this.step.emit('IfcProductDefinitionShape', `$,$,${list([body])}`);
      const local = this.step.emit('IfcLocalPlacement', `${ref(placement)},${ref(this.axes(at))}`);
      const opening = this.step.emit('IfcOpeningElement',
        `${str(guidFor(name))},${ref(this.owner)},${str(name)},$,$,${ref(local)},${ref(shape)},$,.OPENING.`);
      this.relate('IfcRelVoidsElement', `voids ${name}`, `${ref(host.id)},${ref(opening)}`);
      if (filling) this.relate('IfcRelFillsElement', `fills ${name}`, `${ref(opening)},${ref(filling.id)}`);
    });
  }

  private systems(elements: readonly Element[]): void {
    const members = new Map<string, number[]>();
    for (const { system, id } of elements) if (system) members.set(system, [...(members.get(system) ?? []), id]);
    for (const [system, ids] of members) {
      const [name, type] = system.split('|');
      const group = this.relateLess('IfcDistributionSystem', `system ${name}`, `${str(name)},$,$,$,.${type}.`);
      this.relate('IfcRelAssignsToGroup', `members of ${name}`, `${list(ids)},$,${ref(group)}`);
    }
  }

  private contain(elements: readonly Element[]): void {
    const parts = new Map<Element, number[]>();
    const contained = new Map<string, number[]>();
    for (const element of elements) {
      if (element.parent) parts.set(element.parent, [...(parts.get(element.parent) ?? []), element.id]);
      else contained.set(element.storey, [...(contained.get(element.storey) ?? []), element.id]);
    }
    for (const [parent, ids] of parts) this.relate('IfcRelAggregates', `parts of ${parent.name}`, `${ref(parent.id)},${list(ids)}`);
    for (const [storey, ids] of contained) {
      this.relate('IfcRelContainedInSpatialStructure', `assemblies in ${storey}`, `${list(ids)},${ref(this.model.storey(storey).id)}`);
    }
  }

  private materials(elements: readonly Element[]): void {
    const users = new Map<string, number[]>();
    for (const { material, id } of elements) if (material) users.set(material, [...(users.get(material) ?? []), id]);
    for (const [name, ids] of users) {
      const quoted = str(name);
      const known = this.step.find(new RegExp(`^#(\\d+)=IFCMATERIAL\\(${quoted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},`, 'm'));
      const material = known ?? this.step.emit('IfcMaterial', `${quoted},$,$`);
      this.relate('IfcRelAssociatesMaterial', `material ${name}`, `${list(ids)},${ref(material)}`);
    }
  }

  private classify(elements: readonly Element[]): void {
    const users = new Map<string, number[]>();
    for (const { code, id } of elements) if (code) users.set(code, [...(users.get(code) ?? []), id]);
    if (users.size === 0) return;
    const system = this.step.emit('IfcClassification', `'CRB','2020',$,'eBKP-H','Swiss building cost plan, building construction',$,$`);
    for (const [code, ids] of [...users].sort(([a], [b]) => a.localeCompare(b))) {
      const [identification, title] = code.split('|');
      const reference = this.step.emit('IfcClassificationReference', `$,${str(identification)},${str(title)},${ref(system)},$,$`);
      this.relate('IfcRelAssociatesClassification', `classification ${identification}`, `${list(ids)},${ref(reference)}`);
    }
  }
}
