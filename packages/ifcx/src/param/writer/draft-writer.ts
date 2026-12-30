/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What each operation on a draft of parametric objects does to its nodes. */

import { ATTR, IFCLITE_ATTR, type IfcxSchema } from '../../types.js';
import { embeddedDefinitionReader } from '../embedded-definitions.js';
import { PARAM_BAKED, PARAM_DERIVED, PARAM_REF, paramRecord } from '../inputs-hash.js';
import { jcsCanonicalString } from '../jcs.js';
import { typeEdgeOf, typePathOf } from '../type-node.js';
import { bakeOccurrence, dropUnused, failure, type DraftDocuments } from './bake-occurrence.js';
import { ifcAttributes, occurrenceProperties, writableDefinition, type WritableDefinition, type WritableInput } from './definition.js';
import type { ParamDraftOp, ParamInputs } from './draft-ops.js';
import { ParamWriteError } from './errors.js';
import { pinnedDefinition, type DraftScene } from './draft-scene.js';
import { documentDigest, embeddedDocument, ifcClass, materialNode } from './nodes.js';
import { movedTo, parentOf, placedAt } from './placement.js';
import { checkSchema, fixedSchema, inputSchema, propertySchema } from './schemas.js';
import { storedLiteral } from './values.js';

type Op<Kind extends ParamDraftOp['op']> = Extract<ParamDraftOp, { op: Kind }>;
interface Pinned { definition: WritableDefinition; digest: string; json: string }

const PROFILE = 'ifcxparam::bakeProfile';

export class DraftWriter {
  /** The schemas of the inputs and properties written, by key. */
  readonly schemas: Record<string, IfcxSchema> = {};

  constructor(private readonly scene: DraftScene, private readonly documents: DraftDocuments) {}

  async apply(op: ParamDraftOp): Promise<{ path: string; type?: string }> {
    if (!op || (op.op !== 'place' && (typeof op.path !== 'string' || !op.path))) {
      throw new ParamWriteError('An operation needs an occurrence path');
    }
    if ((op.op === 'set_inputs' || (op.op === 'place' && op.inputs !== undefined)) && !paramRecord(op.inputs)) {
      throw new ParamWriteError('Inputs must be an object');
    }
    // Replacing a bake can break an alias just as moving or deleting the occurrence can.
    const before = this.scene.compose();
    let result: { path: string; type?: string };
    switch (op.op) {
      case 'place': result = await this.place(op); break;
      case 'set_inputs': result = await this.setInputs(op); break;
      case 'move': this.move(op); result = { path: op.path }; break;
      case 'delete': this.delete(op.path); result = { path: op.path }; break;
      default: throw new ParamWriteError('Unknown draft operation');
    }
    this.documents.check();
    if (op.op !== 'move' || op.storey !== undefined) this.scene.checkReferences(before, result.path, op.op === 'set_inputs');
    return result;
  }

