/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A browser File, bytes, an address, or a path in Node. */
export type Source = Blob | Uint8Array | URL | string;
export interface OpenOptions {
  /** What to prepare. 'full' is the default. 'quick': the viewer skips small cut-outs. 'none': you only want data.
   *  Never changes the result of shapes(), measure(), write() and so on: they are always full, only later if not prepared. */
  shapes?: 'full' | 'quick' | 'none';
  /** Cancels this model for good, at any time, also when everything is long finished: waiting calls reject with AbortError (a waiting pick gives null), its picture is removed, the model is closed, all at once.
   *  Already cancelled: `open` rejects at once. */
  signal?: AbortSignal;
  /** `done` runs from 0 to 1 once, over everything, and never backwards; 1 = everything is read and prepared. Nothing comes after a cancel. `stage` says what is being worked on. Goes on after `open` has come back. */
  onProgress?: (p: { stage: 'read' | 'data' | 'shapes'; done: number }) => void;
  /** Places this model in the same coordinates as another one, by their map positions, with turning and scale. If that isn't possible, both keep
   *  their own project coordinates, seen from the zero of the first one, and problems() says so. */
  alignTo?: Model;
}

export interface Model {
  readonly name: string;
  readonly schema: string;
  /** Everything that is missing or wrong in this model, by element, to show to people. For one result look at its own `problems`. Waits until everything is checked; you can call it before or after shapes().
   *  Every id in it is also in list() of its class, even if that element could only partly be read.
   *  Empty = nothing known to be missing. Opened with shapes: 'none', it says that shapes were not checked. */
  problems(): Promise<readonly Problem[]>;

  /** All elements of a class. If the version of the file doesn't have that class, `problems` says so and names the old one. `problems` on the array: what this list lacks or could have wrong, and nothing else. Empty = nothing known.
   *  Values by name: 'Pset_WallCommon.FireRating', or 'Name' for an attribute. The first one that says something counts: all sets of the element, then those of its type.
   *  null = nobody says anything, or only something blank or unknown;
   *  yes and no = true and false. read() shows what stands in the file. A misspelt name in a standard set is an error;
   *  a name of your own that occurs nowhere in the file is reported by problems(). */
  list(ifcClass: string, values?: readonly string[]): Promise<Element[] & { readonly problems: readonly Problem[] }>;
  read(id: string): Promise<Details>;
  /** All storeys, the lowest first, those of unknown height last. Empty `problems` = the order is certain, so the first one is the lowest. With only one storey it always is. Two at the same lowest height: both are named in `problems`. */
  storeys(): Promise<Storey[] & { readonly problems: readonly Problem[] }>;
  /** Adds up one value, for example 'Qto_SpaceBaseQuantities.NetFloorArea', nothing counted twice. `total` is null as soon as one element lacks it or couldn't be read; `known` is the sum of the others. None of that kind in the building = 0.
   *  For volumes from the shape itself use measure(). */
  sum(what: string | readonly string[], value: string): Promise<{ total: number | null; known: number; problems: readonly Problem[] }>;
  /** One raw record of an IFC file, by its number, as it stands in the file. Not for elements added since. For special cases. */
  record(number: number): Promise<RawRecord>;
  /** Finished parts, always in full detail. `what`: a class, or a list of classes or ids. The id of a whole stands for all its pieces, the id of a storey, room or building for everything that stands in it. An empty list gives nothing.
   *  Without it: everything that stands in the building. Nothing is kept: a second call computes again. */
  shapes(what?: string | readonly string[]): AsyncIterable<Part>;
  /** `what`: a class, or a list of classes or ids. `total` is the whole volume in m³, nothing counted twice. It is null as soon as anything
   *  that belongs to it, or could belong to it, is missing or can't be proved; `problems` then says what. A number means: complete, and `problems` is empty. Nothing of that kind in the building = 0. Adding up `rows` yourself doesn't tell you that.
   *  One row for each element that list() gives, or for each id.
   *  The volume is that of the drawn shape in full detail, after cuts: round surfaces are made of flat pieces, so it is calculated, not exact. Far from `zero` the numbers get coarser. */
  measure(what: string | readonly string[]): Promise<{ total: number | null; rows: Measures[]; problems: readonly Problem[] }>;
  /** Where the project's 0,0,0 lies on the map. null = the file doesn't say. */
  mapPosition(): Promise<MapPosition | null>;

