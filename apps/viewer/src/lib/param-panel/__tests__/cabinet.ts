/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto';
import { parseIfcx, type EvaluationRequest, type Evaluator, type ParametricOccurrence, type ParametricScene } from '@ifc-lite/ifcx';

const digest = (text: string) => `sha256-${createHash('sha256').update(text).digest('hex')}`;

/**
 * A cabinet, as the evaluator writes the canonical form. Its type fixes the depth, an occurrence the rest. The door
 * kind is visible with a door, the gap enabled with a shelf, and each width and depth must be a row of the table.
 */
export const CABINET = '{"checks":{"shelfSpace":{"expr":{"args":[{"args":[{"args":["half"],"op":"ref"},{"args":[0.2,{"m":1}],"op":"lit"}],"op":">="},{"args":[{"args":["shelves"],"op":"ref"},{"args":[4],"op":"lit"}],"op":"<"}],"op":"||"},"message":{"en":"Too many shelves for the width"},"severity":"error"},"wide":{"expr":{"args":[{"args":["width"],"op":"ref"},{"args":[1,{"m":1}],"op":"lit"}],"op":"<="},"message":{"en":"Wide cabinets need a centre post"},"severity":"warning"}},"class":"IfcFurniture","derived":{"half":{"expr":{"args":[{"args":["width"],"op":"ref"},{"args":[2],"op":"lit"}],"op":"/"},"type":"length"}},"enums":{"Door":[{"id":"glass","label":{"de":"Glas","en":"Glass"}},{"id":"wood"}]},"form":"canonical","id":"example.org/test/cabinet","inputs":{"depth":{"default":{"q":"400","u":"mm"},"label":{"en":"Depth"},"type":"length","ui":{"group":"Sizes","order":2}},"door":{"default":true,"label":{"en":"Door"},"scope":"instance","type":"boolean"},"doorKind":{"default":{"enum":"Door","member":"wood"},"label":{"en":"Door kind"},"scope":"instance","type":{"enum":"Door"},"ui":{"visible":{"args":["door"],"op":"ref"}}},"gap":{"label":{"en":"Gap"},"optional":true,"scope":"instance","type":"length","ui":{"enabled":{"args":[{"args":["shelves"],"op":"ref"},{"args":[0],"op":"lit"}],"op":">"}}},"shelves":{"default":2,"label":{"en":"Shelves"},"range":[0,6],"scope":"instance","type":"integer"},"width":{"default":{"q":"600","u":"mm"},"label":{"de":"Breite","en":"Width"},"range":[{"q":"300","u":"mm"},{"q":"1200","u":"mm"}],"scope":"instance","step":{"q":"50","u":"mm"},"type":"length","ui":{"group":"Sizes","order":1}}},"kind":"definition","language":"ifcx-param/1.0","representations":[{"identifier":"Body","ops":[{"id":"carcass","op":"block","x":{"args":[{"args":[0,{"m":1}],"op":"lit"},{"args":["width"],"op":"ref"}],"op":"list"},"y":{"args":[{"args":[0,{"m":1}],"op":"lit"},{"args":["depth"],"op":"ref"}],"op":"list"},"z":{"args":[{"args":[0,{"m":1}],"op":"lit"},{"args":[1,{"m":1}],"op":"lit"}],"op":"list"}}]}],"tables":{"sizes":{"columns":{"article":{"role":"article"},"depth":{"role":"input"},"width":{"role":"input"}},"mustMatchRow":true,"rows":{"C1200":{"article":"4004","depth":{"q":"400","u":"mm"},"width":{"q":"1200","u":"mm"}},"C300":{"article":"4005","depth":{"q":"400","u":"mm"},"width":{"q":"300","u":"mm"}},"C600":{"article":"4001","depth":{"q":"400","u":"mm"},"width":{"q":"600","u":"mm"}},"C900":{"article":"4002","depth":{"q":"400","u":"mm"},"width":{"q":"900","u":"mm"}},"C900D":{"article":"4003","depth":{"q":"500","u":"mm"},"width":{"q":"900","u":"mm"}}}}},"version":"1.0.0"}';
const PIN = { definition: 'example.org/test/cabinet@1.0.0', digest: digest(CABINET) };
const BODY = digest('body');
const key = (id: string) => `ifcxparam::value::org.example::test.cabinet::${id}`;
const stated = (values: Readonly<Record<string, unknown>>) => Object.fromEntries(Object.entries(values).map(([id, value]) => [key(id), value]));

