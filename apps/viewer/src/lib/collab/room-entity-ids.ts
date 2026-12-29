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

/** A name no path has, for the last number given to an element that was deleted since. */
const TAKEN = '\0';

export class RoomEntityIds {
  private readonly byPath = new Map<string, number>();
  /** Whose each number is or was: a restored element can have a new one, and its old one stays taken. */
  private readonly owners = new Map<number, string>();
  private highest = 0;
  /** The registered map of the model on screen. Elements created since, here or by a peer, have entered theirs. */
  private current: ReadonlyMap<string, number> | undefined;

  /** Every number given so far, once: under the path that has it, that of a deleted element included, or, for one an
   * element had before it got another, under a name no path has. For the parser, which numbers the others above them. */
  get known(): ReadonlyMap<string, number> { return this.byPath; }

  private give(path: string, id: number): void {
    const before = this.byPath.get(path);
    if (before === id) return;
    if (before !== undefined) this.byPath.set(`${path}\0${before}`, before);
    this.byPath.delete(`${path}\0${id}`);
    if (this.byPath.get(TAKEN) === id) this.byPath.delete(TAKEN); // Undone, a deleted element has its number again.
    this.byPath.set(path, id);
    this.owners.set(id, path);
    if (id > this.highest) this.highest = id;
  }

  /** Take over the numbers of the model on screen, unless another element had one before. `lastGiven` is the last
   * number it gave out: an element made and deleted since had one too, but is no longer in the map. */
  adopt(lastGiven = 0): void {
    for (const [path, id] of this.current ?? []) if ((this.owners.get(id) ?? path) === path) this.give(path, id);
    if (lastGiven <= this.highest) return;
    this.highest = lastGiven;
    this.byPath.set(TAKEN, lastGiven); // The parser numbers above it.
  }

  /** Whether a parsed model gives each element the number it has by now, and none that of another: one can be added,
   * or deleted and made again, while the parser runs. */
  fits(pathToId: ReadonlyMap<string, number> | undefined): boolean {
    for (const [path, id] of pathToId ?? []) {
      const own = this.byPath.get(path);
      if (own === undefined ? id <= this.highest : own !== id) return false;
    }
    return true;
  }

  /** The parsed model goes on screen. What is added to it from now on gets a number nothing had before. */
  install(store: IfcDataStore, pathToId: ReadonlyMap<string, number> | undefined): void {
    for (const [path, id] of pathToId ?? []) this.give(path, id);
    this.current = pathToId;
    reserveExpressIds(store, this.highest);
  }
}