  private async place(op: Op<'place'>): Promise<{ path: string; type: string }> {
    if ((op.type === undefined) === (op.definition === undefined)) throw new ParamWriteError('Place either a type or a definition');
    const path = op.path ?? crypto.randomUUID();
    if (typeof path !== 'string' || !path || path.includes('/') || this.scene.has(path)) throw new ParamWriteError(`${path} cannot be the path of a new object`);
    this.storey(op.storey, path);
    if (op.name !== undefined && typeof op.name !== 'string') throw new ParamWriteError('A name must be text');
    const transform = placedAt(op.position, op.rotation);
    let inputs = Object.entries(op.inputs ?? {});
    let type = op.type;
    let pinned: Pinned;
    if (type === undefined) {
      pinned = await this.definition(op.definition, op.storey);
      this.documents.check();
      const { definition } = pinned;
      const ofType = inputs.filter(([id]) => this.input(definition, id).scope === 'type');
      type = await this.typeFor(pinned, Object.fromEntries(ofType), op.storey);
      this.documents.check();
      const typed = new Set(ofType.map(([id]) => id));
      inputs = inputs.filter(([id]) => !typed.has(id));
    } else pinned = this.pinnedBy(type, op.storey);
    const { definition } = pinned;
    const name = op.name?.normalize('NFC');
    if (this.scene.has(path)) throw new ParamWriteError(`${path} is already taken`);
    this.scene.put({
      path, inherits: { [typeEdgeOf(definition.class)!]: type },
      attributes: {
        [ATTR.CLASS]: ifcClass(definition.class), [ATTR.TRANSFORM]: { transform },
        ...(name !== undefined && { [`${ATTR.PROP_PREFIX}Name`]: name }),
      },
    });
    this.scene.put({ path: op.storey, children: { [this.freeEdge(op.storey, name ?? path)]: path } });
    if (parentOf(this.scene, path) !== op.storey) throw new ParamWriteError('Ambiguous placement', 'unsupported');
    this.state(path, definition, Object.fromEntries(inputs), type);
    await this.bake(path);
    return { path, type };
  }

  private move(op: Extract<ParamDraftOp, { op: 'move' }>): void {
    if (op.position === undefined && op.rotation === undefined && op.storey === undefined) {
      throw new ParamWriteError('A move needs a position, rotation or storey');
    }
    const { path, storey } = op;
    this.occurrence(path);
    if (storey !== undefined) this.storey(storey, path);
    // Read where it still hangs in its old parent.
    const transform = movedTo(this.scene, path, op);
    const parent = parentOf(this.scene, path)!; // occurrence() requires one unambiguous placement.
    if (storey !== undefined && parent !== storey) {
      const edges = Object.entries(this.scene.get(parent)!.children).filter(([, child]) => child === path).map(([edge]) => edge);
      // Reserve the name before detaching anything. An alias at the destination may rely on the old edge.
      const name = this.freeEdge(storey, edges[0] ?? path);
      this.scene.put({ path: parent, children: Object.fromEntries(edges.map(edge => [edge, undefined])) });
      this.scene.put({ path: storey, children: { [name]: path } });
    }
    if (transform) this.scene.put({ path, attributes: { [ATTR.TRANSFORM]: { transform } } });
    if (storey !== undefined && parentOf(this.scene, path) !== storey) {
      throw new ParamWriteError(`${path} cannot be placed in ${storey}`, 'unsupported');
    }
  }

  private delete(path: string): void {
    const { children } = this.occurrence(path);
    const baked: [string, string][] = [];
    for (const [name, { path: child }] of children) {
      // A tombstone removes the whole subtree, even children used by other parents.
      if (!paramRecord(this.scene.get(child)?.attributes[PARAM_BAKED])) {
        throw new ParamWriteError(`${path} has authored children`, 'unsupported');
      }
      baked.push([name, child]);
    }
    if (this.scene.isNew(path)) this.scene.drop(path);
    else this.scene.put({
      path, attributes: { [IFCLITE_ATTR.DELETED]: true },
      children: Object.fromEntries(baked.map(([name]) => [name, null])),
    });
    dropUnused(this.scene, baked.map(([, child]) => child));
  }

  private async setInputs({ path, inputs }: Op<'set_inputs'>): Promise<{ path: string }> {
    const node = this.occurrence(path);
    const composed = this.scene.compose();
    if (paramRecord(paramRecord(node.attributes.get(PARAM_DERIVED))?.context)?.handedness === 'mirrored') {
      throw new ParamWriteError(`${path} is mirrored, which cannot be written yet`, 'unsupported');
    }
    const { definition } = this.documents.of(node, composed);
    this.state(path, definition, inputs, typePathOf(node));
    await this.bake(path);
    return { path };
  }

  private async bake(path: string): Promise<void> {
    const { definition, properties } = await bakeOccurrence(this.scene, path, this.documents);
    this.describe(definition, properties);
  }

