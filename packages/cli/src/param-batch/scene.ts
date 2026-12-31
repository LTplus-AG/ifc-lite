/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The IFCX files of a batch. Each is complete: the project with the definition and the package in it, one storey, and
 * for each row a type node, an occurrence with its derived record, and the baked nodes.
 */

import { createHash } from 'node:crypto';
import { uuidV5 } from '@ifc-lite/encoding';
import { canonicalStringify, IFCX_VERSION, storedBakeDiagnostics, type IfcxFile, type IfcxNode } from '@ifc-lite/ifcx';
import type { IfcxParamBakedChild } from '@ifc-lite/wasm/ifcx-param';
import { InputError } from '../param/json-input.js';
import type { BatchDefinition } from './definition.js';
import { checkProperty, propertySchema, schemasFor, type Schema } from './schemas.js';

type Attributes = Record<string, unknown>;

/** The identity namespaces of ifcx-param (`spec/transforms-identity.md`) and of URLs (RFC 9562). */
const IDENTITY = '6694cf7f-4e93-5e1a-b699-8a6a365d411b';
const URLS = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';
/** Metres between the bodies of two occurrences, which stand in a line along x. */
const GAP = 0.5;

/** Why two results that have to be equal can differ. */
export const VERSIONS = 'Are the evaluator and the kernel of the same version of ifcx-param?';

export const digestOf = (value: unknown): string => `sha256-${createHash('sha256').update(canonicalStringify(value)).digest('hex')}`;

/** What the inputs of a node hash to: the pin, the row and the stored values. */
export function inputsHash(attributes: Readonly<Attributes>): string {
  const stated = Object.entries(attributes).filter(([key]) => key === 'ifcxparam::ref' || key === 'ifcxparam::row' || /^ifcxparam::(?:value|slot|bind)::/.test(key));
  return digestOf({ v: 'ifcx-param-inputs/1', attributes: Object.fromEntries(stated) });
}

const ifcClass = (code: string) => ({ code, uri: `https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/${code}` });

/** `IfcTank` gives `tankType`, the edge through which an occurrence inherits its type. */
const typeEdge = (code: string): string => `${code.charAt(3).toLowerCase()}${code.slice(4)}Type`;

export interface EvaluatedRow {
  row: string;
  /** The attributes the evaluator expands the row to. */
  type: Attributes;
  properties: Attributes;
  ports?: Attributes;
  sourceHash: string;
  children: readonly IfcxParamBakedChild[];
  /** The materials of the row. */
  materials: readonly Material[];
}

/** A material node, by the URI of its dictionary entry. */
export interface Material { path: string; uri: string }

export const materialOf = (uri: string): Material => ({ path: uuidV5(URLS, uri), uri });

export interface Scene {
  /** The points of the file so far, and those the bodies would add that are not in it yet. */
  points(more?: readonly IfcxParamBakedChild[]): number;
  /** Adds a row and returns the paths of its two nodes. */
  add(row: EvaluatedRow, timestamp: string, limit: number): { type: string; occurrence: string } | undefined;
  /** The file, checked: every digest in it is computed again from the stored bytes. The next row starts another
   * file of the same project, and stands beside the last one of this file. */
  finish(timestamp: string, part: number): IfcxFile;
}

function bytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value));
  } catch (error) {
    if (error instanceof RangeError) throw new InputError('An IFCX record exceeds the JSON string limit');
    throw error;
  }
}

const pointsOf = ({ mesh }: IfcxParamBakedChild): number => mesh.positions.length / 3;

