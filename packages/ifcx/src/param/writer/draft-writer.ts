/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR, IFCLITE_ATTR } from '../../types.js';
import { PARAM_BAKED, PARAM_REF, paramRecord } from '../inputs-hash.js';
import type { ParamDraftOp } from './draft-ops.js';
import { pinnedDefinition, type DraftScene } from './draft-scene.js';
import { ParamWriteError } from './errors.js';
import { movedTo, parentOf } from './placement.js';

export class DraftWriter {
  constructor(private readonly scene: DraftScene) {}

  apply(op: ParamDraftOp): void {
    if (!op || typeof op.path !== 'string' || !op.path) throw new ParamWriteError('An operation needs an occurrence path');
    switch (op.op) {
      case 'move': return this.move(op);
      case 'delete': return this.delete(op.path);
      default: throw new ParamWriteError('Unknown draft operation');
    }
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
    if (storey !== undefined) {
      let name: string | undefined;
      for (const parent of [...this.scene.parentsOf(path)]) {
        const edges = Object.entries(this.scene.get(parent)?.children ?? {}).filter(([, child]) => child === path).map(([edge]) => edge);
        // What it is called, when it has no name of its own.
        name ??= edges[0];
        this.scene.put({ path: parent, children: Object.fromEntries(edges.map(edge => [edge, undefined])) });
      }
      this.scene.put({ path: storey, children: { [this.freeEdge(storey, name ?? path)]: path } });
    }
    if (transform) this.scene.put({ path, attributes: { [ATTR.TRANSFORM]: { transform } } });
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
    for (const [, child] of baked) {
      if (this.scene.isNew(child) && !this.scene.parentsOf(child).size && this.scene.get(child)) this.scene.drop(child);
    }
  }

  private occurrence(path: string) {
    if (!this.scene.get(path)) throw new ParamWriteError(`${path} is not in the draft or its base`, 'notFound');
    // A type also has a pin, but does not have a placement.
    const seen = new Set<string>();
    for (let next: string | undefined = path; next !== undefined; next = parentOf(this.scene, next)) {
      if (seen.has(next)) throw new ParamWriteError('The placement contains a cycle', 'unsupported');
      seen.add(next);
      for (const parent of this.scene.parentsOf(next)) {
        if (!this.scene.get(parent)) throw new ParamWriteError(`${path} is under a deleted node`, 'notFound');
      }
    }
    if (seen.size === 1) throw new ParamWriteError(`${path} has no placement`, 'notParametric');
    const composed = this.scene.compose(path).get(path);
    if (!composed || !pinnedDefinition(composed.attributes.get(PARAM_REF))) {
      throw new ParamWriteError(`${path} is not a placed parametric object`, 'notParametric');
    }
    // The draft stores local transforms. Do not replace a transform supplied only by a template.
    if (composed.attributes.has(ATTR.TRANSFORM) && !Object.hasOwn(this.scene.get(path)!.attributes, ATTR.TRANSFORM)) {
      throw new ParamWriteError(`${path} inherits its placement`, 'unsupported');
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

  private freeEdge(parent: string, wanted: string): string {
    const taken = this.scene.get(parent)!.children;
    const name = wanted.replaceAll('/', '_') || 'Object';
    let edge = name;
    for (let i = 2; Object.hasOwn(taken, edge) && taken[edge]; i++) edge = `${name}_${i}`;
    return edge;
  }
}