export interface CabinetFile {
  /** Without a type, the occurrence states every value itself. */
  typed?: boolean;
  own?: Readonly<Record<string, unknown>>;
  definition?: string;
  /** False for a body the file does not mark as evaluated. */
  baked?: boolean;
}

/** Two types of the cabinet, of the rows C600 and C900D, and one occurrence of the first. */
export function cabinetFile({ typed = true, own = {}, definition = CABINET, baked = true }: CabinetFile = {}): string {
  const pin = { ...PIN, digest: digest(definition) };
  const type = (path: string, row: string, depth: number) => ({
    path, attributes: { 'bsi::ifc::class': { code: 'IfcFurnitureType' }, 'bsi::ifc::prop::Name': path, 'ifcxparam::ref': pin, 'ifcxparam::row': row, ...stated({ depth }) },
  });
  return JSON.stringify({
    header: { ifcxVersion: 'ifcx_alpha' },
    data: [
      { path: 'project', attributes: { 'bsi::ifc::class': { code: 'IfcProject' } }, children: { storey: 'storey', [`definition:${pin.digest.slice(7)}`]: 'definition' } },
      { path: 'definition', attributes: { 'ifcxparam::definition': definition } },
      { path: 'storey', attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey' } }, children: { cabinet: 'cabinet', wall: 'wall' } },
      ...(typed ? [type('Narrow', 'C600', 0.4), type('Deep', 'C900D', 0.5)] : []),
      {
        path: 'cabinet', ...(typed ? { inherits: { furnitureType: 'Narrow' } } : {}), children: { Body: 'body' },
        attributes: {
          'bsi::ifc::class': { code: 'IfcFurniture' }, 'ifcxparam::ref': pin, ...stated(own),
          ...(baked ? { 'ifcxparam::derived': { outputDigest: { Body: BODY } } } : {}),
        },
      },
      {
        path: 'body', attributes: {
          'usd::usdgeom::mesh': { points: [[0, 0, 0], [0.6, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] },
          ...(baked ? { 'ifcxparam::baked': { outputDigest: BODY } } : {}),
        },
      },
      { path: 'wall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'usd::usdgeom::mesh': { points: [[0, 0, 0], [5, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } },
    ],
  });
}

export async function openCabinet(file?: CabinetFile): Promise<{ scene: ParametricScene; occurrence: ParametricOccurrence }> {
  const { parametric } = await parseIfcx(new TextEncoder().encode(cabinetFile(file)).buffer as ArrayBuffer, { retainParametric: true });
  const [expressId] = parametric?.expressIds ?? [];
  const occurrence = expressId === undefined ? undefined : parametric?.occurrence(expressId);
  if (!parametric || !occurrence) throw new Error('The cabinet file has no parametric occurrence');
  return { scene: parametric, occurrence };
}

type Answer = Awaited<ReturnType<Evaluator['evaluate']>>;

/** Answers with a triangle as wide as the cabinet, and keeps the values it was asked for. */
export class CabinetEvaluator implements Evaluator {
  readonly asked: Record<string, unknown>[] = [];
  /** Waited for before an answer. */
  gate: Promise<unknown> = Promise.resolve();
  answer?: Answer;
  async evaluate(request: EvaluationRequest): Promise<Answer> {
    const values = JSON.parse(request.valuesJson) as { width?: number };
    this.asked.push(values);
    await this.gate;
    return this.answer ?? {
      status: 'ok', sourceHash: digest(request.valuesJson), records: { representations: { Body: [{}] } },
      meshes: [{ name: 'Body', positions: new Float64Array([0, 0, 0, values.width ?? 0.6, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }],
    };
  }
}

/** The extent of meshes along x. */
export const reach = (meshes: readonly { positions: Float32Array }[]) =>
  Math.max(...meshes.flatMap(({ positions }) => [...positions].filter((_, index) => index % 3 === 0)));