function bakedNode({ name, path, outputDigest, invisible, mesh }: IfcxParamBakedChild, materials: readonly Material[]): IfcxNode {
  const points = Array.from({ length: mesh.positions.length / 3 }, (_, i) => [...mesh.positions.subarray(i * 3, i * 3 + 3)]);
  const attributes = {
    'usd::usdgeom::mesh': { faceVertexIndices: [...mesh.indices], points },
    ...(invisible && { 'usd::usdgeom::visibility': { visibility: 'invisible' } }),
  };
  const node = (inherits: Record<string, string>): IfcxNode => ({ path, ...(Object.keys(inherits).length > 0 && { inherits }), attributes: { ...attributes, 'ifcxparam::baked': { outputDigest } } });
  if (materials.length === 0) return node({});
  // The kernel does not name the material of a body, and its digest covers the edge to it.
  const edges = [{}, ...materials.map((material) => ({ material: material.path }))];
  const inherits = edges.find((edge) => digestOf({ attributes, inherits: edge }) === outputDigest);
  if (inherits === undefined) throw new InputError(`the digest of ${name} fits no material of the row. ${VERSIONS}`);
  return node(inherits);
}

/** The extent of the visible bodies along x. */
function extent(children: readonly IfcxParamBakedChild[]): [number, number] {
  let [low, high] = [Infinity, -Infinity];
  for (const { invisible, mesh } of children) {
    if (invisible) continue;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      low = Math.min(low, mesh.positions[i]!);
      high = Math.max(high, mesh.positions[i]!);
    }
  }
  return low <= high ? [low, high] : [0, 0];
}

