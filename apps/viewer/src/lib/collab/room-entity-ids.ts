/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The numbers a recipient's model gave its elements (#14699, #14792).
 *
 * Selection, hidden elements and the shapes on screen are held by number, so an element keeps its number through
 * every rebuild of the model, and the number of a deleted one is given to no other.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { reserveExpressIds } from '@ifc-lite/mutations';

export class RoomEntityIds {
  private readonly byPath = new Map<string, number>();
  /** Whose each number is or was: a restored element can have a new one, and its old one stays taken. */
  private readonly owners = new Map<number, string>();
  private highest = 0;
  /** The registered map of the model on screen. Elements created since, here or by a peer, have entered theirs. */
  private current: ReadonlyMap<string, number> | undefined;

  /** The number each path has, that of a deleted element included. For the parser, which numbers the others. */
  get known(): ReadonlyMap<string, number> { return this.byPath; }

  private give(path: string, id: number): void {
    this.byPath.set(path, id);
    this.owners.set(id, path);
    if (id > this.highest) this.highest = id;
  }

  /** Take over the numbers of the model on screen, unless another element had one before. */
  adopt(): void {
    for (const [path, id] of this.current ?? []) if (!this.owners.has(id)) this.give(path, id);
  }

  /** Whether a parsed model gives no element the number of another: one can be added while the parser runs. */
  fits(pathToId: ReadonlyMap<string, number> | undefined): boolean {
    for (const [path, id] of pathToId ?? []) if ((this.owners.get(id) ?? path) !== path) return false;
    return true;
  }

  /** The parsed model goes on screen. What is added to it from now on gets a number nothing had before. */
  install(store: IfcDataStore, pathToId: ReadonlyMap<string, number> | undefined): void {
    for (const [path, id] of pathToId ?? []) this.give(path, id);
    this.current = pathToId;
    reserveExpressIds(store, this.highest);
  }
}