  /** All or nothing. Changes the element itself, never its type or its neighbours. A property set that isn't there yet is added. An empty list changes nothing. Values that couldn't be read
   *  are never overwritten: then it's an error that names the elements. `added`: one id for each `add`, in the same order. Removing a whole takes its pieces along, and a wall its openings; a door stays where it is. Nothing else goes; `removed`: every id that went. `undo` refuses if anything was edited since; calling it again does nothing. */
  edit(changes: readonly Change[]): Promise<{ added: string[]; removed: string[]; undo(): Promise<void> }>;
  /** `only` and `without`: classes or ids, understood as in shapes(); `without` counts more, and takes the pieces of a whole along. An empty `only` is an error. `values`: the columns for csv, json and parquet.
   *  `ids`: the elements that really got into the file, each once. `problems`: what this file lacks. An edit that can't be written is an error. */
  write(format: Format, options?: { only?: readonly string[]; without?: readonly string[]; values?: readonly string[] }): Promise<{ file: Blob; ids: readonly string[]; problems: readonly Problem[] }>;

  /** Against an IDS file. */
  check(ids: Source): Promise<CheckResult>;
  /** Against the rules of the IFC schema itself. */
  checkSchema(): Promise<CheckResult>;
  /** By id. Places the two over each other by itself; to show the result, see viewer.compare. A change in a type counts for every element that uses it. Ids of 'removed' belong to the older model, all others to this one. */
  compare(older: Model): Promise<{ differences: Difference[]; problems: readonly Problem[] }>;
  /** Pairs that touch or come closer than `gap` metres, each pair once, with its closest spot. `between` is in this model, `and` in `other`, or in this one
   *  too. Places the two models over each other by itself. */
  clash(between: string | readonly string[], and: string | readonly string[], options?: { gap?: number; other?: Model }): Promise<{ clashes: Clash[]; problems: readonly Problem[] }>;
  /** Calling it again does nothing. Everything else throws `closed` afterwards. Node can then end by itself. */
  close(): void;
}

export type Format = 'ifc' | 'ifcx' | 'glb' | 'obj' | 'usd' | 'usdz' | 'rhino' | 'landxml' | 'cityjson' | 'geoparquet' | 'kmz'
  | 'jsonld' | 'hbjson' | 'dfjson' | 'radiance' | 'csv' | 'json' | 'parquet';
export type Value = string | number | boolean | null | readonly (string | number | boolean)[];
/** Metres in the project, never relative to a storey. In a new model x points east and y north. `height` instead of z, so it can't be mixed up with a part's y-up numbers. */
export interface Point { x: number; y: number; height: number }

export interface Element {
  /** The GlobalId. Belongs to this model: another model can have the same one. If a file uses one twice, the second gets '~2' at the end and problems() says so. */
  id: string;
  ifcClass: string;
  /** Its own name, never the one of its type. null if it has none or only blanks. */
  name: string | null;
  /** null = it has no type. Two types can have the same name. */
  type: { id: string; name: string | null } | null;
  /** The element, storey or building it sits in. */
  parent: string | null;
  /** The storey it stands in, also if only the whole it belongs to, or the room around it, says so. null = in none. */
  storey: Storey | null;
  /** What you asked for in list(), for example values['Pset_WallCommon.FireRating']. */
  values: Record<string, Value>;
  /** Those of them that stand in the file but couldn't be read. They are null in `values`, but not missing: count and show them apart. */
  unread: readonly string[];
}
/** `name`: its id if it has no name; two storeys can have the same one. `height` of its floor in the project, the same as in Point and for floorPlan(), with everything the building or the site is raised by. null = unknown.
 *  The value 'Elevation' in the file is something else: it may count from the building. */
