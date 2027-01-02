/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The nodes of a layer stack and of the draft on top of it, as one map a writer can change. It keeps apart what the
 * stack states, since a layer above it can replace a value or mask it but never take it back.
 */

import { composeNodes } from '../../composition.js';
import { ATTR, type ComposedNode, type IfcxFile, type IfcxNode, type IfcxSchema } from '../../types.js';
import { jcsCanonicalString } from '../jcs.js';
import { PARAM_BAKED, paramRecord } from '../inputs-hash.js';
import { valueRefs } from '../value-refs.js';
import { ParamDraftError, ParamWriteError } from './errors.js';
import { checkSchema, fixedSchema } from './schemas.js';

type Edges = Record<string, string | null>;
interface FlatNode { attributes: Record<string, unknown>; children: Edges; inherits: Edges }

export function pinnedDefinition(value: unknown): string | undefined {
  const pin = paramRecord(value);
  return typeof pin?.definition === 'string' && pin.definition && typeof pin.digest === 'string' && /^sha256-[0-9a-f]{64}$/.test(pin.digest)
    ? pin.definition : undefined;
}

const MEMBERS = ['attributes', 'children', 'inherits'] as const;
/** An undefined member is taken away, back to what is inherited. A null masks it. */
export interface NodePatch {
  path: string;
  attributes?: Readonly<Record<string, unknown>>;
  children?: Readonly<Record<string, string | null | undefined>>;
  inherits?: Readonly<Record<string, string | null>>;
}

function flatten(files: readonly IfcxFile[]): Map<string, FlatNode> {
  const nodes = new Map<string, FlatNode>();
  for (const { data } of files) for (const node of data) merge(nodes, node);
  return nodes;
}

function merge(nodes: Map<string, FlatNode>, { path, attributes, children, inherits }: NodePatch): void {
  const known = nodes.get(path);
  // Copied, since a base and its draft share the nodes of the stack.
  const edges: Edges = Object.assign(Object.create(null), known?.children);
  for (const [edge, child] of Object.entries(children ?? {})) {
    if (child === undefined) delete edges[edge];
    else edges[edge] = child;
  }
  nodes.set(path, {
    attributes: Object.fromEntries(Object.entries({ ...known?.attributes, ...attributes }).filter(([, value]) => value !== undefined)),
    children: edges, inherits: { ...known?.inherits, ...inherits },
  });
}

const same = (a: unknown, b: unknown) => a === b
  || (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null && jcsCanonicalString(a) === jcsCanonicalString(b));

/** What a layer has to state for `from` to become `to`: a null where a member is taken away. */
function difference(path: string, from: FlatNode | undefined, to: FlatNode): IfcxNode | undefined {
  const node: IfcxNode = { path };
  for (const member of MEMBERS) {
    const [before, after]: Record<string, unknown>[] = [from?.[member] ?? {}, to[member]];
    const changed = Object.entries(after).filter(([key, value]) => !(Object.hasOwn(before, key) && same(before[key], value)));
    // The caller must delete a reset input even when its previous opinion was a null mask.
    const gone = Object.keys(before).filter(key => !Object.hasOwn(after, key) && (member === 'attributes' || before[key] !== null))
      .map((key): [string, null] => [key, null]);
    if (changed.length + gone.length) Object.assign(node, { [member]: Object.fromEntries([...changed, ...gone]) });
  }
  return from && Object.keys(node).length === 1 ? undefined : node;
}

export interface DraftChange {
  /** What has to be stated, a null taking a member away. */
  nodes: IfcxNode[];
  /** Nodes of the draft alone that are gone. */
  removed: string[];
}

export class DraftScene {
  private readonly base: ReadonlyMap<string, FlatNode>;
  private readonly start: ReadonlyMap<string, FlatNode>;
  private readonly nodes: Map<string, FlatNode>;
  private readonly touched = new Set<string>();
  private readonly state?: IfcxFile;
  private composed?: Map<string, ComposedNode>;
  private parents?: Map<string, Set<string>>;
  private readonly effective = new Map<string, FlatNode>();

  /** `stack` is what the draft lies on, weakest first. `draft` is what it adds, and `state` all it holds, stack included. */
  constructor(private readonly stack: readonly IfcxFile[], content: { draft?: readonly IfcxNode[]; state?: IfcxFile } = {}) {
    if (content.state !== undefined && content.draft !== undefined) {
      throw new ParamDraftError(0, 'Supply either the draft nodes or the full state', 'invalid');
    }
    this.state = content.state;
    this.base = flatten(stack);
    if (content.state) this.start = flatten([content.state]);
    else {
      const start = new Map(this.base);
      for (const node of content.draft ?? []) merge(start, node);
      this.start = start;
    }
    this.nodes = new Map(this.start);
  }