  private describeKey(key: string, schema: IfcxSchema): void {
    checkSchema(key, fixedSchema(key), schema);
    checkSchema(key, this.scene.schema(key), schema);
    const previous = this.schemas[key];
    checkSchema(key, previous, schema);
    // A later, unitless description cannot erase a kind already established in this batch.
    if (previous?.value.quantityKind === undefined) this.schemas[key] = schema;
  }

  private describe({ inputs, propertyUnits }: WritableDefinition, properties: Readonly<Record<string, unknown>>): void {
    for (const { key, type } of inputs.values()) this.describeKey(key, inputSchema(type)!);
    for (const [key, value] of Object.entries(properties)) {
      const schema = propertySchema(value, propertyUnits.get(key));
      if (!schema) throw new ParamWriteError(`The property ${key} has a value of an unknown kind`, 'unsupported');
      this.describeKey(key, schema);
    }
  }

  private occurrence(path: string) {
    if (!this.scene.get(path)) throw new ParamWriteError(`${path} is not in the draft or its base`, 'notFound');
    // A type also has a pin, but does not have a placement.
    if (!parentOf(this.scene, path)) throw new ParamWriteError(`${path} has no placement`, 'notParametric');
    const composed = this.scene.compose().get(path);
    if (!composed || !pinnedDefinition(composed.attributes.get(PARAM_REF))) {
      throw new ParamWriteError(`${path} is not a placed parametric object`, 'notParametric');
    }
    return composed;
  }

  private storey(path: string, moving: string): void {
    if (!this.scene.get(path)) throw new ParamWriteError(`The storey ${path} is not in the draft or its base`, 'notFound');
    if (this.scene.classOf(path) !== 'IfcBuildingStorey') throw new ParamWriteError(`${path} is not a storey`, 'notStorey');
    const seen = new Set([moving]);
    for (let next: string | undefined = path; next !== undefined; next = parentOf(this.scene, next)) {
      if (seen.has(next)) throw new ParamWriteError('The placement would contain a cycle', 'unsupported');
      seen.add(next);
      if (this.scene.classOf(next) === 'IfcProject') return;
    }
    throw new ParamWriteError(`The storey ${path} is in no project`, 'notStorey');
  }

  private projectsOf(path: string): string[] {
    const way = new Set([path]);
    for (const child of way) for (const parent of this.scene.parentsOf(child)) if (this.scene.get(parent)) way.add(parent);
    return [...way].filter(node => this.scene.classOf(node) === 'IfcProject');
  }

  private freeEdge(parent: string, wanted: string): string {
    const taken = this.scene.get(parent)!.children;
    const name = wanted.replaceAll('/', '_') || 'Object';
    let edge = name;
    for (let i = 2; Object.hasOwn(taken, edge) && taken[edge]; i++) edge = `${name}_${i}`;
    return edge;
  }

  private input(definition: WritableDefinition, id: string): WritableInput {
    const input = definition.inputs.get(id);
    if (!input) throw new ParamWriteError(`${definition.name} has no input ${id}. Its inputs are ${[...definition.inputs.keys()].join(', ')}`, 'unknownInput');
    return input;
  }

  /** Writes values on an occurrence. */
  private state(path: string, definition: WritableDefinition, given: ParamInputs, type?: string): void {
    const attributes: Record<string, unknown> = {};
    for (const [id, literal] of Object.entries(given)) {
      const input = this.input(definition, id);
      if (type !== undefined && input.scope === 'type') throw new ParamWriteError(`${id} belongs to the type ${this.nameOf(type)}: place or change a type for another value`, 'typeOverride');
      attributes[input.key] = literal === null ? this.unset(path, input, type) : this.stored(input, literal);
    }
    const effective = this.scene.get(path)!.attributes;
    for (const input of definition.inputs.values()) {
      if (input.type !== 'material' || (type !== undefined && input.scope === 'type') || input.key in attributes || input.key in effective) continue;
      const standard = this.standardMaterial(input);
      if (standard) attributes[input.key] = standard;
    }
    this.scene.put({ path, attributes });
  }

