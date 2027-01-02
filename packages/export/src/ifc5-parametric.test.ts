/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14872: a full IFCX export keeps the parametric data of what the session did not change, and says where it does not. */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { GeometryResult } from '@ifc-lite/geometry';
import { readExportScene, type ExportElement, type IfcxFile, type IfcxNode, type ParamDiagnostic } from '@ifc-lite/ifcx';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { buildIfcxDataStore, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { Ifc5Exporter } from './ifc5-exporter.js';
import type { Ifc5ExportOptions } from './ifc5-types.js';

const text = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
/** Two instances with their values on themselves. */
const SLICE = text('apps/viewer/public/samples/param-slice.ifcx');
/** Three basins and an elbow on a storey, with their values on three types that nothing lists. */
const CATALOGUE = text('tests/vectors/ifcx-param/catalog-products.ifcx');

const PARAM = 'ifcxparam::';
const DEPTH = 'ifcxparam::value::org.example::sanitary.wall-basin::depth';

async function open(content: string) {
  const buffer = new TextEncoder().encode(content).buffer as ArrayBuffer;
  const said: ParamDiagnostic[] = [];
  const parsed = await parseIfcx(buffer, { onParamDiagnostic: (diagnostic) => said.push(diagnostic) });
  const store: IfcDataStore = buildIfcxDataStore(parsed, buffer);
  const idOf = (name: string): number => Array.from(store.entities.expressId).find((id) => store.entities.getName(id) === name)!;
  const diagnostics = said.map(({ path, status, code, message }) => [path, status, code, message].join(' ')).sort();
  return { parsed, store, idOf, geometry: { meshes: parsed.meshes } as unknown as GeometryResult, diagnostics };
}
type Model = Awaited<ReturnType<typeof open>>;

const exported = ({ store, geometry }: Model, options: Ifc5ExportOptions = {}, view?: MutablePropertyView) =>
  new Ifc5Exporter(store, geometry, view).export({ onlyKnownProperties: false, ...options });
const namesOf = (elements: readonly { name: string }[]): string[] => elements.map(({ name }) => name).sort();

/** What the nodes of a file state as parametric data, by path. */
function parametric(content: string): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const { path, attributes } of (JSON.parse(content) as IfcxFile).data) {
    const own = Object.entries(attributes ?? {}).filter(([key]) => key.startsWith(PARAM));
    if (own.length) out[path] = { ...out[path], ...Object.fromEntries(own) };
  }
  return out;
}

/** Every drawn mesh with its element, colour and points, to a tenth of a millimetre. */
function drawn({ parsed }: Model): string[] {
  const round = (value: number): string => (Math.round(value * 1e4) / 1e4 + 0).toFixed(4);
  return parsed.meshes.map((mesh) => {
    const origin = (mesh as { origin?: readonly number[] }).origin ?? [0, 0, 0];
    return [parsed.idToPath.get(mesh.expressId), mesh.color.map(round), Array.from(mesh.positions, (v, i) => round(v + origin[i % 3])), Array.from(mesh.indices)].join('|');
  }).sort();
}

/** The nodes of a file, changed. */
function changed(source: string, change: (data: IfcxNode[], at: (name: string) => IfcxNode) => void): string {
  const file = JSON.parse(source) as IfcxFile;
  change(file.data, (name) => {
    const path = file.data.map(({ children }) => children?.[name]).find(Boolean);
    return file.data.find((node) => node.path === path)!;
  });
  return JSON.stringify(file);
}

/** The element as a reader of the stored inputs has it. */
const elementAt = (content: string, name: string): ExportElement | undefined =>
  readExportScene([JSON.parse(content) as IfcxFile]).elements.find((element) => element.name === name);