  /**
   * Compose exactly what the caller would install. Keep the history of removed edges so a detached
   * subtree cannot reappear. Both aliases and inheritance can depend on nodes outside the edit.
   */
  compose(): Map<string, ComposedNode> {
    if (this.composed) return this.composed;
    const { nodes, removed } = this.changes(this.state ? 'draft' : 'stack');
    const gone = new Set(removed);
    const data = this.state ? this.state.data.concat(nodes).filter(node => !gone.has(node.path)).map(node => {
      // In full state a reset deletes an opinion. A null in the returned delta tells
      // the caller to delete it, but composing that null would mask the inherited value.
      if (!node.attributes || !this.touched.has(node.path)) return node;
      const current = this.nodes.get(node.path)!.attributes;
      return { ...node, attributes: Object.fromEntries(Object.entries(node.attributes).filter(([key]) => Object.hasOwn(current, key))) };
    }) : this.stack.flatMap(file => file.data).concat(nodes);
    try {
      this.composed = composeNodes(data, 256);
    } catch (error) {
      // Path resolution also bounds the work of following aliases.
      if (error instanceof RangeError) throw new ParamWriteError(error.message, 'unsupported');
      throw error;
    }
    return this.composed;
  }

  /** Only the edge to the edited occurrence may disappear or change its target.
   * Compare resolved paths, including inherited edges, before returning any delta. */
  checkReferences(before: ReadonlyMap<string, ComposedNode>, edited: string, rebake = false): void {
    const after = this.compose();
    for (const [path, node] of before) {
      const next = after.get(path);
      if (!next) continue; // A deletion also drops unreferenced baked nodes.
      for (const [name, child] of node.children) {
        // Replacing this occurrence's own baked shape is intended. Other nodes can alias it.
        if (rebake && path === edited && child.attributes.has(PARAM_BAKED)) continue;
        if (child.path !== edited && next.children.get(name)?.path !== child.path) {
          throw new ParamWriteError(`The edit would change the reference ${path}/${name}`, 'unsupported');
        }
      }
      for (const [name, target] of Object.entries(node.inherits ?? {})) {
        if (next.inherits?.[name] !== target || (before.has(target) && !after.has(target))) {
          throw new ParamWriteError(`The edit would break inheritance at ${path}/${name}`, 'unsupported');
        }
      }
    }
  }

  /** Decisions use effective edges and attributes. Only authored opinions belong in the delta. */
  get(path: string): Readonly<FlatNode> | undefined {
    const prior = this.effective.get(path);
    if (prior) return prior;
    const node = this.compose().get(path);
    if (!node || !this.nodes.has(path)) return undefined;
    const flat = {
      attributes: Object.fromEntries(node.attributes),
      children: Object.fromEntries([...node.children].map(([name, child]) => [name, child.path])),
      inherits: node.inherits ?? {},
    };
    this.effective.set(path, flat);
    return flat;
  }

  /** A full snapshot may omit deleted entities. Their paths still belong to the base. */
  has(path: string): boolean {
    return this.base.has(path) || this.nodes.has(path) || this.compose().has(path);
  }

  authored(path: string): Readonly<FlatNode> | undefined {
    return this.nodes.get(path);
  }

  /** Full state replaces the stack, so removing an opinion cannot expose a lower layer. */
  hasLowerOpinion(path: string, key: string): boolean {
    if (this.state) return false;
    const base = this.base.get(path);
    return base !== undefined && Object.hasOwn(base.attributes, key);
  }

  isNew(path: string): boolean {
    return !this.base.has(path);
  }

  classOf(path: string): string | undefined {
    const code = paramRecord(this.get(path)?.attributes[ATTR.CLASS])?.code;
    return typeof code === 'string' ? code : undefined;
  }

  *paths(): Iterable<string> {
    for (const path of this.nodes.keys()) if (this.get(path)) yield path;
  }

  private invalidate(): void {
    this.parents = undefined;
    this.composed = undefined;
    this.effective.clear();
  }

  put(node: NodePatch): void {
    for (const [key, value] of Object.entries(node.attributes ?? {})) {
      const fixed = fixedSchema(key);
      if (fixed && value != null) checkSchema(key, this.schema(key), fixed);
    }
    merge(this.nodes, node);
    this.touched.add(node.path);
    this.invalidate();
  }

  /** Takes a node of the draft away with the edges to it. */
  drop(path: string): void {
    if (!this.isNew(path)) throw new Error(`${path} is not a node of the draft`);
    for (const parent of this.parentsOf(path)) {
      const edges = Object.entries(this.get(parent)!.children).filter(([, child]) => child === path);
      this.put({ path: parent, children: Object.fromEntries(edges.map(([edge]) => [edge, undefined])) });
    }
    this.nodes.delete(path);
    this.touched.add(path);
    this.invalidate();
  }