  /** A layer cannot take back a value the stack below it states, so what holds without it is stated instead. */
  private unset(path: string, input: WritableInput, type?: string): unknown {
    if (!this.scene.hasLowerOpinion(path, input.key)) return undefined;
    const fallback = (type !== undefined ? this.scene.get(type)?.attributes[input.key] : undefined) ?? input.fallback;
    if (fallback === undefined) throw new ParamWriteError(`${input.id} has a value in the layers below the draft and no default, so a draft cannot unset it`, 'unset');
    return this.stored(input, fallback);
  }

  private stored(input: WritableInput, literal: unknown): unknown {
    const value = storedLiteral(input.type, literal);
    if (value === undefined) throw new ParamWriteError(`The value of ${input.id} is not one of its type`, 'valueType');
    return input.type === 'material' ? this.material(value) : value;
  }

  private standardMaterial(input: WritableInput): { ref: string } | undefined {
    return input.fallback === undefined ? undefined : this.material(input.fallback);
  }

  /** The node of a material, a new one for a URI no node has. */
  private material(value: unknown): { ref: string } {
    const { ref, uri } = paramRecord(value) ?? {};
    if (typeof ref === 'string') {
      const node = this.scene.get(ref);
      if (!node) throw new ParamWriteError(`The material ${ref} is not in the draft or its base`, 'notFound');
      if (!paramRecord(node.attributes[ATTR.MATERIAL])) throw new ParamWriteError(`${ref} is not a material`, 'notMaterial');
      return { ref };
    }
    const node = materialNode(String(uri));
    // A layer below can hold the URI in another form than NFC.
    const nfc = String(uri).normalize('NFC');
    for (const path of this.scene.paths()) {
      const known = paramRecord(this.scene.get(path)!.attributes[ATTR.MATERIAL])?.uri;
      if (typeof known === 'string' && known.normalize('NFC') === nfc) return { ref: path };
    }
    if (this.scene.has(node.path)) throw new ParamWriteError('The material path is already taken', 'conflict');
    this.scene.put(node);
    return { ref: node.path };
  }

  private nameOf(type: string): string {
    const attributes = this.scene.get(type)?.attributes ?? {};
    const name = attributes[`${ATTR.PROP_PREFIX}Name`] ?? attributes[`${ATTR.PROP_PREFIX}TypeName`];
    return typeof name === 'string' ? name : type;
  }

  /** The definition a type pins, read where its occurrence will stand. */
  private pinnedBy(type: string, storey: string): Pinned {
    if (!this.scene.get(type)) throw new ParamWriteError(`The type ${type} is not in the draft or its base`, 'notFound');
    if (this.scene.parentsOf(type).size) throw new ParamWriteError(`${type} is placed, so it is not a type`, 'notType');
    const composed = this.scene.compose();
    this.profile(storey);
    const { definition, pin, json } = this.documents.of(composed.get(type)!, composed);
    return { definition, digest: pin.digest, json };
  }

  /** A project states what is baked. `Body` is what an object without that statement has. */
  private profile(storey: string): void {
    for (const project of this.projectsOf(storey)) {
      if (this.scene.get(project)!.attributes[PROFILE] === undefined) this.scene.put({ path: project, attributes: { [PROFILE]: { representations: ['Body'] } } });
    }
  }