/** RFC 8785 for the plain values of the samples, which the digests are made of. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join()}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, member]) => `${JSON.stringify(key)}:${canonical(member)}`).join()}}`;
}
const digestOf = (json: string): string => `sha256-${createHash('sha256').update(json).digest('hex')}`;

/** The handle with a property of its definition in m4, which IFC has no measure for. All of its stamps fit. */
const WITHOUT_MEASURE = changed(SLICE, (data, at) => {
  const key = 'org.example::prop::Stiffness';
  const attributes = at('handle').attributes!;
  const pin = attributes['ifcxparam::ref'] as { definition: string; digest: string };
  const document = at(`definition:${pin.digest.slice('sha256-'.length)}`);
  const json = canonical({ ...JSON.parse(document.attributes![`${PARAM}definition`] as string), properties: { [key]: { op: 'lit', args: [1, { m: 4 }] } } });
  const digest = digestOf(json);
  document.attributes = { [`${PARAM}definition`]: json };
  const { children } = data.find((node) => node.children?.handle)!;
  delete children![`definition:${pin.digest.slice('sha256-'.length)}`];
  children![`definition:${digest.slice('sha256-'.length)}`] = document.path;
  Object.assign(attributes, { [key]: 1, 'ifcxparam::ref': { ...pin, digest } });
  const inputs = Object.fromEntries(Object.entries(attributes).filter(([name]) => name === 'ifcxparam::ref' || name.startsWith(`${PARAM}value::`)));
  const derived = attributes['ifcxparam::derived'] as { dependencies: object };
  attributes['ifcxparam::derived'] = {
    ...derived, inputsHash: digestOf(canonical({ v: 'ifcx-param-inputs/1', attributes: inputs })), dependencies: { ...derived.dependencies, definition: digest },
  };
});