  parentsOf(path: string): ReadonlySet<string> {
    if (!this.parents) {
      this.parents = new Map();
      for (const parent of this.compose().values()) {
        for (const child of parent.children.values()) {
          const known = this.parents.get(child.path);
          if (known) known.add(parent.path);
          else this.parents.set(child.path, new Set([parent.path]));
        }
      }
    }
    return this.parents.get(path) ?? new Set();
  }

  /** Only the requested objects and what places and colours them. */
  extract(paths: readonly string[]): IfcxNode[] {
    const nodes = this.gather(paths);
    const known = new Set(nodes.map(({ path }) => path));
    for (const { attributes } of nodes) {
      for (const value of Object.values(attributes ?? {})) {
        for (const target of [...valueRefs(value), paramRecord(paramRecord(value)?.image)?.ref]) {
          if (typeof target !== 'string' || known.has(target)) continue;
          const node = this.get(target);
          if (!node) continue;
          known.add(target);
          nodes.push({ path: target, attributes: node.attributes });
        }
      }
    }
    return nodes;
  }

  private gather(paths: readonly string[]): IfcxNode[] {
    const data = new Map<string, IfcxNode>();
    const inherited = [...paths];
    for (const next of inherited) {
      const node = this.get(next);
      if (!node || data.has(next)) continue;
      // Keep authored masks and values (in particular, a type input must not become an
      // occurrence override), but resolve path aliases before pruning their source branches.
      const raw = this.nodes.get(next)!;
      const children = Object.fromEntries(Object.entries(raw.children).map(([name, target]) =>
        [name, target === null ? null : node.children[name] ?? null]));
      data.set(next, { path: next, attributes: raw.attributes, inherits: node.inherits, children });
      for (const target of Object.values(node.inherits)) if (target !== null) inherited.push(target);
      for (const target of Object.values(node.children)) if (target !== null) inherited.push(target);
    }
    const way = [...paths];
    const link = (parent: string, edges: [string, string | null][]) => {
      const known = data.get(parent) ?? { path: parent, attributes: Object.fromEntries(Object.entries(this.get(parent)!.attributes).filter(([key]) => key !== ATTR.MESH)) };
      data.set(parent, { ...known, children: { ...known.children, ...Object.fromEntries(edges) } });
    };
    const seen = new Set(way);
    for (const child of way) {
      for (const parent of this.parentsOf(child)) {
        if (!this.get(parent)) continue;
        link(parent, Object.entries(this.get(parent)!.children).filter(([, target]) => target === child));
        if (!seen.has(parent)) way.push(parent);
        seen.add(parent);
      }
    }
    for (const project of this.projects()) {
      const documents = this.documentsOf(project);
      link(project, documents);
      for (const [, target] of documents) if (target && this.get(target)) data.set(target, { path: target, attributes: this.get(target)!.attributes });
    }
    return [...data.values()];
  }

  private documentsOf(project: string): [string, string | null][] {
    return Object.entries(this.get(project)!.children).filter(([name]) => DOCUMENT.test(name));
  }

  /** The definitions and data packages of the file, as JSON. */
  *documents(): Iterable<string> {
    for (const project of this.projects()) {
      for (const [, target] of this.documentsOf(project)) {
        const json = target && this.get(target)?.attributes['ifcxparam::definition'];
        if (typeof json === 'string') yield json;
      }
    }
  }

  projects(): string[] {
    return [...this.paths()].filter(path => this.classOf(path) === 'IfcProject');
  }

  /** What changed since the draft was read, or everything the draft states over its stack. */
  changes(since: 'stack' | 'draft' = 'draft'): DraftChange {
    const from = since === 'stack' ? this.base : this.start;
    const paths = since === 'stack' ? [...new Set([...this.nodes.keys(), ...this.base.keys()])].filter(path => this.nodes.get(path) !== this.base.get(path)) : [...this.touched];
    const nodes = paths.flatMap(path => {
      const node = this.nodes.get(path);
      return node ? difference(path, from.get(path), node) ?? [] : [];
    });
    return { nodes, removed: paths.filter(path => !this.nodes.has(path) && from.has(path)) };
  }

  /** As in mergeSchemas, the strongest declaration wins. */
  schema(key: string): IfcxSchema | undefined {
    if (this.state?.schemas && Object.hasOwn(this.state.schemas, key)) return this.state.schemas[key];
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const { schemas } = this.stack[i];
      if (schemas && Object.hasOwn(schemas, key)) return schemas[key];
    }
    return undefined;
  }

  hasSchema(key: string): boolean {
    return this.schema(key) !== undefined || (/^(?:bsi|usd)::/.test(key) && this.stack.some(file => file.imports?.length));
  }
}

const DOCUMENT = /^(?:definition|mesh):[0-9a-f]{64}$/;
