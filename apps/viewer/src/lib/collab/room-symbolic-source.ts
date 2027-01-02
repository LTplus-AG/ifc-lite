/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore, IfcSourceBytes } from '@ifc-lite/parser';
import type { RtcFrame } from '@ifc-lite/geometry';
import type { LocalPlacement, PropertyValue as CollabPropertyValue } from '@ifc-lite/collab';
import type { QuantityNotes } from './room-quantity-types';
import type { FlatSymbolic } from '@/lib/overlay-parse/symbolic-flat';
import { placeRoomChainSymbolic } from '@/lib/model-placement/symbolic-placement-transform';

export interface RoomStepAddition {
  path: string;
  ifcClass: string;
  attributes: Record<string, unknown>;
  placement?: LocalPlacement;
  baseline?: LocalPlacement;
  hasPoint?: boolean;
}

export interface RoomSymbolicSource {
  dataStore: IfcDataStore;
  source: IfcSourceBytes;
  /** Source expressIds whose paths were eligible for the room's STEP seed. */
  seededIds: ReadonlySet<number>;
  /** Portable STEP owner expressId → reconstructed room expressId. */
  ownerIds: ReadonlyMap<number, number>;
  /** File walls deleted in the room whose hosted additions are held back. */
  deletedHosts?: ReadonlySet<number>;
  /** The same for records without a GlobalId that the room holds as the file does (#14903). */
  sharedRecords?: ReadonlyMap<number, number>;
  /** Room expressIds of all that the file does not seed, with the id in the file for a record that is the file's own
   *  and null for what was added in the room, by anyone (#14992). Moves are carried along by this. */
  added?: ReadonlyMap<number, number | null>;
  /** Those of `added` with null that are complete STEP rows, for an export. References still use room paths. */
  additions?: ReadonlyMap<number, RoomStepAddition>;
  /** Shared file records in the room that no longer match the source file, by their id in the file (#14903). */
  changedSharedRecords?: ReadonlySet<number>;
  /** The elements that refer to another placement record in the room than in the file, by their id in the file (#14903). */
  otherPlacements?: ReadonlySet<number>;
  /** Current room placements, keyed in portable STEP id space. */
  placements: ReadonlyMap<number, LocalPlacement>;
  /** Mesh-bake placements used as the origin for room move/rotation deltas. */
  baselines: ReadonlyMap<number, LocalPlacement>;
  /** The points turns go about before any move, in the renderer's axes. None in a room shared by an older version. */
  points?: ReadonlyMap<number, readonly [number, number, number]>;
  /** Per-carrier `[carrierId, yaw]` pairs baked when each remeshed `points` entry was last replaced (#14913). */
  pointCarrierYaws?: ReadonlyMap<number, ReadonlyArray<readonly [number, number]>>;
  /** Native unshifted, unaligned, unrotated model-metre Y-up point stripped of room moves, independent of display transforms (#14913). */
  nativePoints?: ReadonlyMap<number, readonly [number, number, number]>;
  /** Every move is along the model's axes. Otherwise some may be along those of the element's parent placement. */
  movesAlongModel?: boolean;
  /** Canonical CRDT property groups, separate from IFCX display projections. */
  structuredPsets: ReadonlyMap<number, Readonly<Record<string, Record<string, CollabPropertyValue>>>>;
  /** Canonical CRDT quantity groups, keyed in portable STEP id space. */
  structuredQuantities: ReadonlyMap<number, Readonly<Record<string, Record<string, number>>>>;
  /** What the room notes for those quantities, read at the same moment. Only in `current`. */
  quantityNotes?: QuantityNotes;
  /** Canonical CRDT root attributes, excluding IFCX display projections. */
  structuredAttributes: ReadonlyMap<number, Readonly<Record<string, unknown>>>;
  /** Optional RTC frame of the hydrated room model when georeferenced. */
  rtcFrame?: RtcFrame;
  /** Optional Y-up `CoordinateInfo.originShift` for normalizing legacy displayed `points` without re-adding `wasmRtcOffset` (#14913). */
  originShift?: { readonly x: number; readonly y: number; readonly z: number };
  /** Legacy IFC Z-up `wasmRtcOffset` preserved only when `wasmRtcFrame` is absent (#14913). */
  legacyRtcOffset?: { readonly x: number; readonly y: number; readonly z: number };
  /** True when the room slot was seeded by a version that populated `IfcTypeObject.HasPropertySets` (#15360). */
  typeOwnPsetsSeeded?: boolean;
  /** True when the room slot was seeded by a version that populated ordinary elements' `ObjectType`. */
  objectTypeSeeded?: boolean;
  /** Original IFCZIP resources needed by relative IfcImageTexture URLs. */
  resources?: { modelPath?: string; resources: ReadonlyMap<string, Uint8Array> };
  /**
   * The same with all the room holds now, for a file. The model is rebuilt a moment after the last change, and
   * until then the fields above are what is drawn (#14949). Null when elements were added or deleted since.
   */
  current?: () => RoomSymbolicSource | null;
}

const sources = new WeakMap<object, RoomSymbolicSource>();

export function registerRoomSymbolicSource(store: IfcDataStore, source: RoomSymbolicSource): void {
  sources.set(store, source);
}

export function roomSymbolicSource(store: object): RoomSymbolicSource | undefined {
  return sources.get(store);
}

/** Re-key symbolic owners into the reconstructed room model's id space. */
export function remapRoomSymbolicOwners(flat: FlatSymbolic, ids: ReadonlyMap<number, number>): FlatSymbolic {
  const remap = (source: Uint32Array): Uint32Array => {
    const out = source.slice();
    for (let i = 0; i < out.length; i++) {
      const target = ids.get(out[i]);
      // A room deletion deliberately removes the path while the immutable
      // portable source still contains its primitive. Zero is not a valid IFC
      // express id; downstream symbolic builders drop it and retain survivors.
      out[i] = target ?? 0;
    }
    return out;
  };
  return {
    ...flat,
    polyOwner: remap(flat.polyOwner),
    circleOwner: remap(flat.circleOwner),
    textOwner: remap(flat.textOwner),
    fillOwner: remap(flat.fillOwner),
  };
}

/** Apply the same baseline-relative placement chain transforms used for room meshes. */
export function placeRoomSymbolic(flat: FlatSymbolic, source: RoomSymbolicSource, rtcFrame?: RtcFrame): FlatSymbolic {
  return remapRoomSymbolicOwners(placeRoomChainSymbolic(flat, source, rtcFrame), source.ownerIds);
}
