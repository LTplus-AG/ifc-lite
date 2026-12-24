/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `terrace.json`: what the pages say about the model, taken from the written file. */
import type { Element, Model, PropertyValue } from './model.ts';
import type { Bounds } from './tessellate.ts';

export interface StepRecord { line: number; expressId: number; type: string; text: string }

/** Finds records by id; a record is one line in this file. */
export class StepIndex {
  readonly lines: string[];
  private readonly byId = new Map<number, number>();

  constructor(content: string) {
    this.lines = content.replace(/\n$/, '').split('\n');
    this.lines.forEach((text, i) => {
      const id = /^#(\d+)=/.exec(text);
      if (id) this.byId.set(Number(id[1]), i);
    });
  }

  get records(): number { return this.byId.size; }

  /** The first record of a type. */
  first(type: string): StepRecord {
    const text = this.lines.find((line) => line.includes(`=${type.toUpperCase()}(`));
    if (!text) throw new Error(`The file has no ${type}`);
    return this.record(Number(text.slice(1, text.indexOf('='))), type);
  }

  /** The record of a given type that another one cites, directly or through the records in between. */
  cited(from: StepRecord, path: readonly string[]): StepRecord {
    return path.reduce((record, type) => {
      for (const match of record.text.slice(record.text.indexOf('(')).matchAll(/#(\d+)/g)) {
        const i = this.byId.get(Number(match[1]));
        if (i !== undefined && this.lines[i].startsWith(`#${match[1]}=${type.toUpperCase()}(`)) return this.record(Number(match[1]), type);
      }
      throw new Error(`#${record.expressId} cites no ${type}`);
    }, from);
  }

  record(expressId: number, type: string): StepRecord {
    const i = this.byId.get(expressId);
    if (i === undefined) throw new Error(`#${expressId} is not in the file`);
    const text = this.lines[i];
    if (!text.startsWith(`#${expressId}=${type.toUpperCase()}(`)) throw new Error(`#${expressId} is not an ${type}: ${text}`);
    return { line: i + 1, expressId, type, text };
  }
}

/** The bolt, the triangles of its head, and the corner of the head nearest the camera as its own point. */
export function heroRecords(index: StepIndex, bolt: Element): Record<string, unknown> {
  const { at, axis: z, x, setOut, setOutId } = bolt;
  if (!at || !z || !x || !setOut || !setOutId) throw new Error(`${bolt.name} has no frame or setting-out point`);
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  const world = [0, 1, 2].map((k) => Number((at[k] + x[k] * setOut[0] + y[k] * setOut[1] + z[k] * setOut[2]).toFixed(9)));
  const record = index.record(bolt.id, 'IfcMechanicalFastener');
  const faces = index.cited(record, ['IfcProductDefinitionShape', 'IfcShapeRepresentation', 'IfcTriangulatedFaceSet']);
  return {
    bolt: record, faceSet: faces, pointList: index.cited(faces, ['IfcCartesianPointList3D']),
    heroVertex: { ...index.record(setOutId, 'IfcCartesianPoint'), local: setOut, world },
  };
}

/** The properties a hover label shows first; the set they are read from comes with them. */
const TELLING = [
  'StrengthGrade', 'Reference', 'FireRating', 'LoadBearing', 'IsExternal', 'ThermalTransmittance', 'AcousticRating', 'StrengthClass', 'NominalDiameter',
  'NominalLength', 'Coating', 'Finish', 'NetPlannedArea', 'Height',
];

const shown = (value: PropertyValue): string => {
  const v = typeof value === 'object' ? value.value : value;
  return typeof v === 'boolean' ? (v ? 'True' : 'False') : String(v);
};

function facts(element: Pick<Element, 'psets' | 'quantities'>): { set: string; name: string; value: string }[] {
  const all = Object.entries(element.psets ?? {}).flatMap(([set, properties]) =>
    Object.entries(properties).map(([name, value]) => ({ set, name, value: shown(value) })));
  for (const [set, quantities] of Object.entries(element.quantities ?? {})) {
    for (const [name, { value }] of Object.entries(quantities)) all.push({ set, name, value: String(Number(value.toFixed(3))) });
  }
  const rank = (name: string): number => (TELLING.includes(name) ? TELLING.indexOf(name) : TELLING.length);
  return all.map((fact, i) => ({ fact, i })).sort((a, b) => rank(a.fact.name) - rank(b.fact.name) || a.i - b.i).slice(0, 6).map(({ fact }) => fact);
}

const mm = (bounds: Bounds): Bounds => {
  const cut = (v: number): number => Number(v.toFixed(4));
  return { min: [cut(bounds.min[0]), cut(bounds.min[1]), cut(bounds.min[2])], max: [cut(bounds.max[0]), cut(bounds.max[1]), cut(bounds.max[2])] };
};

function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort(([, a], [, b]) => b - a));
}

export function describe(model: Model, content: string, bounds: ReadonlyMap<number, Bounds>, extra: Record<string, unknown>): Record<string, unknown> {
  const index = new StepIndex(content);
  return {
    file: { schema: 'IFC4X3', bytes: Buffer.byteLength(content), entities: index.records, lines: index.lines.length },
    totals: {
      elements: model.elements.length, spaces: model.spaces.length,
      byType: countBy(model.elements, ({ type }) => type), byDiscipline: countBy(model.elements, ({ discipline }) => discipline),
      byStorey: countBy(model.elements, ({ storey }) => storey),
    },
    storeys: [...model.storeys].map(([name, { id, elevation }]) => ({ name, elevation, expressId: id })),
    ...extra,
    spaces: model.spaces.map((space) => ({
      expressId: space.id, type: 'IfcSpace', name: space.name, longName: space.longName, globalId: space.globalId, storey: space.storey,
      bounds: { min: space.min, max: space.max }, properties: facts(space),
    })),
    elements: model.elements.map((element) => {
      const box = bounds.get(element.id);
      return {
        expressId: element.id, type: element.type, name: element.name, globalId: element.globalId, storey: element.storey,
        discipline: element.discipline, ...(element.parent && { parent: element.parent.name }), ...(element.objectType && { objectType: element.objectType }),
        ...(element.material && { material: element.material }), ...(box && { bounds: mm(box) }), properties: facts(element),
      };
    }),
  };
}