  private async definition(wanted: unknown, storey: string): Promise<Pinned> {
    const composed = this.scene.compose();
    const file = embeddedDefinitionReader(composed).file();
    this.profile(storey);
    if (typeof wanted === 'string') {
      const found = file.documents.filter(json => {
        const doc = paramRecord(JSON.parse(json));
        return doc?.kind === 'definition' && `${String(doc.id)}@${String(doc.version)}` === wanted;
      });
      if (found.length !== 1) throw new ParamWriteError(found.length ? `The file has several definitions ${wanted}` : `The file does not contain the definition ${wanted}`, 'unresolved');
      return { definition: writableDefinition(found[0]), digest: documentDigest(found[0]), json: found[0] };
    }
    const { host } = this.documents;
    const { canonical } = host;
    if (!canonical) throw new ParamWriteError('A new definition cannot be added here', 'unsupported');
    const checked = await this.documents.run(() => canonical.call(host, wanted, file));
    if (checked.status !== 'ok') throw failure('The definition', checked);
    const { json } = checked;
    const definition = writableDefinition(json);
    const { name, node } = embeddedDocument(json);
    if (!this.scene.has(node.path)) this.scene.put(node);
    else if (this.scene.get(node.path)?.attributes['ifcxparam::definition'] !== json) {
      throw new ParamWriteError('The definition path is already taken', 'conflict');
    }
    for (const project of this.projectsOf(storey)) this.scene.put({ path: project, children: { [name]: node.path } });
    return { definition, digest: documentDigest(json), json };
  }

  /** A type with these values: one the file has, or a new one. */
  private async typeFor({ definition, digest, json }: Pinned, given: ParamInputs, storey: string): Promise<string> {
    const values: Record<string, unknown> = {};
    for (const input of definition.inputs.values()) {
      if (input.scope !== 'type') continue;
      const literal = Object.hasOwn(given, input.id) ? given[input.id] : undefined;
      const value = literal !== undefined && literal !== null ? this.stored(input, literal)
        : input.type === 'material' ? this.standardMaterial(input) : undefined;
      if (value !== undefined) values[input.id] = value;
    }
    const keyed = Object.fromEntries(Object.entries(values).map(([id, value]) => [definition.inputs.get(id)!.key, value]));
    const known = this.sameType(digest, keyed);
    if (known) return known;

    const file = embeddedDefinitionReader(this.scene.compose()).file();
    const evaluated = await this.documents.run(host => host.values({ definition: json, file, values, profile: ['Body'] }));
    if (evaluated.status !== 'ok') throw failure(`A type of ${definition.name} with these values`, evaluated);
    this.describe(definition, evaluated.properties);
    const ofOccurrence = occurrenceProperties(definition);
    const { manufacturer, uri, disclaimer, classification } = definition.doc;
    if (typeof manufacturer !== 'string' || typeof uri !== 'string') throw new ParamWriteError(`${definition.name} names no manufacturer and uri, which a type has to state`, 'catalogField');
    const ifc = ifcAttributes(definition, 'type', values, evaluated.derived);
    const path = crypto.randomUUID();
    this.scene.put({
      path,
      attributes: {
        [ATTR.CLASS]: ifcClass(definition.class), [PARAM_REF]: { definition: definition.name, digest },
        'ifcxparam::catalog': { manufacturer, uri, ...(disclaimer !== undefined && { disclaimer }) },
        ...(classification !== undefined && { 'ifcxparam::classification': classification }), ...(ifc && { 'ifcxparam::ifc': { type: ifc } }),
        ...keyed, ...Object.fromEntries(Object.entries(evaluated.properties).filter(([key]) => !ofOccurrence.has(key))),
      },
    });
    return path;
  }

  private sameType(digest: string, keyed: Readonly<Record<string, unknown>>): string | undefined {
    const wanted = jcsCanonicalString(keyed);
    for (const path of this.scene.paths()) {
      const { attributes } = this.scene.get(path)!;
      if (paramRecord(attributes[PARAM_REF])?.digest !== digest || attributes['ifcxparam::row'] !== undefined || this.scene.parentsOf(path).size) continue;
      const own = Object.fromEntries(Object.entries(attributes).filter(([key]) => /^ifcxparam::(?:value|slot)::/.test(key)));
      if (jcsCanonicalString(own) === wanted) return path;
    }
    return undefined;
  }
}
