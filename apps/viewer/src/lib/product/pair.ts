// SPDX-License-Identifier: MPL-2.0
import schemas from './schemas.json' with { type: 'json' };

/** The development pilot accepts only its own exact paired-product snapshots and ordered deltas. */
export const maxLayers = 32;
export type Side = 'A' | 'B';
export type Counts = Partial<Record<Side, number>>;
export const paths = { A: '7123d101-382e-4867-9033-8291bf64d9a1', B: '7123d101-382e-4867-9033-8291bf64d9a2' };
const typePath = '7123d101-382e-4867-9033-8291bf64d9a3';
const projectPath = '7123d101-382e-4867-9033-8291bf64d9a4';
const prefix = 'ifcxparam::value::org.example::hvac.splitter-silencer::';
export const key = prefix + 'splitters';
const REF = 'ifcxparam::ref';
const DERIVED = 'ifcxparam::derived';
const cls = (code: string) => ({
  code,
  uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/' + code,
});
const header = (id: string) => ({
  header: {
    id,
    author: 'IFC-Lite product study',
    ifcxVersion: 'ifcx_alpha',
    dataVersion: '1.0.0',
    timestamp: '2026-12-12T00:00:00Z',
  },
  imports: [],
  schemas,
});
export interface ProductNode {
  path: string;
  attributes: Record<string, unknown>;
  inherits?: Record<string, string>;
  children?: Record<string, string>;
}
export interface Result {
  body: ProductNode;
  stamp: {
    sourceHash: string;
    inputsHash: string;
    outputDigest: { Body: string };
    ports: Record<string, unknown>;
  };
  presentation: {
    checks: Record<string, string>;
    derived: {
      widthMm: number;
      heightMm: number;
      lengthMm: number;
      gap: number;
      mass: number;
      articleNumber: string;
    };
    records: { representations: { Body: { block?: { y: [number, number] } }[] } };
  };
}
export type Engine = (input: string) => string;
function call(engine: Engine, input: object) {
  const reply = JSON.parse(engine(JSON.stringify(input)));
  if (reply.error) throw new Error(reply.error);
  return reply;
}
export function fixture(engine: Engine, original = false, typeValues: Record<string, number> = {}) {
  const description: { pin: { digest: string }; path: string; canonical: string } = call(engine, {
    describe: true,
    original,
  });
  const type: ProductNode = {
    path: typePath,
    attributes: { 'bsi::ifc::class': cls('IfcDuctSilencer'), [REF]: description.pin },
  };
  for (const [name, value] of Object.entries(typeValues)) type.attributes[prefix + name] = value;
  const { manufacturer, uri } = JSON.parse(description.canonical);
  type.attributes['ifcxparam::catalog'] = { manufacturer, uri };
  const definition = {
    path: description.path,
    attributes: { 'ifcxparam::definition': description.canonical },
  };
  const project = {
    path: projectPath,
    attributes: {
      'bsi::ifc::class': cls('IfcProject'),
      'ifcxparam::bakeProfile': { representations: ['Body'] },
    },
    children: {
      ...paths,
      silencerType: typePath,
      ['definition:' + description.pin.digest.slice(7)]: definition.path,
    },
  };
  function occurrence(side: Side, n?: number): ProductNode {
    return {
      path: paths[side],
      inherits: { ductSilencerType: type.path },
      attributes: {
        'bsi::ifc::class': cls('IfcDuctSilencer'),
        'bsi::ifc::prop::Name': 'Silencer ' + side,
        'usd::xformop': {
          transform: [
            [1, 0, 0, 0],
            [0, 1, 0, 0],
            [0, 0, 1, 0],
            [0, side === 'A' ? 0 : 1.4, 0, 1],
          ],
        },
        ...(n === undefined ? {} : { [key]: n }),
      },
    };
  }
  function evaluate(node: ProductNode): Result {
    const result: Result = call(engine, { original, type, occurrence: node });
    if (!result.stamp?.outputDigest.Body || !result.body?.path || !result.presentation?.records)
      throw new Error('Incomplete bake');
    return result;
  }
  function build(input: Counts) {
    const counts = Object.freeze({ ...input });
    const bodies = new Map<string, ProductNode>();
    const results = {} as Record<Side, Result>;
    const data: ProductNode[] = [project, definition, type];
    for (const side of ['A', 'B'] as const) {
      const node = occurrence(side, counts[side]);
      const result = evaluate(node);
      const d = result.presentation.derived;
      results[side] = result;
      node.children = { Body: result.body.path };
      node.attributes[DERIVED] = result.stamp;
      Object.assign(type.attributes, {
        'bsi::ifc::prop::Width': d.widthMm / 1000,
        'bsi::ifc::prop::Height': d.heightMm / 1000,
        'bsi::ifc::prop::Length': d.lengthMm / 1000,
      });
      bodies.set(result.body.path, result.body);
      data.push(node);
    }
    data.push(...bodies.values());
    const file = JSON.stringify({ ...header('portable-silencers'), data });
    return { file, results, data, counts, layerCount: 1 };
  }
  return { build, occurrence, evaluate, type };
}
export type Snapshot = ReturnType<ReturnType<typeof fixture>['build']>;
export function edit(make: ReturnType<typeof fixture>, base: Snapshot, side: Side, n: number) {
  if (!Number.isInteger(n)) throw new Error('Missing or invalid splitter count');
  if (base.layerCount >= maxLayers) throw new Error('Product stack full. Reopen the saved snapshot to continue.');
  if (base.counts[side] === n) throw new Error('Refusing unchanged product layer');
  const next = make.build({ ...base.counts, [side]: n });
  next.layerCount = base.layerCount + 1;
  const { stamp, body } = next.results[side];
  const data: ProductNode[] = [
    { path: paths[side], attributes: { [key]: n, [DERIVED]: stamp }, children: { Body: body.path } },
  ];
  if (!base.data.some((node) => node.path === body.path)) data.push(body);
  const layerSchemas = Object.fromEntries(
    data.flatMap((node) => Object.keys(node.attributes)).map((k) => [k, schemas[k as keyof typeof schemas]]),
  );
  const delta = JSON.stringify({
    ...header(
      'silencer-' +
        side +
        '-' +
        n +
        '-from-' +
        (base.counts.A ?? 'default') +
        '-' +
        (base.counts.B ?? 'default'),
    ),
    schemas: layerSchemas,
    data,
  });
  return { next, delta };
}
/** Replay every layer and reject any extra, stale or altered data before a write. */
export function restore(make: ReturnType<typeof fixture>, layers: string[]) {
  if (!layers.length || layers.length > maxLayers || layers.some((s) => s.length > 262144))
    throw new Error('Unsupported product stack');
  const counts: Counts = {};
  const base = JSON.parse(layers[0]);
  for (const side of ['A', 'B'] as const) {
    const n = base.data.find((v: ProductNode) => v.path === paths[side])?.attributes[key];
    if (n !== undefined) counts[side] = n;
  }
  let state = make.build(counts);
  if (state.file !== layers[0]) throw new Error('Unrecognized product snapshot or altered bake');
  for (const layer of layers.slice(1)) {
    const node = JSON.parse(layer).data[0];
    const side = node.path === paths.A ? 'A' : 'B';
    const { next, delta } = edit(make, state, side, node.attributes[key]);
    if (delta !== layer) throw new Error('Unrecognized product layer');
    state = next;
  }
  return state;
}