export function createScene(definition: BatchDefinition, pack: { id: string; text: string; digest: string; properties: Readonly<Record<string, Schema>>; propertyTypes: ReadonlyMap<string, string> }, evaluator: string): Scene {
  const named = (what: string) => uuidV5(URLS, `urn:ifc-lite:param-batch:${pack.id}:${what}`);
  const documents = [definition, pack].map(({ digest, text }) => ({ digest, text, path: uuidV5(IDENTITY, `definition/${digest}`) }));
  const emptyFile = () => ({ occurrences: Object.create(null) as Record<string, string>, bytes: 0, keys: new Set<string>(), nodes: [] as IfcxNode[], shared: new Set<string>(), points: 0, placements: [] as [string, number][] });
  /** What every file of the batch starts with. */
  const root = (occurrences: Record<string, string>): IfcxNode[] => [
    {
      path: named('project'),
      children: { Products: named('storey'), ...Object.fromEntries(documents.map(({ digest, path }) => [`definition:${digest.slice('sha256-'.length)}`, path])) },
      attributes: { 'bsi::ifc::class': ifcClass('IfcProject'), 'ifcxparam::bakeProfile': { representations: definition.profile } },
    },
    { path: named('storey'), children: occurrences, attributes: { 'bsi::ifc::class': ifcClass('IfcBuildingStorey') } },
    ...documents.map(({ path, text }) => ({ path, attributes: { 'ifcxparam::definition': text } })),
  ];
  const schemas: Record<string, Schema> = { ...Object.fromEntries(definition.inputKeys), ...pack.properties };
  let file = emptyFile();
  let x = 0;

  function assemble(occurrences: Record<string, string>, nodes: IfcxNode[], timestamp: string, part: number, placements: readonly [string, number][]): IfcxFile {
    const data = [...root(occurrences), ...nodes];
    return {
      // Another version of a document, part, placement or row set is another file.
      header: { id: named(`file:${digestOf([definition.digest, pack.digest, evaluator, part, placements])}`), ifcxVersion: IFCX_VERSION, dataVersion: '1.0.0', author: 'ifc-lite param batch', timestamp },
      imports: [],
      schemas: schemasFor(data.flatMap((node) => Object.keys(node.attributes ?? {})), schemas),
      data,
    };
  }

  // Count each new record once. The file id has fixed width. Adding a child or
  // schema contributes its JSON member and a comma, except for the first child.
  function fits(start: number, row: string, path: string, timestamp: string, limit: number): boolean {
    if (!start) {
      const empty = assemble({}, [], timestamp, 0, []);
      file.bytes = bytes(empty) + 1; // trailing newline
      file.keys = new Set(Object.keys(empty.schemas));
    }
    let size = file.bytes + bytes({ [row]: path }) - (start ? 1 : 2);
    const keys = new Set<string>();
    for (const node of file.nodes.slice(start)) {
      size += 1 + bytes(node);
      for (const key of Object.keys(node.attributes ?? {})) if (!file.keys.has(key)) keys.add(key);
    }
    for (const [key, schema] of Object.entries(schemasFor(keys, schemas))) size += bytes({ [key]: schema }) - 1;
    if (size > limit) return false;
    file.bytes = size;
    for (const key of keys) file.keys.add(key);
    return true;
  }

  /** Rows of one shape share a baked node, since its path is its digest, and rows of one material its node. */
  const once = (path: string, node: () => IfcxNode): boolean => {
    if (file.shared.has(path)) return false;
    file.shared.add(path);
    file.nodes.push(node());
    return true;
  };

  return {
    points(more = []) {
      const unseen = new Map(more.filter((child) => !file.shared.has(child.path)).map((child) => [child.path, child]));
      return [...unseen.values()].reduce((n, child) => n + pointsOf(child), file.points);
    },
    add({ row, type, properties, ports, sourceHash, children, materials }, timestamp, limit) {
      const start = file.nodes.length;
      const points = file.points;
      const placed = (on: 'type' | 'occurrence') => Object.fromEntries(Object.entries(properties).filter(([key]) => definition.occurrenceProperties.has(key) === (on === 'occurrence')));
      for (const [key, value] of Object.entries(properties)) {
        const schema = propertySchema(value, pack.propertyTypes.get(key));
        if (schema === undefined) throw new InputError(`the property ${key} has a value of an unknown kind`);
        checkProperty(key, schema);
        schemas[key] = schema;
      }
      const typePath = named(`type:${row}`);
      const path = named(`occurrence:${row}`);
      const code = ifcClass(definition.class);
      file.nodes.push({
        path: typePath,
        attributes: { 'bsi::ifc::class': code, ...type, ...(definition.ifc.type && { 'ifcxparam::ifc': { type: definition.ifc.type } }), ...placed('type') },
      });
      const [low, high] = extent(children);
      const tx = Math.round((x - low) * 1000) / 1000;
      file.nodes.push({
        path,
        inherits: { [typeEdge(definition.class)]: typePath },
        children: Object.fromEntries(children.map((child) => [child.name, child.path])),
        attributes: {
          'bsi::ifc::class': code,
          'usd::xformop': { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [tx, 0, 0, 1]] },
          'ifcxparam::derived': {
            inputsHash: inputsHash(type), sourceHash, bakeProfileDigest: definition.bakeProfileDigest,
            ...(definition.readsHandedness && { context: { handedness: 'normal' } }),
            dependencies: { definition: definition.digest, uses: {}, packages: {} },
            outputDigest: Object.fromEntries(children.map((child) => [child.name, child.outputDigest])),
            ...(definition.hasPorts && { ports: ports ?? {}, portsDigest: digestOf({ v: 'ifcx-param-ports/1', ports: ports ?? {} }) }),
            evaluator, language: definition.language,
          },
          ...(definition.ifc.occurrence && { 'ifcxparam::ifc': { occurrence: definition.ifc.occurrence } }),
          ...placed('occurrence'),
        },
      });
      for (const { path: node, uri } of materials) once(node, () => ({ path: node, attributes: { 'bsi::ifc::material': { code: uri.split('/').filter(Boolean).at(-1), uri } } }));
      for (const child of children) if (once(child.path, () => bakedNode(child, materials))) file.points += pointsOf(child);
      if (!fits(start, row, path, timestamp, limit)) {
        for (const node of file.nodes.splice(start)) file.shared.delete(node.path);
        file.points = points;
        return undefined;
      }
      x += high - low + GAP;
      file.occurrences[row] = path;
      file.placements.push([row, tx]);
      return { type: typePath, occurrence: path };
    },
    finish(timestamp, part) {
      const { occurrences, nodes, placements } = file;
      file = emptyFile();
      const whole = assemble(occurrences, nodes, timestamp, part, placements);
      const wrong = storedBakeDiagnostics([whole]);
      if (wrong.length > 0) throw new InputError(`the baked file does not match its own digests: ${wrong[0]!.path} ${wrong[0]!.message}. ${VERSIONS}`);
      return whole;
    },
  };
}