export interface Storey { id: string; name: string; height: number | null }
export interface Details extends Element {
  /** null for elements added since, and in IFCX files. */
  record: number | null;
  attributes: Record<string, Value>;
  sets: { name: string; from: 'element' | 'type'; values: Record<string, { value: Value; unit: string | null; text: string }> }[];
  materials: { name: string; thickness: number | null }[];
  classifications: { system: string; code: string; name: string | null }[];
  links: { relation: string; ids: string[] }[];
}
export interface RawRecord { number: number; ifcClass: string; text: string; attributes: Record<string, unknown>; references: number[] }

/** One piece of one element, ready to draw: metres, y up, in its final place. Yours to keep, also after model.close(). */
export interface Part {
  id: string;
  /** The wholes it belongs to, nearest first, for example the stair of a flight. Empty = none. To find all pieces of an element, look in `id` and here. */
  partOf: readonly string[];
  /** For drawing. For volumes use measure(): these numbers get coarser far from `zero`. */
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** '#rrggbb' */
  color: string;
  opacity: number;
  /** Where 0,0,0 lies in the project, near the middle of the model. The same for every part of a model and of models aligned to it. */
  zero: Point;
  /** Number of the record this piece was made from. */
  record?: number;
}
/** Volume in m³, after openings are cut; an element put together from others has the volume of its parts. null = can't be proved, never zero. `box` is the box of the full-detail shape. */
export interface Measures { id: string; volume: number | null; box: { min: Point; max: Point } | null }

export type Change =
  /** null takes the element's own value away; the one from its type then counts again. */
  | { set: string; values: Record<string, Value> }
  /** add: the class. in: the id of what it sits in. The height of a storey is a value: { Elevation: 3 }, in metres. */
  | { add: string; name: string; in: string; body?: Body; values?: Record<string, Value> }
  | { remove: string };
export type Body =
  /** Wall or beam: from and to are the middle of its bottom edge. */
  | { from: Point; to: Point; width: number; height: number }
  /** Slab, room, column: the outline at the bottom, upwards from there. Closes by itself. */
  | { outline: readonly Point[]; height: number }
  /** Door or window, with `in` = the wall; the hole is cut too. along: from the wall's start to the near side of the door. sill: above the wall's bottom. */
  | { along: number; sill: number; width: number; height: number }
  | { points: readonly Point[]; triangles: readonly number[] };

/** 'incomplete': nothing failed, but not everything could be checked. Never counts as passed. */
export type Verdict = 'passed' | 'failed' | 'incomplete' | 'nothing-to-check';
export interface CheckResult {
  result: Verdict;
  /** id null: it isn't about one element, for example when a required one is missing altogether. */
  rules: { name: string; result: Verdict; checked: number; failed: { id: string | null; reason: string }[]; notChecked: { id: string | null; reason: string }[] }[];
}
/** `text`: one finished English line for people, with the name of the element it is about, what changed from what to what, with units, and whether something couldn't be compared.
 *  'not-compared': whether it changed isn't known, or only in part. `moved`: another place. `shape`: another form. */
export interface Difference { id: string; name: string | null; change: 'added' | 'removed' | 'changed' | 'not-compared'; text: string; moved: boolean; shape: boolean; values: { name: string; before: Value; after: Value }[] }
/** a from `between`, b from `and`. distance in metres: 0 = they touch, negative = that deep into each other. `at` in the coordinates of this model. */
export interface Clash { a: string; b: string; at: Point; distance: number }
export interface MapPosition { system: string | null; east: number; north: number; height: number; rotation: number; scale: { x: number; y: number; height: number } }
/** With `ids`: these elements are there, but something about them is missing or may be wrong. If a type couldn't be read, all elements that use it are named.
 *  With empty `ids`: it concerns the whole file, or something that couldn't be read and so isn't in any list.
 *  'unclear': there is no single right answer, for example two storeys at the same lowest height, or a BCF view with neither camera nor elements.
 *  'not-aligned' only comes up when two models are put together: no common map position, different map systems or an unclear height.
 *  'shapes-not-checked' only says that you opened with shapes: 'none'. */
export interface Problem {
  code: 'not-read' | 'not-written' | 'not-compared' | 'not-checked' | 'not-drawn' | 'cut-missing' | 'no-volume' | 'shapes-not-checked' | 'same-id' | 'unknown-name'
    | 'not-aligned' | 'far-away' | 'unclear';
  message: string; ids: string[];
}