describe('an IFCX export of parametric elements (#14872)', () => {
  it.each([['values on the elements', SLICE, 4], ['values on types', CATALOGUE, 7]])('%s: an unedited model reads again as it was', async (_, source, shapes) => {
    const model = await open(source);
    const { content, stats } = exported(model);
    expect(stats.parametricDataLeftOut).toEqual([]);
    expect(parametric(content)).toEqual(parametric(source));
    const again = await open(content);
    expect(again.diagnostics).toEqual(model.diagnostics);
    expect(again.diagnostics.join()).not.toMatch(/invalid|stale/);
    expect(drawn(again)).toEqual(drawn(model));
    expect(stats.meshCount).toBe(shapes);
    // The set of stored inputs is read from the inputs, and not written a second time.
    expect(content).not.toContain('IfcxParam_Values');
    const inputs = ({ store, parsed }: Model, path: string) => store.properties.getForEntity(parsed.pathToId.get(path)!).find(({ name }) => name === 'IfcxParam_Values')?.properties;
    for (const path of model.parsed.pathToId.keys()) expect(inputs(again, path), path).toEqual(inputs(model, path));
    // A second export has the same again.
    expect(parametric(exported(again).content)).toEqual(parametric(source));
  });

  it('keeps the declarations of the keys', async () => {
    const { schemas } = JSON.parse(exported(await open(CATALOGUE)).content) as IfcxFile;
    const source = (JSON.parse(CATALOGUE) as IfcxFile).schemas;
    for (const key of ['ifcxparam::ref', 'ifcxparam::derived', 'ifcxparam::baked', 'ifcxparam::definition', 'org.example::prop::NominalDiameter']) {
      expect(schemas[key], key).toEqual(source[key]);
    }
  });

  it('an edited element has none and is named, the others keep theirs', async () => {
    const model = await open(CATALOGUE);
    const view = new MutablePropertyView(model.store.properties, 'm');
    const id = model.idOf('Basin_1');
    view.setProperty(id, 'Pset_X', 'Note', 'edited');
    const { content, stats } = exported(model, {}, view);
    expect(namesOf(stats.parametricDataLeftOut)).toEqual(['Basin_1']);
    const { [model.store.entities.getGlobalId(id)]: _, ...others } = parametric(CATALOGUE);
    expect(parametric(content)).toEqual(others);
    const again = await open(content);
    expect(again.diagnostics).toEqual(model.diagnostics.filter((line) => !line.startsWith(model.store.entities.getGlobalId(id))));
    const shown = (of: Model): string[] => [...new Set(drawn(of).map((line) => line.split('|')[0]))];
    expect(shown(again)).toEqual(shown(model));
    // Without the edits the element is the one of the source.
    expect(exported(model, { applyMutations: false }, view).stats.parametricDataLeftOut).toEqual([]);
  });

  it('an edited type takes the data of its occurrences', async () => {
    const model = await open(CATALOGUE);
    const view = new MutablePropertyView(model.store.properties, 'm');
    const type = (JSON.parse(CATALOGUE) as IfcxFile).data.find(({ attributes }) => attributes?.['ifcxparam::row'] === 'B600')!;
    view.setProperty(model.parsed.pathToId.get(type.path)!, 'Pset_X', 'Note', 'edited');
    const { content, stats } = exported(model, {}, view);
    expect(namesOf(stats.parametricDataLeftOut)).toEqual(['Basin_1', 'Basin_2']);
    expect(parametric(content)[type.path]).toBeUndefined();
  });

  it('an element drawn in another place has none and stays where it is drawn', async () => {
    const model = await open(SLICE);
    const moved = model.idOf('basin');
    const meshes = model.parsed.meshes.map((mesh) => mesh.expressId === moved ? { ...mesh, positions: mesh.positions.map((v, i) => i % 3 === 0 ? v + 0.01 : v) } : mesh);
    const { content, stats } = exported({ ...model, geometry: { meshes } as unknown as GeometryResult });
    expect(namesOf(stats.parametricDataLeftOut)).toEqual(['basin']);
    const left = ({ parsed, idOf }: Model): number => Math.min(...parsed.meshes.filter(({ expressId }) => expressId === idOf('basin'))
      .flatMap(({ positions }) => Array.from(positions).filter((_, i) => i % 3 === 0)));
    expect(left(await open(content))).toBeCloseTo(left(model) + 0.01, 4);
  });

  it('an element drawn in another colour keeps its data and has that colour', async () => {
    const model = await open(SLICE);
    const id = model.idOf('basin');
    const meshes = model.parsed.meshes.map((mesh) => mesh.expressId === id ? { ...mesh, color: [0.25, 0.5, 0.75, 0.5] } : mesh);
    const { content, stats } = exported({ ...model, geometry: { meshes } as unknown as GeometryResult });
    expect(stats.parametricDataLeftOut).toEqual([]);
    const again = await open(content);
    expect(again.parsed.meshes.filter(({ expressId }) => expressId === again.idOf('basin')).map(({ color }) => color)).toEqual([[0.25, 0.5, 0.75, 0.5]]);
    expect(again.diagnostics).toEqual(model.diagnostics);
  });

  it('an element drawn opaque does not take the opacity of its type', async () => {
    const model = await open(changed(CATALOGUE, (data) => {
      const type = data.find(({ attributes }) => attributes?.['ifcxparam::row'] === 'B600')!;
      Object.assign(type.attributes!, { 'bsi::ifc::presentation::diffuseColor': [0.1, 0.2, 0.3], 'bsi::ifc::presentation::opacity': 0.5 });
    }));
    const id = model.idOf('Basin_1');
    const meshes = model.parsed.meshes.map((mesh) => mesh.expressId === id ? { ...mesh, color: [0.25, 0.5, 0.75, 1] } : mesh);
    const { content, stats } = exported({ ...model, geometry: { meshes } as unknown as GeometryResult });
    expect(stats.parametricDataLeftOut).toEqual([]);
    const again = await open(content);
    const coloursOf = (name: string) => again.parsed.meshes.filter(({ expressId }) => expressId === again.idOf(name)).map(({ color }) => color);
    expect(coloursOf('Basin_1')).toEqual([[0.25, 0.5, 0.75, 1]]);
    expect(coloursOf('Basin_2')).toEqual([[0.1, 0.2, 0.3, 0.5]]);
  });

  it.each(['its own node', 'a child without a class'])('an element with stored shapes and another mesh on %s keeps all of its geometry', async (place) => {
    const mesh = { points: [[0, 0, 0], [5, 0, 5], [0, 5, 5]], faceVertexIndices: [0, 1, 2] };
    const model = await open(changed(SLICE, (data, at) => {
      const basin = at('basin');
      basin.attributes = Object.fromEntries(Object.entries(basin.attributes!).filter(([key]) => !key.startsWith(PARAM)));
      if (place === 'its own node') basin.attributes['usd::usdgeom::mesh'] = mesh;
      else {
        basin.children!.Extra = 'extra';
        data.push({ path: 'extra', attributes: { 'usd::usdgeom::mesh': mesh } });
      }
    }));
    const shape = ({ parsed, idOf }: Model) => {
      const meshes = parsed.meshes.filter(({ expressId }) => expressId === idOf('basin'));
      const reach = [0, 1, 2].map((axis) => Math.max(...meshes.flatMap((part) => {
        const origin = (part as { origin?: readonly number[] }).origin ?? [0, 0, 0];
        return Array.from(part.positions).filter((_, i) => i % 3 === axis).map((value) => value + origin[axis]);
      })));
      return { corners: meshes.reduce((sum, { indices }) => sum + indices.length, 0), reach };
    };
    const { content } = exported(model);
    const [before, after] = [shape(model), shape(await open(content))];
    expect(after.corners).toBe(before.corners);
    after.reach.forEach((value, axis) => expect(value).toBeCloseTo(before.reach[axis], 3));
    expect(Math.max(...after.reach)).toBeGreaterThan(4);
  });

  it('inputs that no longer fit the stamps are not written', async () => {
    const model = await open(changed(SLICE, (_, at) => { at('basin').attributes![DEPTH] = 0.5; }));
    const { content, stats } = exported(model);
    expect(namesOf(stats.parametricDataLeftOut)).toEqual(['basin']);
    expect(content).not.toContain(DEPTH);
  });

  it('a value that only IFC cannot hold is no reason to leave the data out', async () => {
    expect(elementAt(WITHOUT_MEASURE, 'handle')?.fault?.code).toBe('value');
    const { content, stats } = exported(await open(WITHOUT_MEASURE));
    expect(stats.parametricDataLeftOut).toEqual([]);
    expect(parametric(content)).toEqual(parametric(WITHOUT_MEASURE));
  });

  it('keeps the material edge of an element', async () => {
    const material = (JSON.parse(SLICE) as IfcxFile).data.find(({ attributes }) => (attributes?.['bsi::ifc::material'] as { code?: string } | undefined)?.code === 'CERAMIC')!;
    const source = changed(SLICE, (_, at) => { at('basin').inherits = { material: material.path }; });
    expect(elementAt(source, 'basin')?.material).toBe(material.path);
    const { content, stats } = exported(await open(source));
    expect(stats.parametricDataLeftOut).toEqual([]);
    expect(elementAt(content, 'basin')).toMatchObject({ fault: undefined, material: material.path });
    expect((JSON.parse(content) as IfcxFile).data.find(({ path }) => path === material.path)).toEqual(material);
  });

  it('what hangs below an instance stays in its place, also under the name of a stored shape', async () => {
    const triangle = { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] };
    const model = await open(changed(SLICE, (data, at) => {
      at('basin').attributes!['usd::xformop'] = { transform: [[0, 1, 0, 0], [-1, 0, 0, 0], [0, 0, 1, 0], [0.5, 2, 1, 1]] };
      at('basin').children!.Shelf = 'shelf';
      data.push({ path: 'shelf', attributes: {
        'bsi::ifc::class': { code: 'IfcFurniture', uri: 'x' }, 'bsi::ifc::prop::Name': 'Body', 'usd::usdgeom::mesh': triangle,
        'usd::xformop': { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 3, 1]] },
      } });
    }));
    const { content, stats } = exported(model);
    expect(stats.parametricDataLeftOut).toEqual([]);
    const again = await open(content);
    expect(drawn(again)).toEqual(drawn(model));
    expect(again.diagnostics).toEqual(model.diagnostics);
  });

  it.each<[string, (model: Model) => Ifc5ExportOptions, string[]]>([
    ['without geometry', () => ({ includeGeometry: false }), ['basin', 'handle']],
    ['without properties', () => ({ includeProperties: false }), ['basin', 'handle']],
    ['without the project, which has the definitions', ({ idOf }) => ({ visibleOnly: true, isolatedEntityIds: new Set([idOf('basin')]) }), ['basin']],
  ])('%s there is none, and each element is named', async (_, options, names) => {
    const model = await open(SLICE);
    const { content, stats } = exported(model, options(model));
    expect(namesOf(stats.parametricDataLeftOut)).toEqual(names);
    expect(parametric(content)).toEqual({});
  });
});
